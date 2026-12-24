import { realpathSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import type { RawData, WebSocket } from 'ws';
import { DEFAULT_HALF_SECONDS } from '../shared/constants.ts';
import { step } from '../shared/engine/index.ts';
import { isTeamId } from '../shared/teams.ts';
import type { ClientMsg, ServerMsg } from '../shared/types.ts';
import { Visitors, clientKey, describeProxies, isOwnPage, parseOrigins } from './access.ts';
import { randomCode } from './codes.ts';
import { isLocalRequest, lanAddresses } from './lan.ts';
import { MAX_PAYLOAD, RateLimit, parseClientMsg } from './messages.ts';
import { Room } from './room.ts';
import type { Conn, RoomOptions } from './room.ts';
import { serveStatic } from './static.ts';

/** Sent to a socket whose seat was taken over by a newer one. The client must not reconnect. */
const CLOSE_REPLACED = 4001;
const CLOSE_FLOODING = 1008;
/** A client sends about 61 messages per second. The burst covers a stalled connection catching up. */
const MESSAGES_PER_SECOND = 120;
const MESSAGE_BURST = 240;
const MAX_REFUSED = 2000;
/** Rooms without a running match that one client address may have open. */
const MAX_WAITING_ROOMS = 8;
/** A socket with this many bytes waiting belongs to a client that does not read. */
const MAX_UNREAD = 1024 * 1024;

export interface ServerOptions extends Partial<RoomOptions> {
  /** Folder with the built client. */
  distDir?: string;
  /** Rooms close after this long without a message from either player. */
  idleMs?: number;
  /** Rooms close after this long without a match, even if a forgotten tab keeps them awake. */
  unplayedMs?: number;
  heartbeatMs?: number;
  maxRooms?: number;
  /** Told about settings that probably need a change. Each text comes once. */
  warn?: (text: string) => void;
  /** The server is on the internet, so /lan.json is switched off. */
  publicHost?: boolean;
  /** Number of proxies that every client comes through. Its address is that far from the end of X-Forwarded-For. */
  trustProxy?: number;
  /** Origins that may connect although their host differs from the Host header. */
  allowedOrigins?: readonly string[];
}

export interface GameServer {
  /** Resolves with the real port, which matters when 0 was asked for. */
  listen(port: number, host?: string): Promise<number>;
  close(): Promise<void>;
  roomCount(): number;
}

type ErrorCode = Extract<ServerMsg, { t: 'error' }>['code'];
interface Refusal {
  code: ErrorCode;
  text: string;
}

export function createServer(options: ServerOptions = {}): GameServer {
  const distDir = options.distDir ?? fileURLToPath(new URL('../dist', import.meta.url));
  const idleMs = options.idleMs ?? 15 * 60_000;
  const unplayedMs = options.unplayedMs ?? 2 * 60 * 60_000;
  const heartbeatMs = options.heartbeatMs ?? 3000;
  const maxRooms = options.maxRooms ?? 500;
  const trustProxy = options.trustProxy ?? 0;
  const allowedOrigins = options.allowedOrigins ?? [];
  const graceMs = options.graceMs ?? 20_000;
  const roomOptions: RoomOptions = {
    graceMs,
    graceBudgetMs: options.graceBudgetMs ?? 40_000,
    aloneGraceMs: options.aloneGraceMs ?? Math.min(10_000, graceMs),
    halfSeconds: options.halfSeconds ?? DEFAULT_HALF_SECONDS,
    step: options.step ?? step,
  };

  const rooms = new Map<string, Room>();
  const visitors = new Visitors();
  const alive = new WeakSet<WebSocket>();
  const warned = new Set<string>();
  const warnOnce = (text: string): void => {
    if (!warned.has(text)) options.warn?.(text);
    warned.add(text);
  };

  const http = createHttpServer((req, res) => {
    // The host opens the game on localhost. An invite link needs an address that a friend can reach.
    // Only this computer may ask, so a public server does not reveal its inner addresses.
    if (req.url === '/lan.json' && !options.publicHost && isLocalRequest(req)) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(lanAddresses()));
      return;
    }
    serveStatic(distDir, req, res).catch(() => res.destroy());
  });
  const wss = new WebSocketServer({
    server: http,
    path: '/ws',
    maxPayload: MAX_PAYLOAD,
    verifyClient: ({ req }, done) => {
      if (req.headers['x-forwarded-for'] !== undefined) {
        if (trustProxy === 0) warnOnce('A proxy forwards connections. All its players share one limit until TRUST_PROXY=1 is set.');
        else if (warned.size === 0) warnOnce(describeProxies(req, trustProxy));
      }
      if (!isOwnPage(req, allowedOrigins)) {
        warnOnce('Refused a page from another address. If it is your own page, add its origin to ALLOWED_ORIGINS.');
        done(false, 403, 'Forbidden');
      } else if (!visitors.canConnect(clientKey(req, trustProxy))) done(false, 429, 'Too Many Requests');
      else done(true);
    },
    // Consecutive snapshots are nearly equal, so the shared window does most of the work.
    perMessageDeflate: { threshold: 512, concurrencyLimit: 8, zlibDeflateOptions: { level: 3, memLevel: 8 } },
  });
  // ws repeats errors of the HTTP server here. listen() already reports them.
  wss.on('error', () => {});

  function createRoom(owner: string | null): Room | Refusal {
    const waiting = [...rooms.values()].filter((r) => r.owner === owner && !r.running).length;
    if (owner !== null && waiting >= MAX_WAITING_ROOMS) {
      return { code: 'bad', text: 'Too many rooms are already waiting on your network. Try again later.' };
    }
    if (rooms.size >= maxRooms) return { code: 'bad', text: 'The server is busy. Try again later.' };
    let code = randomCode();
    while (rooms.has(code)) code = randomCode();
    const room = new Room(code, owner, roomOptions, (r) => rooms.delete(r.code));
    rooms.set(code, room);
    return room;
  }

  function findRoom(code: string, from: string | null): Room | Refusal {
    const now = performance.now();
    // This refuses a right code too. Otherwise guessing could simply go on.
    if (!visitors.canGuess(from, now)) return { code: 'bad', text: 'Too many wrong codes. Wait a minute and try again.' };
    const room = rooms.get(code);
    if (room) return room;
    visitors.missed(from, now);
    return { code: 'missing', text: 'There is no room with that code.' };
  }

  /** from: client key of the socket. */
  function handle(conn: Conn, from: string | null, msg: ClientMsg): void {
    const fail = (code: ErrorCode, text: string) => conn.send(JSON.stringify({ t: 'error', code, msg: text } satisfies ServerMsg));

    switch (msg.t) {
      case 'ping':
        // A host who waits for a friend sends nothing else.
        if (conn.seat) conn.seat.room.lastActivity = performance.now();
        conn.send(JSON.stringify({ t: 'pong', c: msg.c, s: Math.round(performance.now()) } satisfies ServerMsg));
        return;
      case 'create':
      case 'join': {
        if (conn.seat) return fail('bad', 'You are already in a room.');
        if (!isTeamId(msg.team)) return fail('bad', 'Unknown team.');
        const room = msg.t === 'create' ? createRoom(from) : findRoom(msg.code, from);
        if (!(room instanceof Room)) return fail(room.code, room.text);
        if (!room.add(conn, msg.name, msg.team, msg.autoSwitch)) return fail('full', 'That room already has two players.');
        room.lastActivity = performance.now();
        return;
      }
      case 'resume': {
        if (conn.seat) return fail('bad', 'You are already in a room.');
        const room = rooms.get(msg.code);
        if (!room?.resume(conn, msg.token)) return fail('expired', 'That room is no longer open.');
        room.lastActivity = performance.now();
        return;
      }
    }

    if (!conn.seat) return;
    const { room, side } = conn.seat;
    room.lastActivity = performance.now();
    switch (msg.t) {
      case 'input':
        return room.input(side, msg.seq, msg.held);
      case 'team':
        return isTeamId(msg.team) ? room.setTeam(side, msg.team) : fail('bad', 'Unknown team.');
      case 'ready':
        return room.setReady(side, msg.ready);
      case 'rematch':
        return room.setReady(side, true);
      case 'autoSwitch':
        return room.setAutoSwitch(side, msg.on);
      case 'leave':
        return room.remove(side, 'left');
    }
  }

  wss.on('connection', (ws, req) => {
    const from = clientKey(req, trustProxy);
    visitors.connected(from);
    const limit = new RateLimit(MESSAGES_PER_SECOND, MESSAGE_BURST, performance.now());
    let refused = 0;
    const conn: Conn = {
      seat: null,
      send: (text) => {
        if (ws.readyState === ws.OPEN) ws.send(text);
      },
      buffered: () => ws.bufferedAmount,
      replaced: () => ws.close(CLOSE_REPLACED, 'replaced'),
    };

    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    // Oversized and malformed frames arrive here. ws closes the socket by itself.
    ws.on('error', () => {});
    ws.on('close', () => {
      visitors.disconnected(from);
      conn.seat?.room.disconnect(conn.seat.side, conn);
    });
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (!limit.take(performance.now())) {
        if (++refused > MAX_REFUSED) ws.close(CLOSE_FLOODING, 'too many messages');
        return;
      }
      if (isBinary) return;
      const msg = parseClientMsg(data.toString());
      if (msg === null) return;
      if (msg === 'version') {
        conn.send(
          JSON.stringify({ t: 'error', code: 'version', msg: 'The game was updated. Reload the page.' } satisfies ServerMsg),
        );
        return;
      }
      handle(conn, from, msg);
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.has(ws) || ws.bufferedAmount > MAX_UNREAD) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, heartbeatMs);

  const sweep = setInterval(() => {
    const now = performance.now();
    for (const room of rooms.values()) {
      const unplayed = !room.running && now - room.lastPlayed > unplayedMs;
      if (unplayed || now - room.lastActivity > idleMs) room.expire();
    }
    visitors.sweep(now);
  }, Math.min(30_000, Math.max(50, Math.min(idleMs, unplayedMs) / 4)));

  return {
    listen: (port, host = '0.0.0.0') =>
      new Promise((resolve, reject) => {
        http.once('error', reject);
        http.listen(port, host, () => {
          http.off('error', reject);
          resolve((http.address() as AddressInfo).port);
        });
      }),
    close: () => {
      clearInterval(heartbeat);
      clearInterval(sweep);
      for (const room of rooms.values()) room.dispose();
      rooms.clear();
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      return new Promise((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections();
      });
    },
    roomCount: () => rooms.size,
  };
}

