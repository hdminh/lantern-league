import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import type { NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Visitors, clientKey, isOwnPage, parseOrigins } from '../server/access.ts';
import { CODE_ALPHABET, CODE_LENGTH, randomCode } from '../server/codes.ts';
import { createServer } from '../server/index.ts';
import type { GameServer, ServerOptions } from '../server/index.ts';
import { InputQueue } from '../server/inputQueue.ts';
import { Rig } from './helpers.ts';
import { rankAdapters } from '../server/lan.ts';
import { MAX_PAYLOAD, cleanName, parseClientMsg } from '../server/messages.ts';
import { Room } from '../server/room.ts';
import type { Conn } from '../server/room.ts';
import { toText } from '../server/stateText.ts';
import { DEFAULT_HALF_SECONDS } from '../shared/constants.ts';
import { cloneState, createState, step } from '../shared/engine/index.ts';
import { TEAMS, pickKits } from '../shared/teams.ts';
import { ALL_KEYS, Key, PROTOCOL } from '../shared/types.ts';
import type { GameState, MatchConfig, ServerMsg } from '../shared/types.ts';
import { Bot, wander } from './bot.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function serve(options: ServerOptions = {}): Promise<{ server: GameServer; port: number; url: string }> {
  const server = createServer(options);
  cleanup.push(() => server.close());
  const port = await server.listen(0, '127.0.0.1');
  return { server, port, url: `ws://127.0.0.1:${port}/ws` };
}

