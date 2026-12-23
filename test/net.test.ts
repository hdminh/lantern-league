import { connect, createServer as createTcpServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { OnlineClient, OnlineHandlers } from '../client/src/contracts.ts';
import { createOnline, savedRoom } from '../client/src/net/online.ts';
import { Pacer } from '../client/src/net/pacer.ts';
import { MAX_REPLAY, Predictor } from '../client/src/net/predictor.ts';
import { createServer } from '../server/index.ts';
import type { ServerOptions } from '../server/index.ts';
import { DT, TICK_RATE } from '../shared/constants.ts';
import { cloneState, createState, step } from '../shared/engine/index.ts';
import { TEAMS } from '../shared/teams.ts';
import { Key } from '../shared/types.ts';
import type { GameState, MatchConfig, MatchEvent, RoomInfo, Side } from '../shared/types.ts';
import { Bot } from './bot.ts';

const cleanup: (() => unknown)[] = [];
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  });
});
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  vi.unstubAllGlobals();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = (what: string, check: () => boolean, ms = 8000) =>
  expect.poll(check, { timeout: ms, interval: 5, message: what }).toBe(true);

const cfg: MatchConfig = {
  seed: 5,
  halfSeconds: 240,
  teams: [TEAMS[0].id, TEAMS[1].id],
  kits: [0, 0],
  control: ['human', 'human'],
  difficulty: 1,
  autoSwitch: [true, true],
};