function proxyCount(text = '0'): number {
  if (!/^\d$/.test(text)) throw new Error(`TRUST_PROXY is the number of proxies in front, 0 to 9, not: ${text}`);
  return Number(text);
}

async function main(): Promise<void> {
  const wanted = Number(process.env.PORT || 8787);
  if (!Number.isInteger(wanted) || wanted < 0 || wanted > 65535) throw new Error(`PORT is not a valid port: ${process.env.PORT}`);
  const server = createServer({
    warn: (text) => console.warn(`  Note: ${text}`),
    publicHost: process.env.PUBLIC === '1',
    trustProxy: proxyCount(process.env.TRUST_PROXY),
    allowedOrigins: parseOrigins(process.env.ALLOWED_ORIGINS),
  });
  const port = await server.listen(wanted);
  console.log('Lantern League server');
  console.log(`  This computer: http://localhost:${port}`);
  for (const ip of lanAddresses()) console.log(`  Same network:  http://${ip}:${port}`);

  const stop = () => {
    server.close().then(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

// Compare real paths. A comparison of file:// URLs fails here because the project path has spaces.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: NodeJS.ErrnoException) => {
    console.error(err.code === 'EADDRINUSE' ? 'That port is already in use. Set PORT to another one.' : err.message);
    process.exit(1);
  });
}