async function open(url: string, headers?: Record<string, string>): Promise<Bot> {
  const bot = await Bot.open(url, headers);
  cleanup.push(() => bot.drop());
  return bot;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Two bots in a running match. */
async function match(options: ServerOptions = {}) {
  const s = await serve(options);
  const a = await open(s.url);
  const b = await open(s.url);
  const code = await a.create();
  await b.join(code);
  a.ready();
  b.ready();
  const [startA, startB] = await Promise.all([a.next('start'), b.next('start')]);
  return { ...s, a, b, code, startA, startB };
}

/** Real engine, but the match is over after some ticks. */
const shortMatch = (ticks: number): typeof step => (cfg, state, inputs, out) => {
  step(cfg, state, inputs, out);
  if (state.tick >= ticks) state.phase = 'fulltime';
};

describe('lobby', () => {
  test('create, join, ready, start', async () => {
    const { url } = await serve();
    const a = await open(url);
    const b = await open(url);
    const code = await a.create(TEAMS[2].id, '  Mai\u0000\n Anh ');
    expect(code).toHaveLength(CODE_LENGTH);
    expect([...code].every((c) => CODE_ALPHABET.includes(c))).toBe(true);
    expect(a.side).toBe(0);

    await b.join(` ${code.toLowerCase()} `, TEAMS[3].id);
    expect(b.side).toBe(1);
    const full = await a.next('room');
    expect(full.room.players.map((p) => p?.name)).toEqual(['Mai Anh', 'Bot B']);
    expect(a.token).not.toBe(b.token);

    a.send({ t: 'autoSwitch', on: false });
    a.ready();
    await b.next('room', (m) => m.room.players[0]?.ready === true);
    expect(b.log.some((m) => m.t === 'start')).toBe(false);
    b.ready();
    const [sa, sb] = await Promise.all([a.next('start'), b.next('start')]);
    expect([sa.you, sb.you]).toEqual([0, 1]);
    expect(sa.cfg).toEqual(sb.cfg);
    expect(sa.cfg).toMatchObject({
      halfSeconds: DEFAULT_HALF_SECONDS,
      teams: [TEAMS[2].id, TEAMS[3].id],
      kits: pickKits(TEAMS[2].id, TEAMS[3].id),
      control: ['human', 'human'],
      difficulty: 1,
      autoSwitch: [false, true],
    });
    expect(sa.state.players).toHaveLength(22);
  });

  test('changing the team clears ready', async () => {
    const { url } = await serve();
    const a = await open(url);
    await a.create();
    a.ready();
    await a.next('room', (m) => m.room.players[0]?.ready === true);
    a.send({ t: 'team', team: TEAMS[4].id });
    const { room } = await a.next('room', (m) => m.room.players[0]?.team === TEAMS[4].id);
    expect(room.players[0]?.ready).toBe(false);
    a.send({ t: 'team', team: 'nobody' });
    expect((await a.next('error')).code).toBe('bad');
  });

  test('wrong code, full room, wrong version, unknown team', async () => {
    const { url, server } = await serve();
    const a = await open(url);
    const b = await open(url);
    const c = await open(url);
    const hello = { name: 'C', team: TEAMS[0].id, autoSwitch: true };

    c.send({ t: 'join', v: PROTOCOL, code: 'AAAAA', ...hello });
    expect((await c.next('error')).code).toBe('missing');
    c.send({ t: 'create', v: PROTOCOL + 1, ...hello });
    expect((await c.next('error')).code).toBe('version');
    c.send({ t: 'create', v: PROTOCOL, ...hello, team: 'nobody' });
    expect((await c.next('error')).code).toBe('bad');
    expect(server.roomCount()).toBe(0);

    const code = await a.create();
    await b.join(code);
    c.send({ t: 'join', v: PROTOCOL, code, ...hello });
    expect((await c.next('error')).code).toBe('full');
    c.send({ t: 'resume', v: PROTOCOL, code, token: 'guess' });
    expect((await c.next('error')).code).toBe('expired');
  });

  test('the room disappears when both players left', async () => {
    const { url, server } = await serve();
    const a = await open(url);
    const b = await open(url);
    await b.join(await a.create());
    expect(server.roomCount()).toBe(1);
    a.send({ t: 'leave' });
    const { room } = await b.next('room', (m) => m.room.players[0] === null);
    expect(room.you).toBe(1);
    b.send({ t: 'leave' });
    await expect.poll(() => server.roomCount()).toBe(0);
  });

  test('idle rooms expire', async () => {
    const { url, server } = await serve({ idleMs: 200 });
    const a = await open(url);
    await a.create();
    expect((await a.next('error')).code).toBe('expired');
    expect(server.roomCount()).toBe(0);
  });

  test('a waiting player keeps the room open, but not for ever', async () => {
    const { url, server } = await serve({ idleMs: 250, unplayedMs: 1500 });
    const a = await open(url);
    await a.create();
    const pings = setInterval(() => a.send({ t: 'ping', c: 1 }), 40);
    cleanup.push(() => clearInterval(pings));
    await wait(900);
    expect(server.roomCount()).toBe(1);
    expect((await a.next('error')).code).toBe('expired');
    expect(server.roomCount()).toBe(0);
  });

  test('the limit without a match does not end a running match', async () => {
    const { a, b } = await match({ unplayedMs: 500 });
    await b.next('snap', (m) => m.state.tick > 60);
    expect(a.log.some((m) => m.t === 'error')).toBe(false);
  });

  test('a player who waits alone has less time to come back', async () => {
    const { url, server } = await serve({ graceMs: 5000, aloneGraceMs: 200 });
    const [a, b, alone] = [await open(url), await open(url), await open(url)];
    await b.join(await a.create());
    await alone.create();
    expect(server.roomCount()).toBe(2);
    a.drop();
    alone.drop();
    await expect.poll(() => server.roomCount()).toBe(1);
    await wait(200);
    const last = b.log.filter((m) => m.t === 'room').at(-1)!;
    expect(last.room.players[0]?.connected).toBe(false);
  });

  test('codes are random and safe to type with a Vietnamese input method', () => {
    expect(new Set(Array.from({ length: 200 }, randomCode)).size).toBeGreaterThan(195);
    expect(CODE_ALPHABET).not.toMatch(/[ADEUWY]/);
    expect(new Set(CODE_ALPHABET).size).toBe(19);
  });
});

/* Loopback has no limits, so these players come through a trusted proxy. */
describe('limits per client address', () => {
  const from = (address: string) => ({ 'x-forwarded-for': address });
  const hello = { v: PROTOCOL, name: 'X', team: TEAMS[0].id, autoSwitch: true };

  test('open sockets', async () => {
    const { url } = await serve({ trustProxy: 1 });
    // The first entry is what a client sent by itself. Changing it must not help.
    const mine = await Promise.all(Array.from({ length: 40 }, (_, i) => open(url, from(`198.51.100.${i}, 203.0.113.7`))));
    await expect(Bot.open(url, from('203.0.113.7'))).rejects.toThrow('429');
    await open(url, from('203.0.113.8'));
    mine[0].drop();
    await expect.poll(() => Bot.open(url, from('203.0.113.7')).then((bot) => bot.drop(), () => 'refused')).toBeUndefined();
  });

  test('loopback is free, and the header counts only when the proxy is trusted', async () => {
    const { url } = await serve();
    await Promise.all(Array.from({ length: 45 }, () => open(url, from('203.0.113.7'))));
  });

  test('waiting rooms', async () => {
    const { url, server } = await serve({ trustProxy: 1 });
    const hosts = await Promise.all(Array.from({ length: 8 }, () => open(url, from('203.0.113.7'))));
    for (const host of hosts) await host.create();
    const next = await open(url, from('203.0.113.7'));
    next.send({ t: 'create', ...hello });
    expect(await next.next('error')).toMatchObject({ code: 'bad', msg: expect.stringContaining('your network') });
    await (await open(url, from('203.0.113.8'))).create();

    // A room with a running match is not waiting any more.
    const guest = await open(url, from('203.0.113.9'));
    await guest.join(hosts[0].code);
    guest.ready();
    hosts[0].ready();
    await guest.next('start');
    await next.create();
    expect(server.roomCount()).toBe(10);

    // It waits again when somebody drops out. Otherwise start and drop would be a way around the limit.
    guest.drop();
    await hosts[0].next('peer');
    const late = await open(url, from('203.0.113.7'));
    late.send({ t: 'create', ...hello });
    expect((await late.next('error')).code).toBe('bad');
    hosts[1].send({ t: 'leave' });
    hosts[2].send({ t: 'leave' });
    await expect.poll(() => server.roomCount()).toBe(8);
    await late.create();
  });

  test('wrong codes', async () => {
    const { url } = await serve({ trustProxy: 1 });
    const code = await (await open(url, from('203.0.113.8'))).create();
    const guesser = await open(url, from('203.0.113.7'));
    for (let i = 0; i < 10; i++) {
      guesser.send({ t: 'join', code: 'AAAAA', ...hello });
      expect((await guesser.next('error')).code).toBe('missing');
    }
    // Neither the right code nor a new socket helps.
    const again = await open(url, from('203.0.113.7'));
    again.send({ t: 'join', code, ...hello });
    expect(await again.next('error')).toMatchObject({ code: 'bad', msg: expect.stringContaining('wrong codes') });
    await (await open(url, from('203.0.113.9'))).join(code);
  });

  test('wrong codes are forgotten after a minute', () => {
    const visitors = new Visitors();
    for (let i = 0; i < 10; i++) visitors.missed('x', i * 1000);
    visitors.sweep(30_000);
    expect(visitors.canGuess('x', 59_999)).toBe(false);
    expect(visitors.canGuess('x', 60_000)).toBe(true);
    visitors.missed('x', 60_000);
    expect(visitors.canGuess('x', 60_500)).toBe(false);
    expect(visitors.canGuess('y', 0)).toBe(true);
    for (let i = 0; i < 20; i++) visitors.missed(null, 0);
    expect(visitors.canGuess(null, 0)).toBe(true);
  });

  test('what counts as one client', () => {
    const key = (remoteAddress: string, forwarded?: string, proxies = 1) =>
      clientKey({ socket: { remoteAddress }, headers: { 'x-forwarded-for': forwarded } } as unknown as IncomingMessage, proxies);
    expect(key('127.0.0.1')).toBeNull();
    expect(key('::ffff:127.0.0.1')).toBeNull();
    expect(key('::ffff:192.168.1.5')).toBe('192.168.1.5');
    expect(key('127.0.0.1', '10.0.0.1, 203.0.113.7')).toBe('203.0.113.7');
    expect(key('192.168.1.5', '203.0.113.7', 0)).toBe('192.168.1.5');
    expect(key('192.168.1.5', 'unknown')).toBe('192.168.1.5');
    // Two proxies in a row, and a client that made up the first entry.
    expect(key('10.0.0.9', '1.2.3.4, 203.0.113.7, 198.51.100.4', 2)).toBe('203.0.113.7');
    expect(key('10.0.0.9', '198.51.100.4', 2)).toBe('10.0.0.9');
    // One IPv6 line has a whole /64 to choose from.
    expect(key('::1', '2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2');
    expect(key('::1', '2001:DB8:1:2::9')).toBe('2001:db8:1:2');
    expect(key('::1', '2001:db8::1')).toBe('2001:db8:0:0');
  });
});

describe('origin', () => {
  test('pages of other sites cannot connect', async () => {
    const { url, port } = await serve({ allowedOrigins: ['https://game.example'] });
    await open(url, { origin: `http://127.0.0.1:${port}` });
    await open(url, { origin: 'https://game.example' });
    for (const origin of ['http://other.example', `http://localhost:${port}`, 'http://127.0.0.1:1', 'null', 'file://']) {
      await expect(Bot.open(url, { origin })).rejects.toThrow('403');
    }
  });

  test('settings that probably need a change are reported once', async () => {
    const notes: string[] = [];
    const { url } = await serve({ warn: (text) => notes.push(text) });
    for (let i = 0; i < 2; i++) {
      await expect(Bot.open(url, { origin: 'http://other.example' })).rejects.toThrow('403');
      await open(url, { 'x-forwarded-for': '203.0.113.7' });
    }
    expect(notes.map((text) => /ALLOWED_ORIGINS|TRUST_PROXY/.exec(text)?.[0])).toEqual(['ALLOWED_ORIGINS', 'TRUST_PROXY']);
  });

  test('a default port may be named on one side only', () => {
    const own = (origin: string, host: string) => isOwnPage({ headers: { origin, host } } as IncomingMessage, []);
    expect(own('https://game.example', 'Game.example:443')).toBe(true);
    expect(own('https://game.example', 'game.example:8443')).toBe(false);
    expect(own('file://', 'localhost')).toBe(false);
  });

  test('ALLOWED_ORIGINS', () => {
    expect(parseOrigins(undefined)).toEqual([]);
    expect(parseOrigins(' https://Game.example/ ,http://a.example:8080,')).toEqual(['https://game.example', 'http://a.example:8080']);
    expect(() => parseOrigins('game.example')).toThrow('game.example');
    expect(() => parseOrigins('localhost:5173')).toThrow('ALLOWED_ORIGINS');
  });
});

describe('hostile input', () => {
  test('garbage is ignored', async () => {
    const { a, b } = await match();
    const junk = [
      '', '{', 'null', '[]', '42', '"x"', '{}', '{"t":"nope"}', '{"t":"input"}', '{"t":"input","seq":-1,"held":[1]}',
      '{"t":"input","seq":1,"held":[]}', '{"t":"input","seq":1,"held":["1"]}', '{"t":"input","seq":1e300,"held":[1]}',
      '{"t":"input","seq":1,"held":[1.5]}', '{"t":"ping","c":"x"}', '{"t":"ready","ready":1}', '{"t":"team","team":{}}',
      '{"__proto__":{"t":"leave"}}', '{"t":"create","v":1}',
    ];
    for (const text of junk) a.ws.send(text);
    a.ws.send(Buffer.from([0, 1, 2, 255]));
    a.send({ t: 'ping', c: 7 });
    expect((await a.next('pong')).c).toBe(7);
    // The match goes on for both.
    await b.next('snap', (m) => m.state.tick > 20);
    expect(a.closeCode).toBeNull();
  });

  test('an oversized message closes only that connection', async () => {
    const { a, b } = await match();
    a.ws.send(JSON.stringify({ t: 'ping', c: 1, pad: 'x'.repeat(MAX_PAYLOAD) }));
    expect(await a.closed()).toBe(1009);
    expect((await b.next('peer')).connected).toBe(false);
    b.send({ t: 'ping', c: 1 });
    await b.next('pong');
  });

  test('flooding is throttled and then cut off', async () => {
    const { url } = await serve();
    const a = await open(url);
    for (let i = 0; i < 1000; i++) a.send({ t: 'ping', c: i });
    await a.next('pong', (m) => m.c >= 200);
    await new Promise((r) => setTimeout(r, 200));
    expect(a.log.filter((m) => m.t === 'pong').length).toBeLessThan(500);
    for (let i = 0; i < 4000; i++) a.send({ t: 'ping', c: i });
    expect(await a.closed()).toBe(1008);
  });

  test('a client that does not read is cut off once too much is waiting for it', async () => {
    let big = false;
    const { a, b } = await match({
      heartbeatMs: 500,
      step: (cfg, state, inputs, out) => {
        step(cfg, state, inputs, out);
        // Random text, because the connection is compressed. More than the system keeps for a socket.
        Object.assign(state, { pad: big ? randomBytes(6 * 1024 * 1024).toString('base64') : '' });
        if (big) out?.push({ id: state.tick * 32 + 31, type: 'bounce', side: 0, player: -1, x: 0, z: 0, power: 0 });
        big = false;
      },
    });
    const heartbeat = () => new Promise((r) => b.ws.once('ping', r));
    (a.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    // Pongs without being asked keep the socket alive for the heartbeat.
    const pongs = setInterval(() => a.ws.pong(), 20);
    cleanup.push(() => clearInterval(pongs));
    // Not reading is harmless at first, because such a client gets no more snapshots.
    for (let i = 0; i < 3; i++) await heartbeat();
    expect(b.log.some((m) => m.t === 'peer')).toBe(false);

    // Right after a heartbeat, so that b has read its copy long before the next one.
    big = true;
    expect((await b.next('peer', () => true, 3000)).connected).toBe(false);
    expect(b.closeCode).toBeNull();
  });

  test('a client controls nothing but its own known keys', async () => {
    const seen = new Set<number>();
    const { a, b } = await match({
      step: (cfg, state, inputs, out) => {
        seen.add(inputs[0]);
        expect(inputs[1]).toBe(0);
        step(cfg, state, inputs, out);
      },
    });
    a.input(0x7fffffff, 0x7fffffff, 0x7fffffff);
    const snap = await b.next('snap', (m) => m.opp !== 0);
    expect(snap.opp).toBe(ALL_KEYS);
    expect([...seen].every((mask) => mask <= ALL_KEYS)).toBe(true);
  });

  test('message parsing rebuilds the message', () => {
    expect(parseClientMsg('{"t":"ready","ready":true,"side":1}')).toEqual({ t: 'ready', ready: true });
    expect(cleanName('\u202e\u0007')).toBe('Player');
    expect(cleanName('x'.repeat(50))).toHaveLength(16);
  });
});

describe('match', () => {
  test('snapshots arrive at about 20 Hz with ack and opponent keys', async () => {
    const { a, b } = await match();
    cleanup.push(a.play(() => Key.Right));
    await b.next('snap', (m) => m.opp === Key.Right);
    const first = await a.next('snap', (m) => m.ack > 0);
    const from = performance.now();
    const later = await a.next('snap', (m) => m.state.tick >= first.state.tick + 90);
    const seconds = (performance.now() - from) / 1000;
    const snaps = a.log.filter((m) => m.t === 'snap' && m.state.tick > first.state.tick && m.state.tick <= later.state.tick);
    // Only a floor and a loose ceiling: events add extra snapshots.
    expect(snaps.length).toBeGreaterThanOrEqual(30);
    expect(snaps.length).toBeLessThanOrEqual(91);
    expect(seconds).toBeGreaterThan(1.2);
    expect(later.ack).toBeGreaterThan(first.ack);
  });

  test('disconnect pauses, resume continues the same match', async () => {
    const { a, b, url, code, startA } = await match({ graceMs: 10_000 });
    cleanup.push(b.play(() => Key.Left));
    await b.next('snap', (m) => m.state.tick > 10);
    a.drop();
    const gone = await b.next('peer');
    expect(gone).toMatchObject({ connected: false, graceMs: 10_000 });
    const lastSnap = () => b.log.filter((m) => m.t === 'snap').at(-1)!.state.tick;
    const pausedAt = lastSnap();
    await new Promise((r) => setTimeout(r, 300));
    expect(lastSnap()).toBe(pausedAt);

    const again = await open(url);
    again.send({ t: 'resume', v: PROTOCOL, code, token: a.token });
    const start = await again.next('start');
    expect(start.you).toBe(0);
    expect(start.cfg).toEqual(startA.cfg);
    expect(start.state.tick).toBe(pausedAt);
    expect((await b.next('peer')).connected).toBe(true);
    // A new page counts from 1 again, and that has to be accepted.
    again.input(Key.Up, Key.Up, Key.Up);
    await again.next('snap', (m) => m.ack === 3 && m.state.tick > pausedAt);
    await b.next('snap', (m) => m.opp === Key.Up);
  });

  test('a second socket with the token takes over the seat', async () => {
    const { a, url, code } = await match();
    const tab = await open(url);
    tab.send({ t: 'resume', v: PROTOCOL, code, token: a.token });
    await tab.next('start');
    expect(await a.closed()).toBe(4001);
    await tab.next('snap', (m) => m.state.tick > 5);
  });

  test('forfeit after the grace period', async () => {
    const { a, b, server, url, code } = await match({ graceMs: 250 });
    a.drop();
    await b.next('peer');
    expect(await b.next('end')).toEqual({ t: 'end', reason: 'forfeit', winner: 1 });
    const late = await open(url);
    late.send({ t: 'resume', v: PROTOCOL, code, token: a.token });
    expect((await late.next('error')).code).toBe('expired');
    b.drop();
    await expect.poll(() => server.roomCount()).toBe(0);
  });

  test('a player who was away hears that the other one forfeited', async () => {
    const { a, b, url, code } = await match({ graceMs: 400 });
    a.drop();
    await b.next('peer');
    await new Promise((r) => setTimeout(r, 200));
    b.drop();
    await new Promise((r) => setTimeout(r, 300));
    const back = await open(url);
    back.send({ t: 'resume', v: PROTOCOL, code, token: b.token });
    expect(await back.next('end')).toMatchObject({ reason: 'forfeit', winner: 1 });
  });

  test('leaving forfeits at once', async () => {
    const { a, b } = await match();
    a.send({ t: 'leave' });
    expect(await b.next('end')).toEqual({ t: 'end', reason: 'left', winner: 1 });
  });

  test('a socket that stops answering is dropped', async () => {
    const { a, b } = await match({ heartbeatMs: 100 });
    a.ws.pong = () => {};
    // ws answers pings by itself, so silence the socket below it.
    (a.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    expect((await b.next('peer')).connected).toBe(false);
  });

  test('full time, then a rematch when both ask', async () => {
    const { a, b, startA } = await match({ step: shortMatch(12) });
    const end = await a.next('end');
    expect(end).toEqual({ t: 'end', reason: 'done', winner: -1 });
    await b.next('end');
    const last = a.log.filter((m) => m.t === 'snap').at(-1)!;
    expect(last.state.phase).toBe('fulltime');

    a.send({ t: 'rematch' });
    await b.next('room', (m) => m.room.players[0]?.ready === true);
    expect(b.log.filter((m) => m.t === 'start')).toHaveLength(1);
    b.send({ t: 'rematch' });
    const again = await a.next('start');
    expect(again.state.tick).toBe(0);
    expect(again.cfg.seed).not.toBe(startA.cfg.seed);
  });

  test('a changed auto-switch setting reaches both clients', async () => {
    const { a, b } = await match();
    a.send({ t: 'autoSwitch', on: false });
    expect((await b.next('start')).cfg.autoSwitch).toEqual([false, true]);
  });
});

/* The room alone, with a clock that the test moves. */
describe('room rules', () => {
  function player() {
    const sent: ServerMsg[] = [];
    const conn = {
      seat: null as Conn['seat'],
      waiting: 0,
      send: (text: string) => sent.push(JSON.parse(text)),
      buffered: () => conn.waiting,
      replaced: () => {},
    };
    const last = <T extends ServerMsg['t']>(t: T) => sent.filter((m): m is Extract<ServerMsg, { t: T }> => m.t === t).at(-1);
    return { conn, sent, last };
  }

  function playing(engineStep = step) {
    vi.useFakeTimers();
    cleanup.push(() => vi.useRealTimers());
    const room = new Room('CODE1', null, { graceMs: 20_000, graceBudgetMs: 40_000, aloneGraceMs: 10_000, halfSeconds: 240, step: engineStep }, () => {});
    cleanup.push(() => room.dispose());
    const [a, b] = [player(), player()];
    for (const p of [a, b]) room.add(p.conn, 'X', TEAMS[0].id, true);
    room.setReady(0, true);
    room.setReady(1, true);
    expect(room.running).toBe(true);
    return { room, a, b, token: a.last('room')!.token };
  }

  test('all absences in one match share a budget', () => {
    const { room, a, b, token } = playing();
    let conn: Conn = a.conn;
    const offered: number[] = [];
    let away = 0;
    while (away < 100 && !b.last('end')) {
      room.disconnect(0, conn);
      offered.push(b.last('peer')!.graceMs);
      for (let s = 0; s < 18 && !b.last('end'); s++, away++) vi.advanceTimersByTime(1000);
      conn = player().conn;
      if (!room.resume(conn, token)) break;
      vi.advanceTimersByTime(500);
    }
    expect(offered).toEqual([20_000, 20_000, 4000]);
    expect(away).toBe(40);
    expect(b.last('end')).toEqual({ t: 'end', reason: 'forfeit', winner: 1 });
  });

  test('a rematch starts with a full budget', () => {
    const { room, a, b, token } = playing(shortMatch(60));
    let conn: Conn = a.conn;
    const awayFor = (ms: number) => {
      room.disconnect(0, conn);
      vi.advanceTimersByTime(ms);
      conn = player().conn;
      expect(room.resume(conn, token)).toBe(true);
    };
    awayFor(19_000);
    vi.advanceTimersByTime(3000);
    expect(b.last('end')?.reason).toBe('done');
    room.setReady(0, true);
    room.setReady(1, true);
    awayFor(19_000);
    awayFor(0);
    expect(b.sent.filter((m) => m.t === 'peer' && !m.connected).map((m) => m.t === 'peer' && m.graceMs)).toEqual([20_000, 20_000, 20_000]);
  });

  test('a changed setting waits until the socket has room, then arrives once', () => {
    const { room, a, b } = playing();
    vi.advanceTimersByTime(200);
    a.conn.waiting = 10 * 1024 * 1024;
    const before = a.sent.length;
    for (let i = 0; i < 101; i++) {
      room.setAutoSwitch(0, i % 2 === 1);
      vi.advanceTimersByTime(60);
    }
    expect(a.sent.length).toBe(before);
    expect(b.last('start')!.cfg.autoSwitch).toEqual([false, true]);

    a.conn.waiting = 0;
    vi.advanceTimersByTime(200);
    const fresh = a.sent.slice(before);
    expect(fresh.filter((m) => m.t === 'start')).toHaveLength(1);
    expect(fresh[0]).toMatchObject({ t: 'start', cfg: { autoSwitch: [false, true] } });
    expect(fresh.at(-1)!.t).toBe('snap');
  });

  test('a player who was away at the end gets the final state', () => {
    const { room, a, b, token } = playing((cfg, state, inputs, out) => {
      step(cfg, state, inputs, out);
      if (state.tick < 60) return;
      state.score[1] = 1;
      state.phase = 'fulltime';
    });
    vi.advanceTimersByTime(1500);
    expect(a.last('end')).toEqual({ t: 'end', reason: 'done', winner: 1 });
    const back = player();
    room.resume(back.conn, token);
    expect(back.last('end')).toMatchObject({ reason: 'done', winner: 1, state: { phase: 'fulltime', score: [0, 1] } });
    expect(b.sent.some((m) => m.t === 'end' && m.state)).toBe(false);
  });
});

describe('input queue', () => {
  const drain = (q: InputQueue): number[] => {
    const out: number[] = [];
    while (q.length > 0) out.push(q.next());
    return out;
  };
  const withoutRepeats = (values: number[]) => values.filter((v, i) => v !== (i === 0 ? 0 : values[i - 1]));

  test('repeats the last mask when empty and buffers before starting again', () => {
    const q = new InputQueue();
    q.push(1, [Key.Up, Key.Up]);
    expect([q.next(), q.next()]).toEqual([Key.Up, Key.Up]);
    expect([q.next(), q.ack]).toEqual([Key.Up, 2]);
    q.push(3, [Key.Down]);
    expect([q.next(), q.ack]).toEqual([Key.Up, 2]);
    q.push(3, [Key.Down, Key.Down]);
    expect([q.next(), q.ack]).toEqual([Key.Down, 3]);
  });

  test('keys are released when nothing arrives for half a second', () => {
    const q = new InputQueue();
    q.push(1, [Key.Up, Key.Up]);
    const seen = Array.from({ length: 60 }, () => q.next());
    expect(seen.slice(0, 25)).toEqual(Array(25).fill(Key.Up));
    expect(seen.at(-1)).toBe(Key.Cancel);
    expect(q.ack).toBe(2);
  });

  test('a client that goes silent while a kick charges does not kick', () => {
    for (const [end, owner] of [[Key.Cancel, 9], [0, -1]] as const) {
      const r = new Rig().give(9, 10, 0);
      const q = new InputQueue();
      q.push(1, Array(12).fill(Key.Shoot));
      for (let i = 0; i < 12; i++) r.run(1, q.next());
      if (end === 0) q.push(13, [0]);
      for (let i = 0; i < 60; i++) r.run(1, q.next());
      expect([end, r.s.ball.owner]).toEqual([end, owner]);
    }
  });

  test('a lone input is used after a short wait', () => {
    const q = new InputQueue();
    q.push(1, [Key.Pass]);
    const seen = [q.next(), q.next(), q.next(), q.next()];
    expect(seen).toContain(Key.Pass);
    expect(q.ack).toBe(1);
  });

  test('a short press survives collapse', () => {
    const q = new InputQueue();
    q.push(1, [...Array(10).fill(Key.Up), Key.Up | Key.Pass, ...Array(12).fill(Key.Up)]);
    const seen = drain(q);
    expect(seen.length).toBeLessThan(12);
    expect(seen.filter((m) => (m & Key.Pass) !== 0)).toHaveLength(1);
    expect(q.ack).toBe(23);
  });

  test('no press or release is lost or reordered for any key', () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let round = 0; round < 500; round++) {
      const q = new InputQueue();
      const sent: number[] = [];
      const seen: number[] = [];
      let mask = 0;
      let seq = 1;
      for (let burst = 0; burst < 4; burst++) {
        const held = Array.from({ length: 1 + Math.floor(random() * 14) }, () => {
          if (random() < 0.4) mask ^= 1 << Math.floor(random() * 14);
          return mask;
        });
        q.push(seq, held);
        seq += held.length;
        sent.push(...held);
        for (let i = 0; i < 3; i++) seen.push(q.next());
      }
      seen.push(...drain(q));
      for (let bit = 0; bit < 14; bit++) {
        const of = (list: number[]) => withoutRepeats(list.map((m) => (m >> bit) & 1));
        expect(of(seen)).toEqual(of(sent));
      }
      expect(q.ack).toBe(seq - 1);
    }
  });

  test('a flood stays bounded', () => {
    const q = new InputQueue();
    for (let i = 0; i < 100; i++) q.push(1 + i * 50, Array.from({ length: 50 }, (_, n) => n & 1));
    expect(q.length).toBeLessThanOrEqual(64);
  });

  test('a press inside a burst reaches the engine over a real socket', async () => {
    const seen: number[] = [];
    const { a, b } = await match({
      step: (cfg, state, inputs, out) => {
        seen.push(inputs[0]);
        step(cfg, state, inputs, out);
      },
    });
    a.input(...Array(12).fill(0), Key.Shoot, ...Array(12).fill(0));
    await a.next('snap', (m) => m.ack === 25);
    expect(seen.filter((m) => m === Key.Shoot)).toHaveLength(1);
    await b.next('snap');
  });
});

describe('snapshot text', () => {
  test('a replay from a sent state follows the real match', () => {
    let checks = 0;
    let drifted = 0;
    let wrong = 0;
    for (const seed of [1, 2, 3]) {
      const cfg: MatchConfig = {
        seed,
        halfSeconds: 60,
        teams: [TEAMS[seed].id, TEAMS[seed + 3].id],
        kits: [0, 0],
        control: ['human', 'human'],
        difficulty: 1,
        autoSwitch: [true, true],
      };
      const keys = (n: number): [number, number] => [wander(n + seed * 31), wander(n + 400 + seed * 77)];
      const state = createState(cfg);
      for (let n = 0; n < 60 * 40; n++) {
        if (n % 12 === 0) {
          const truth = cloneState(state);
          const exact = cloneState(state);
          const sent: GameState = JSON.parse(toText(state));
          for (let k = 0; k < 10; k++) for (const s of [truth, exact, sent]) step(cfg, s, keys(n + k));
          // step() must not depend on anything outside the state, or prediction cannot work at all.
          expect(exact).toEqual(truth);
          checks++;
          const gaps = truth.players.map((p, i) => Math.hypot(p.x - sent.players[i].x, p.z - sent.players[i].z));
          gaps.push(Math.hypot(truth.ball.x - sent.ball.x, truth.ball.z - sent.ball.z));
          if (Math.max(...gaps) > 0.05) drifted++;
          if (sent.ball.owner !== truth.ball.owner || sent.phase !== truth.phase) wrong++;
        }
        step(cfg, state, keys(n));
      }
    }
    // The next snapshot repairs a rare miss within 50 ms.
    expect(drifted).toBeLessThanOrEqual(checks * 0.01);
    expect(wrong).toBeLessThanOrEqual(checks * 0.005);
  });
});

describe('network addresses', () => {
  const at = (address: string, more: Partial<NetworkInterfaceInfo> = {}) =>
    ({ address, family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null, ...more }) as NetworkInterfaceInfo;

  test('physical adapters come first, in system order', () => {
    expect(
      rankAdapters({
        'vEthernet (WSL)': [at('172.28.112.1')],
        'VirtualBox Host-Only Network': [at('192.168.56.1')],
        'Wi-Fi': [at('fe80::1', { family: 'IPv6', scopeid: 1 } as Partial<NetworkInterfaceInfo>), at('192.168.1.20')],
        'Ethernet 2': [at('10.0.0.5')],
        Tailscale: [at('100.64.0.1')],
        'Loopback Pseudo-Interface 1': [at('127.0.0.1', { internal: true })],
      }),
    ).toEqual(['192.168.1.20', '10.0.0.5', '172.28.112.1', '192.168.56.1', '100.64.0.1']);
    expect(
      rankAdapters({ docker0: [at('172.17.0.1')], 'br-1a2b': [at('172.18.0.1')], tun0: [at('10.8.0.2')], wlp3s0: [at('192.168.0.9')], br0: [at('192.168.0.8')] }),
    ).toEqual(['192.168.0.9', '192.168.0.8', '172.17.0.1', '172.18.0.1', '10.8.0.2']);
    expect(
      rankAdapters({ utun4: [at('10.1.1.1')], bridge100: [at('192.168.64.1')], en0: [at('192.168.1.2')], en7: [at('169.254.3.3')], en6: [at('10.0.0.2')] }),
    ).toEqual(['192.168.1.2', '10.0.0.2', '10.1.1.1', '192.168.64.1']);
  });

  test('a virtual adapter is better than nothing', () => {
    expect(rankAdapters({ utun4: [at('10.1.1.1')], en0: undefined })).toEqual(['10.1.1.1']);
  });
});

describe('static files', () => {
  const get = (port: number, path: string, method = 'GET', headers: Record<string, string> = {}) =>
    new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
      // node:http sends the path as it is, while fetch would tidy up "..".
      request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode!, type: res.headers['content-type'] ?? '', body }));
      })
        .on('error', reject)
        .end();
    });

  test('serves dist and nothing else', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lantern league '));
    cleanup.push(() => rm(root, { recursive: true }));
    const dist = join(root, 'dist');
    await mkdir(join(dist, 'assets'), { recursive: true });
    await mkdir(join(root, 'dist-other'));
    await writeFile(join(root, 'secret.txt'), 'secret');
    await writeFile(join(root, 'dist-other', 'secret.txt'), 'secret');
    await writeFile(join(dist, 'index.html'), '<title>Lantern</title>');
    await writeFile(join(dist, 'assets', 'a b.js'), 'let x;');
    await symlink(join(root, 'secret.txt'), join(dist, 'link.txt'));

    const { port } = await serve({ distDir: dist });
    expect(await get(port, '/')).toMatchObject({ status: 200, type: 'text/html; charset=utf-8', body: '<title>Lantern</title>' });
    expect(await get(port, '/?room=AAAAA')).toMatchObject({ status: 200 });
    expect(await get(port, '/assets/a%20b.js')).toMatchObject({ status: 200, type: 'text/javascript; charset=utf-8' });
    expect(await get(port, '/', 'HEAD')).toMatchObject({ status: 200, body: '' });
    expect(await get(port, '/', 'POST')).toMatchObject({ status: 405 });
    for (const path of [
      '/nope.js', '/assets', '/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt',
      '/../dist-other/secret.txt', '/link.txt', '/%00', '/%', '//etc/passwd', '/assets/../../secret.txt',
    ]) {
      const res = await get(port, path);
      expect([path, res.status]).toEqual([path, 404]);
      expect(res.body).not.toContain('secret');
    }
  });

  test('tells this computer its network addresses', async () => {
    const { port } = await serve();
    const res = await fetch(`http://127.0.0.1:${port}/lan.json`);
    expect(res.status).toBe(200);
    const list: string[] = await res.json();
    expect(Array.isArray(list)).toBe(true);
    for (const a of list) expect(a).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  });

  test('tells nobody else, also behind a proxy on this computer', async () => {
    const { port } = await serve();
    const ask = async (headers: Record<string, string>) => (await get(port, '/lan.json', 'GET', headers)).status;
    expect(await ask({ host: 'localhost:5173' })).toBe(200);
    expect(await ask({ host: '[::1]:8787' })).toBe(200);
    expect(await ask({ host: 'game.example' })).toBe(404);
    expect(await ask({ host: 'localhost.game.example' })).toBe(404);
    expect(await ask({ 'x-forwarded-for': '203.0.113.7' })).toBe(404);
    expect(await ask({ 'x-forwarded-proto': 'https' })).toBe(404);
    expect(await ask({ forwarded: 'for=203.0.113.7' })).toBe(404);

    const open = await serve({ publicHost: true });
    expect((await get(open.port, '/lan.json')).status).toBe(404);
  });

  test('a missing build gives a hint', async () => {
    const { port } = await serve({ distDir: join(tmpdir(), 'lantern-league-no-such-dir') });
    const res = await get(port, '/');
    expect(res.status).toBe(404);
    expect(res.body).toContain('npm run build');
  });
});