/** TCP relay that delays both directions and keeps the order, like a real slow link. */
async function relay(target: number, delayMs: number, jitterMs: number) {
  const sockets = new Set<Socket>();
  /** mute drops everything on its way to the client, like a link that died without a word. */
  const link = { mute: false };
  const pipe = (from: Socket, to: Socket, toClient: boolean) => {
    // One queue and one timer. A timer per chunk could swap neighbours, which TCP never does.
    const queue: { at: number; chunk: Buffer }[] = [];
    let timer: NodeJS.Timeout | null = null;
    const flush = () => {
      timer = null;
      while (queue.length > 0 && queue[0].at <= performance.now()) {
        const { chunk } = queue.shift()!;
        if (to.writable && !(toClient && link.mute)) to.write(chunk);
      }
      if (queue.length > 0) timer = setTimeout(flush, Math.max(1, queue[0].at - performance.now()));
    };
    from.on('data', (chunk: Buffer) => {
      const due = performance.now() + delayMs + (Math.random() * 2 - 1) * jitterMs;
      queue.push({ at: Math.max(queue.at(-1)?.at ?? 0, due), chunk });
      if (delayMs === 0) flush();
      else timer ??= setTimeout(flush, Math.max(1, queue[0].at - performance.now()));
    });
    from.on('close', () => to.destroy());
    from.on('error', () => {});
  };
  const server = createTcpServer((inner) => {
    const outer = connect(target, '127.0.0.1');
    inner.setNoDelay();
    outer.setNoDelay();
    for (const s of [inner, outer]) {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    }
    pipe(inner, outer, false);
    pipe(outer, inner, true);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const cut = () => {
    link.mute = false;
    sockets.forEach((s) => s.destroy());
  };
  cleanup.push(() => {
    cut();
    server.close();
  });
  return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`, cut, link };
}

function recorder() {
  const calls: string[] = [];
  const events: MatchEvent[] = [];
  const errors: string[] = [];
  let room: RoomInfo | null = null;
  const handlers: OnlineHandlers = {
    onRoom: (r) => {
      room = r;
      calls.push('room');
    },
    onStart: () => calls.push('start'),
    onEvents: (list) => events.push(...list),
    onPeer: (connected) => calls.push(connected ? 'peer back' : 'peer gone'),
    onEnd: (reason, winner) => calls.push(`end ${reason} ${winner}`),
    onError: (code) => errors.push(code),
    onConnection: (up) => calls.push(up ? 'up' : 'down'),
  };
  return { calls, events, errors, handlers, room: () => room };
}

/** Calls tick at 60 Hz with whatever `held` is at that moment, like the app's fixed loop. */
function drive(client: OnlineClient, onTick?: (n: number) => void) {
  const state = { held: 0, ticks: 0 };
  let last = performance.now();
  let acc = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    acc = Math.min(acc + (now - last) / 1000, 0.25);
    last = now;
    while (acc >= DT) {
      acc -= DT;
      client.tick(state.held);
      onTick?.(state.ticks++);
    }
  }, 4);
  cleanup.push(() => clearInterval(timer));
  return state;
}

/** An OnlineClient on side 0 against a bot on side 1, with an optional slow link for the client. */
async function versus(options: ServerOptions = {}, link?: { delay: number; jitter: number }) {
  const server = createServer(options);
  cleanup.push(() => server.close());
  const port = await server.listen(0, '127.0.0.1');
  const direct = `ws://127.0.0.1:${port}/ws`;
  const slow = await relay(port, link?.delay ?? 0, link?.jitter ?? 0);
  const rec = recorder();
  const client = createOnline(slow.url, rec.handlers);
  cleanup.push(() => client.close());
  client.create('Me', TEAMS[0].id, true);
  await until('room', () => rec.room() !== null);
  const bot = await Bot.open(direct);
  cleanup.push(() => bot.drop());
  await bot.join(rec.room()!.code);
  client.setReady(true);
  bot.ready();
  await until('start', () => rec.calls.includes('start'));
  return { server, client, bot, rec, cut: slow.cut, link: slow.link, url: slow.url };
}

const positions = (s: GameState) => [...s.players.map((p) => [p.x, 0, p.z]), [s.ball.x, s.ball.y, s.ball.z]];
const largestGap = (a: GameState, b: GameState) => {
  const pb = positions(b);
  return Math.max(...positions(a).map((p, i) => Math.hypot(p[0] - pb[i][0], p[1] - pb[i][1], p[2] - pb[i][2])));
};

describe('prediction', () => {
  const input = (seq: number, mask: number = Key.Right) => ({ seq, mask });

  test('replaying unacknowledged inputs gives the same state as the server', () => {
    const server = createState(cfg);
    const p = new Predictor(cfg, 0, cloneState(server));
    for (let seq = 1; seq <= 12; seq++) p.advance([input(seq)]);
    for (let i = 0; i < 6; i++) step(cfg, server, [Key.Right, 0]);
    p.reconcile(cloneState(server), 6, 0);
    expect(p.pendingCount).toBe(6);
    for (let i = 0; i < 6; i++) step(cfg, server, [Key.Right, 0]);
    expect(p.predicted).toEqual(server);
  });

  test('prediction stops at the replay limit and keeps later inputs', () => {
    const p = new Predictor(cfg, 0, createState(cfg));
    for (let seq = 1; seq <= MAX_REPLAY + 10; seq++) p.advance([input(seq)]);
    expect(p.predicted.tick).toBe(MAX_REPLAY);
    expect(p.pendingCount).toBe(MAX_REPLAY + 10);
  });

  test('a small correction is invisible at first and gone after about 120 ms', () => {
    const p = new Predictor(cfg, 0, createState(cfg));
    p.advance([input(1, 0)]);
    const shown = cloneState(p.cur);
    const moved = cloneState(p.predicted);
    for (const player of moved.players) player.x += 1;
    moved.ball.x += 1;
    p.reconcile(moved, 1, 0);
    expect(largestGap(p.cur, shown)).toBeLessThan(1e-9);
    expect(p.predicted.players[3].x).toBe(moved.players[3].x);
    let before = 1;
    for (let i = 0; i < 8; i++) {
      p.idle();
      const left = largestGap(p.cur, p.predicted);
      expect(left).toBeLessThan(before);
      before = left;
    }
    expect(before).toBeLessThan(0.06);
  });

  test('a large correction and a cut snap', () => {
    const p = new Predictor(cfg, 0, createState(cfg));
    p.advance([input(1, 0)]);
    const far = cloneState(p.predicted);
    far.players[4].x += 5;
    far.players[5].x += 1;
    p.reconcile(far, 1, 0);
    expect(p.cur.players[4].x).toBe(far.players[4].x);
    expect(p.prev.players[4].x).toBe(far.players[4].x);
    expect(p.cur.players[5].x).toBeCloseTo(far.players[5].x - 1, 9);

    const cut = cloneState(far);
    cut.cut++;
    cut.players[5].x += 1;
    p.reconcile(cut, 1, 0);
    expect(largestGap(p.cur, cut)).toBe(0);
    // Still reported after more ticks, until the renderer has looked.
    p.advance([input(2, 0)]);
    expect(p.cur.cut).not.toBe(p.prev.cut);
    p.markSeen();
    p.advance([input(3, 0)]);
    expect(p.cur.cut).toBe(p.prev.cut);
  });

  test('a left-out or doubled step does not show as a jerk', () => {
    const p = new Predictor(cfg, 0, createState(cfg));
    let seq = 0;
    for (let i = 0; i < 400; i++) p.advance([input(++seq)]);
    // Acknowledge everything so the replay limit is not in the way.
    p.reconcile(cloneState(p.predicted), seq, 0);
    p.advance([input(++seq)]);
    const pace = (list: number) => {
      p.advance(Array.from({ length: list }, () => input(++seq)));
      const id = p.cur.sides[0].active;
      return Math.hypot(p.cur.players[id].x - p.prev.players[id].x, p.cur.players[id].z - p.prev.players[id].z);
    };
    const usual = pace(1);
    for (const count of [0, 1, 1, 1, 1, 1, 1, 2, 1, 1]) expect(Math.abs(pace(count) - usual)).toBeLessThanOrEqual(usual * 0.5 + 1e-9);
  });
});

describe('pace', () => {
  test('stays within 2 percent and brings the server queue to a short length', () => {
    for (const extra of [12, -3]) {
      const pacer = new Pacer();
      pacer.onRtt(100);
      let waiting = 3 + extra;
      for (let t = 0; t < 60 * 30; t++) {
        waiting += pacer.steps() - 1;
        if (t % 3 === 0) pacer.onSnapshot(6 + waiting);
        expect(Math.abs(pacer.rate - 1)).toBeLessThanOrEqual(0.02 + 1e-9);
      }
      expect(waiting).toBeGreaterThanOrEqual(1);
      expect(waiting).toBeLessThanOrEqual(4);
    }
  });
});

describe('online client', () => {
  test('100 ms round trip with 30 ms jitter: own player reacts at once, both sides agree later', async () => {
    /** Server state by tick. */
    const truth = new Map<number, GameState>();
    const { client, bot, rec } = await versus(
      {
        step: (c, s, inputs, out) => {
          step(c, s, inputs, out);
          truth.set(s.tick, cloneState(s));
        },
      },
      { delay: 50, jitter: 15 },
    );

    // Either side may have the kick-off, so the bot takes it too. Then it lets go of all keys.
    const stopBot = bot.play((n) => (n % 30 < 5 ? Key.Pass : 0));
    await bot.next('snap', (m) => m.state.phase !== 'kickoff', 9000);
    stopBot();
    bot.input(0);

    const dirs = [Key.Right, Key.Up, Key.Left, Key.Down];
    let presses = 0;
    let atOnce = 0;
    let within2 = 0;
    /** Prediction for the current press: where the player would be with and without the key. */
    let watching: { withKey: GameState; without: GameState; id: number; age: number } | null = null;
    let before = cloneState(client.view()!.cur);
    let held = 0;
    let released = false;

    const pad = drive(client, (n) => {
      if (released) {
        pad.held = 0;
        return;
      }
      const cur = client.view()!.cur;
      if (watching) {
        const { withKey, without, id } = watching;
        const near = (s: GameState) => Math.hypot(cur.players[id].vx - s.players[id].vx, cur.players[id].vz - s.players[id].vz);
        watching.age++;
        if (near(withKey) < near(without)) {
          if (watching.age === 1) atOnce++;
          within2++;
          watching = null;
        } else if (watching.age >= 2) watching = null;
      }
      before = cloneState(cur);
      // Choose the keys for the next tick. A kick key now and then gets past any kick-off.
      if (n % 20 === 10) held = 0;
      if (n % 20 === 0) held = dirs[(n / 20) % 4];
      pad.held = n % 97 === 0 ? held | Key.Pass : held;
      if (n % 20 === 0) {
        const withKey = cloneState(before);
        const without = cloneState(before);
        step(cfg, withKey, [pad.held, 0]);
        step(cfg, without, [0, 0]);
        const id = without.sides[0].active;
        const a = withKey.players[id];
        const b = without.players[id];
        // Some phases hold players in place. Such a press proves nothing either way.
        if (Math.hypot(a.vx - b.vx, a.vz - b.vz) > 1e-3) {
          presses++;
          watching = { withKey, without, id, age: 0 };
        }
      }
    });
    await until('enough presses', () => presses >= 8, 15_000);
    expect(client.rtt()).toBeGreaterThan(80);
    expect(client.rtt()).toBeLessThan(200);
    // The last press may still be open, and a pace correction may hold one back by a tick.
    expect(within2).toBeGreaterThanOrEqual(presses - 1);
    expect(atOnce).toBeGreaterThanOrEqual(presses - 2);

    released = true;
    await wait(800);
    const shown = cloneState(client.view()!.cur);
    await until('server caught up', () => truth.has(shown.tick));
    expect(largestGap(shown, truth.get(shown.tick)!)).toBeLessThan(0.05);
    expect(rec.errors).toEqual([]);
  });

  test('the server queue stays short and the client stays ahead', async () => {
    const { client, bot } = await versus({}, { delay: 50, jitter: 15 });
    drive(client);
    await wait(2000);
    const server = bot.log.filter((m) => m.t === 'snap').at(-1)!.state.tick;
    const lead = client.view()!.cur.tick - server;
    // Half a round trip is 3 ticks. The rest is jitter buffer and snapshot spacing.
    expect(lead).toBeGreaterThanOrEqual(1);
    expect(lead).toBeLessThanOrEqual(16);
  });

  test('every event is delivered exactly once, and only from the server', async () => {
    const sent: number[] = [];
    const { client, rec } = await versus(
      {
        step: (c, s, inputs, out) => {
          step(c, s, inputs, out);
          if (s.tick % 7 === 0) out?.push({ id: s.tick * 32 + 31, type: 'bounce', side: 0, player: -1, x: 0, z: 0, power: 0 });
          for (const e of out ?? []) sent.push(e.id);
        },
      },
      { delay: 30, jitter: 10 },
    );
    drive(client);
    await until('events', () => rec.events.length >= 15);
    const got = rec.events.map((e) => e.id);
    expect(got).toEqual(sent.slice(0, got.length));
  });

  test('a cut connection resumes the same match without a second start', async () => {
    const { client, bot, rec, cut } = await versus();
    const pad = drive(client);
    pad.held = Key.Right;
    await until('playing', () => client.view()!.cur.tick > 30);
    cut();
    expect((await bot.next('peer')).connected).toBe(false);
    expect((await bot.next('peer')).connected).toBe(true);
    const tick = client.view()!.cur.tick;
    await until('playing again', () => client.view()!.cur.tick > tick + 60);
    expect(rec.calls.filter((c) => c === 'start')).toHaveLength(1);
    expect(rec.calls.filter((c) => c === 'up' || c === 'down')).toEqual(['up', 'down', 'up']);
    expect(rec.errors).toEqual([]);
  });

  test('a result that was sent into a dead connection arrives after the reconnect', async () => {
    const { client, bot, rec, cut, link } = await versus();
    drive(client);
    await until('playing', () => client.view()!.cur.tick > 20);
    link.mute = true;
    bot.send({ t: 'leave' });
    // The pong proves that the server has handled the message before it.
    bot.send({ t: 'ping', c: 1 });
    await bot.next('pong');
    await wait(50);
    expect(rec.calls.some((c) => c.startsWith('end'))).toBe(false);
    cut();
    await until('end', () => rec.calls.includes('end left 0'));
  });

  /** Engine with a switch: from the next tick on, side 1 has scored and optionally won. */
  function scripted() {
    const script = { goal: false, over: false };
    const run: typeof step = (c, s, inputs, out) => {
      step(c, s, inputs, out);
      if (script.goal) {
        script.goal = false;
        s.score[1]++;
        out?.push({ id: s.tick * 32 + 31, type: 'goal', side: 1, player: 20, x: 0, z: 0, power: 0 });
      }
      if (script.over) s.phase = 'fulltime';
    };
    return { script, run };
  }

  test('a player who misses the end of the match gets the final state with the result', async () => {
    const { script, run } = scripted();
    const { client, bot, rec, cut, link } = await versus({ step: run });
    drive(client);
    await until('playing', () => client.view()!.cur.tick > 20);
    link.mute = true;
    script.goal = script.over = true;
    expect(await bot.next('end')).toEqual({ t: 'end', reason: 'done', winner: 1 });
    await wait(50);
    expect(client.view()!.cur).toMatchObject({ phase: 'kickoff', score: [0, 0] });
    cut();
    await until('end', () => rec.calls.includes('end done 1'));
    expect(client.view()!.cur).toMatchObject({ phase: 'fulltime', score: [0, 1] });
  });

  test('a goal that was lost in a dead connection is reported once after the reconnect', async () => {
    const { script, run } = scripted();
    const { client, bot, rec, cut, link, url } = await versus({ step: run });
    const goals = (events: MatchEvent[]) => events.filter((e) => e.type === 'goal').length;
    drive(client);
    await until('playing', () => client.view()!.cur.tick > 20);
    link.mute = true;
    script.goal = true;
    await bot.next('snap', (m) => m.ev.some((e) => e.type === 'goal'));
    await wait(50);
    expect(goals(rec.events)).toBe(0);
    for (let round = 0; round < 2; round++) {
      cut();
      await bot.next('peer', (m) => m.connected);
      const tick = client.view()!.cur.tick;
      await until('playing again', () => client.view()!.cur.tick > tick + 20);
      expect(goals(rec.events)).toBe(1);
    }

    // A reloaded page starts with the score, so the goal is not news.
    client.close();
    const reload = recorder();
    const page = createOnline(url, reload.handlers);
    cleanup.push(() => page.close());
    page.tryResume();
    await until('start', () => reload.calls.includes('start'));
    const tick = page.view()!.cur.tick;
    drive(page);
    await until('playing after the reload', () => page.view()!.cur.tick > tick + 20);
    expect(page.view()!.cur.score).toEqual([0, 1]);
    expect(goals(reload.events)).toBe(0);
    script.goal = true;
    await until('the next goal', () => goals(reload.events) === 1);
  });

  test('a match that cannot be resumed ends as a loss', async () => {
    const { client, rec, cut } = await versus({ graceMs: 20 });
    drive(client);
    await until('playing', () => client.view()!.cur.tick > 20);
    // The first retry comes after 200 ms. The seat is gone by then.
    cut();
    await until('end', () => rec.calls.includes('end forfeit 1'));
    expect(rec.errors).toEqual(['expired']);
  });

  test('a reloaded page resumes from sessionStorage', async () => {
    expect(savedRoom()).toBeNull();
    const { client, bot, url } = await versus();
    expect(savedRoom()).toBe(bot.code);
    drive(client);
    await until('playing', () => client.view()!.cur.tick > 20);
    client.close();
    const rec = recorder();
    const reloaded = createOnline(url, rec.handlers);
    cleanup.push(() => reloaded.close());
    expect(reloaded.tryResume()).toBe(true);
    await until('start', () => rec.calls.includes('start'));
    drive(reloaded);
    const tick = reloaded.view()!.cur.tick;
    expect(tick).toBeGreaterThan(10);
    await until('playing', () => reloaded.view()!.cur.tick > tick + 30);
    await bot.next('peer', (m) => m.connected);

    reloaded.leave();
    expect(await bot.next('end')).toMatchObject({ reason: 'left', winner: 1 });
    expect(reloaded.view()).toBeNull();
    expect(savedRoom()).toBeNull();
    expect(reloaded.tryResume()).toBe(false);
  });

  test('the picture stands still while the opponent is away, then the forfeit arrives', async () => {
    const { client, bot, rec } = await versus({ graceMs: 700 });
    const pad = drive(client);
    pad.held = Key.Right;
    await until('playing', () => client.view()!.cur.tick > 30);
    bot.drop();
    await until('peer gone', () => rec.calls.includes('peer gone'));
    await wait(200);
    const { prev, cur } = client.view()!;
    const tick = cur.tick;
    expect(largestGap(prev, cur)).toBeLessThan(0.02);
    await wait(200);
    expect(client.view()!.cur.tick).toBe(tick);
    await until('end', () => rec.calls.includes('end forfeit 0'));
    // The room comes first, so the result is what stays on screen.
    expect(rec.calls.at(-1)).toBe('end forfeit 0');
  });

  test('two short matches in a row through a rematch', async () => {
    const { client, bot, rec } = await versus({
      step: (c, s, inputs, out) => {
        step(c, s, inputs, out);
        if (s.tick >= 60) s.phase = 'fulltime';
      },
    });
    drive(client);
    await until('first end', () => rec.calls.includes('end done -1'));
    expect(client.view()!.cur.phase).toBe('fulltime');
    client.rematch();
    await bot.next('end');
    bot.send({ t: 'rematch' });
    await until('second start', () => rec.calls.filter((c) => c === 'start').length === 2);
    expect(client.view()!.cur.tick).toBeLessThan(40);
    await until('second end', () => rec.calls.filter((c) => c.startsWith('end')).length === 2);
  });

  test('leaving before the answer to a join arrives frees the seat', async () => {
    const server = createServer();
    cleanup.push(() => server.close());
    const port = await server.listen(0, '127.0.0.1');
    const slow = await relay(port, 300, 0);
    const host = await Bot.open(`ws://127.0.0.1:${port}/ws`);
    cleanup.push(() => host.drop());
    const code = await host.create();
    const rec = recorder();
    const guest = createOnline(slow.url, rec.handlers);
    cleanup.push(() => guest.close());
    guest.join(code, 'Guest', TEAMS[1].id, true);
    await host.next('room', (m) => m.room.players[1] !== null);
    guest.leave();
    await host.next('room', (m) => m.room.players[1] === null, 2000);
    expect(rec.room()).toBeNull();
  });

  test('leaving while the connection is down ends the match for the opponent at once', async () => {
    const { client, bot, cut } = await versus();
    drive(client);
    await until('playing', () => client.view()!.cur.tick > 30);
    cut();
    await bot.next('peer', (m) => !m.connected);
    client.leave();
    expect(await bot.next('end', undefined, 3000)).toMatchObject({ reason: 'left', winner: 1 });
  });

  test('errors: wrong code, no server, seat taken over', async () => {
    const { url, rec: first, client } = await versus();
    // The stubbed storage is shared, like a duplicated tab.
    const second = recorder();
    const tab = createOnline(url, second.handlers);
    cleanup.push(() => tab.close());
    expect(tab.tryResume()).toBe(true);
    await until('taken over', () => first.errors.includes('replaced'));
    await until('running in the new tab', () => second.calls.includes('start'));
    await wait(500);
    expect(second.errors).toEqual([]);
    expect(client.view()).not.toBeNull();

    const rec = recorder();
    const lost = createOnline(url, rec.handlers);
    cleanup.push(() => lost.close());
    lost.join('aaaaa', 'X', TEAMS[0].id, true);
    await until('missing', () => rec.errors.includes('missing'));

    const nowhere = recorder();
    const offline = createOnline('ws://127.0.0.1:1/ws', nowhere.handlers);
    cleanup.push(() => offline.close());
    offline.create('X', TEAMS[0].id, true);
    await until('no server', () => nowhere.errors.includes('connection'));
  });

  test('a server that is still starting: create keeps trying, and leaving stops that', async () => {
    const probe = createServer();
    const port = await probe.listen(0, '127.0.0.1');
    await probe.close();
    const url = `ws://127.0.0.1:${port}/ws`;

    const rec = recorder();
    let tries = 0;
    const host = createOnline(url, { ...rec.handlers, onWaking: () => tries++ }, 20_000);
    cleanup.push(() => host.close());
    host.create('Host', TEAMS[0].id, true);
    const gone = recorder();
    let others = 0;
    const quitter = createOnline(url, { ...gone.handlers, onWaking: () => others++ }, 20_000);
    cleanup.push(() => quitter.close());
    quitter.create('Quitter', TEAMS[1].id, true);
    await until('both wait', () => tries > 0 && others > 0);
    quitter.leave();

    const server = createServer();
    cleanup.push(() => server.close());
    await server.listen(port, '127.0.0.1');
    await until('room', () => rec.room() !== null);
    await wait(1800);
    expect(rec.errors).toEqual([]);
    expect(gone.room()).toBeNull();
    expect(server.roomCount()).toBe(1);

    const patient = recorder();
    const never = createOnline('ws://127.0.0.1:1/ws', patient.handlers, 1000);
    cleanup.push(() => never.close());
    never.create('X', TEAMS[0].id, true);
    await until('gives up in the end', () => patient.errors.includes('connection'));
  });
});

test('tick rate assumption used by the tests', () => {
  const side: Side = 0;
  expect(TICK_RATE).toBe(60);
  expect(createState(cfg).players[0].side).toBe(side);
});
