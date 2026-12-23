import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

/** Generous, because everybody behind one router shares an address. */
const MAX_SOCKETS = 40;
const MAX_MISSES = 10;
const MISS_WINDOW = 60_000;

export function isLoopback(address = ''): boolean {
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

/**
 * What the limits count by, or null for this computer, which has no limits: behind a proxy on the same
 * machine every player seems to come from here, unless the proxy is trusted to say who they are.
 */
export function clientKey(req: IncomingMessage, trustProxy: boolean): string | null {
  // The proxy adds the last entry itself. Anything before it comes from the client and can be made up.
  const last = trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() : '';
  const address = (isIP(last) ? last : (req.socket.remoteAddress ?? '')).toLowerCase().replace(/^::ffff:/, '');
  return isLoopback(address) ? null : network(address);
}

/** One IPv6 line owns at least a /64, so there the first four groups stand for the client. */
function network(address: string): string {
  if (isIP(address) !== 6) return address;
  const [head, tail] = address.split('::').map((part) => part.split(':').filter(Boolean));
  const zeros = tail ? Array<string>(8 - head.length - tail.length).fill('0') : [];
  return [...head, ...zeros, ...(tail ?? [])].slice(0, 4).join(':');
}

/** Only pages of this game may open a socket. Programs other than browsers send no Origin and may as well. */
export function isOwnPage(req: IncomingMessage, allowedOrigins: readonly string[]): boolean {
  const { origin, host } = req.headers;
  if (origin === undefined || allowedOrigins.includes(origin)) return true;
  try {
    const page = new URL(origin);
    // Reading both with the same scheme drops a default port that only one of them names.
    return page.host !== '' && page.host === new URL(`${page.protocol}//${host}`).host;
  } catch {
    return false;
  }
}

/** Comma separated origins, in the spelling that browsers send. */
export function parseOrigins(text = ''): string[] {
  const entries = text.split(',').map((entry) => entry.trim()).filter(Boolean);
  return entries.map((entry) => {
    const origin = URL.canParse(entry) ? new URL(entry).origin : 'null';
    if (origin === 'null') throw new Error(`ALLOWED_ORIGINS needs entries like https://example.com, not: ${entry}`);
    return origin;
  });
}

interface Visitor {
  sockets: number;
  /** Times of recent tries to join with a code that no room has. */
  misses: number[];
}

/** Open sockets and wrong room codes per client key. A null key is never limited. */
export class Visitors {
  private readonly byKey = new Map<string, Visitor>();

  canConnect(key: string | null): boolean {
    return key === null || (this.byKey.get(key)?.sockets ?? 0) < MAX_SOCKETS;
  }

  connected(key: string | null): void {
    if (key !== null) this.visitor(key).sockets++;
  }

  disconnected(key: string | null): void {
    if (key !== null) this.visitor(key).sockets--;
  }

  canGuess(key: string | null, now: number): boolean {
    return key === null || this.recentMisses(this.visitor(key), now).length < MAX_MISSES;
  }

  missed(key: string | null, now: number): void {
    if (key !== null) this.visitor(key).misses.push(now);
  }

  /** Forget clients that are gone. Wrong codes outlive the socket, because a new socket costs nothing. */
  sweep(now: number): void {
    for (const [key, visitor] of this.byKey) {
      if (visitor.sockets === 0 && this.recentMisses(visitor, now).length === 0) this.byKey.delete(key);
    }
  }

  private recentMisses(visitor: Visitor, now: number): number[] {
    visitor.misses = visitor.misses.filter((at) => now - at < MISS_WINDOW);
    return visitor.misses;
  }

  private visitor(key: string): Visitor {
    let visitor = this.byKey.get(key);
    if (!visitor) this.byKey.set(key, (visitor = { sockets: 0, misses: [] }));
    return visitor;
  }
}
