/**
 * Scripted player over a raw WebSocket. Tests use the Bot class.
 *
 * It also runs on its own, to have somebody to play against while developing:
 *   node test/bot.ts CODE [ws://localhost:8787/ws]
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { TICK_RATE } from '../shared/constants.ts';
import { TEAMS } from '../shared/teams.ts';
import { Key, PROTOCOL } from '../shared/types.ts';
import type { ClientMsg, ServerMsg, Side } from '../shared/types.ts';

type MsgOf<T extends ServerMsg['t']> = Extract<ServerMsg, { t: T }>;

export class Bot {
  readonly ws: WebSocket;
  /** Every message received so far. */
  readonly log: ServerMsg[] = [];
  closeCode: number | null = null;
  seq = 0;
  code = '';
  token = '';
  side: Side = 0;
  private waiters = new Set<() => void>();
  /** Messages before this index were already returned by next(). */
  private readonly read = new Map<string, number>();

  constructor(url: string, headers: Record<string, string> = {}) {
    this.ws = new WebSocket(url, { headers });
    this.ws.on('message', (data) => {
      const msg: ServerMsg = JSON.parse(data.toString());
      this.log.push(msg);
      if (msg.t === 'room') {
        this.code = msg.room.code;
        this.token = msg.token;
        this.side = msg.room.you;
      }
      this.wake();
    });
    this.ws.on('close', (code) => {
      this.closeCode = code;
      this.wake();
    });
    this.ws.on('error', () => {});
  }

  static async open(url: string, headers?: Record<string, string>): Promise<Bot> {
    const bot = new Bot(url, headers);
    await new Promise<void>((resolve, reject) => {
      bot.ws.once('open', resolve);
      bot.ws.once('error', reject);
    });
    return bot;
  }

  private wake(): void {
    for (const w of [...this.waiters]) w();
  }

  /** Wait until check returns something other than null or undefined. */
  until<T>(what: string, check: () => T | null | undefined, ms = 5000): Promise<T> {
    return new Promise((resolve, reject) => {
      const look = () => {
        const found = check();
        if (found === null || found === undefined) return;
        clearTimeout(timer);
        this.waiters.delete(look);
        resolve(found);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(look);
        reject(new Error(`Timed out waiting for ${what}`));
      }, ms);
      this.waiters.add(look);
      look();
    });
  }

  /** Next message of a type that no earlier call returned, optionally one that matches. */
  next<T extends ServerMsg['t']>(t: T, match: (m: MsgOf<T>) => boolean = () => true, ms = 5000): Promise<MsgOf<T>> {
    return this.until(
      `message "${t}"`,
      () => {
        for (let i = this.read.get(t) ?? 0; i < this.log.length; i++) {
          const m = this.log[i];
          if (m.t !== t || !match(m as MsgOf<T>)) continue;
          this.read.set(t, i + 1);
          return m as MsgOf<T>;
        }
        return null;
      },
      ms,
    );
  }

  closed(ms = 5000): Promise<number> {
    return this.until('close', () => this.closeCode, ms);
  }

  send(msg: ClientMsg): void {
    this.ws.send(JSON.stringify(msg));
  }

  async create(team = TEAMS[0].id, name = 'Bot A'): Promise<string> {
    this.send({ t: 'create', v: PROTOCOL, name, team, autoSwitch: true });
    return (await this.next('room')).room.code;
  }

  async join(code: string, team = TEAMS[1].id, name = 'Bot B'): Promise<void> {
    this.send({ t: 'join', v: PROTOCOL, code, name, team, autoSwitch: true });
    await this.next('room');
  }

  ready(ready = true): void {
    this.send({ t: 'ready', ready });
  }

  input(...held: number[]): void {
    this.send({ t: 'input', seq: this.seq + 1, held });
    this.seq += held.length;
  }

  /** Send one input per tick from script(n). Returns a function that stops it. */
  play(script: (n: number) => number): () => void {
    const started = performance.now();
    let n = 0;
    const timer = setInterval(() => {
      const due = Math.floor(((performance.now() - started) / 1000) * TICK_RATE);
      while (n < due) {
        if (this.ws.readyState === WebSocket.OPEN) this.input(script(n));
        n++;
      }
    }, 4);
    return () => clearInterval(timer);
  }

  /** Vanish without a goodbye, like a lost network. */
  drop(): void {
    this.ws.terminate();
  }
}

/** Runs in changing directions and taps a kick key now and then. */
export function wander(n: number): number {
  const dirs = [Key.Right, Key.Right | Key.Up, Key.Up, Key.Left, Key.Down, Key.Right | Key.Down];
  const kicks = [Key.Pass, Key.Through, Key.Shoot, Key.Pass];
  let mask: number = dirs[Math.floor(n / 45) % dirs.length];
  if (n % 200 > 80) mask |= Key.Sprint;
  if (n % 90 < 12) mask |= kicks[Math.floor(n / 90) % kicks.length];
  return mask;
}

async function main(): Promise<void> {
  const [code, url = 'ws://localhost:8787/ws'] = process.argv.slice(2);
  if (!code) throw new Error('Usage: node test/bot.ts CODE [ws://localhost:8787/ws]');
  const bot = await Bot.open(url);
  bot.send({ t: 'join', v: PROTOCOL, code, name: 'Bot', team: TEAMS[1].id, autoSwitch: true });
  let stop = () => {};
  let shown = 0;
  while (bot.closeCode === null) {
    const msg = await bot.until('a message', () => (bot.closeCode === null ? bot.log[shown] : ({ t: 'closed' } as const)), 2 ** 31 - 1);
    if (msg.t === 'closed') break;
    shown++;
    if (msg.t === 'error') throw new Error(msg.msg);
    if (msg.t === 'room' && !msg.room.players[msg.room.you]?.ready) bot.ready();
    if (msg.t === 'start') {
      console.log('Match started');
      stop();
      stop = bot.play(wander);
    }
    if (msg.t === 'end') {
      console.log(`Match over: ${msg.reason}`);
      stop();
    }
    if (shown > 1000) {
      bot.log.splice(0, shown);
      shown = 0;
    }
  }
  stop();
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
