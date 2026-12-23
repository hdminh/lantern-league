import { PROTOCOL } from '../shared/types.ts';
import type { ClientMsg } from '../shared/types.ts';

/** Largest frame a client may send, in bytes after decompression. */
export const MAX_PAYLOAD = 2048;
const MAX_NAME = 16;
const MAX_HELD = 64;

type Fields = Record<string, unknown>;

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isMask = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0x7fffffff;

/** Keep printable characters only, collapse spaces and limit the length. */
export function cleanName(raw: string): string {
  const name = raw.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return Array.from(name).slice(0, MAX_NAME).join('').trim() || 'Player';
}

/**
 * Parse one text frame. Returns null for anything that does not match the protocol, and
 * 'version' when a client built for another protocol version says hello.
 * The result is rebuilt field by field, so nothing unexpected travels further.
 */
export function parseClientMsg(text: string): ClientMsg | 'version' | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const m = raw as Fields;

  if (m.t === 'create' || m.t === 'join' || m.t === 'resume') {
    if (typeof m.v !== 'number') return null;
    if (m.v !== PROTOCOL) return 'version';
  }

  switch (m.t) {
    case 'create':
      if (!isText(m.name, 200) || !isText(m.team, 40) || !isBool(m.autoSwitch)) return null;
      return { t: 'create', v: PROTOCOL, name: cleanName(m.name), team: m.team, autoSwitch: m.autoSwitch };
    case 'join':
      if (!isText(m.code, 20) || !isText(m.name, 200) || !isText(m.team, 40) || !isBool(m.autoSwitch)) return null;
      return {
        t: 'join',
        v: PROTOCOL,
        code: m.code.trim().toUpperCase(),
        name: cleanName(m.name),
        team: m.team,
        autoSwitch: m.autoSwitch,
      };
    case 'resume':
      if (!isText(m.code, 20) || !isText(m.token, 64)) return null;
      return { t: 'resume', v: PROTOCOL, code: m.code, token: m.token };
    case 'team':
      return isText(m.team, 40) ? { t: 'team', team: m.team } : null;
    case 'ready':
      return isBool(m.ready) ? { t: 'ready', ready: m.ready } : null;
    case 'autoSwitch':
      return isBool(m.on) ? { t: 'autoSwitch', on: m.on } : null;
    case 'input': {
      const { seq, held } = m;
      if (!Number.isSafeInteger(seq) || (seq as number) < 1 || (seq as number) > Number.MAX_SAFE_INTEGER - MAX_HELD) return null;
      if (!Array.isArray(held) || held.length < 1 || held.length > MAX_HELD || !held.every(isMask)) return null;
      return { t: 'input', seq: seq as number, held: held as number[] };
    }
    case 'ping':
      return Number.isFinite(m.c) ? { t: 'ping', c: m.c as number } : null;
    case 'rematch':
      return { t: 'rematch' };
    case 'leave':
      return { t: 'leave' };
    default:
      return null;
  }
}

/** Token bucket for one connection. */
export class RateLimit {
  private tokens: number;
  private at: number;
  private readonly perSecond: number;
  private readonly burst: number;

  constructor(perSecond: number, burst: number, now: number) {
    this.perSecond = perSecond;
    this.burst = burst;
    this.tokens = burst;
    this.at = now;
  }

  take(now: number): boolean {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) / 1000) * this.perSecond);
    this.at = now;
    if (this.tokens < 1) return false;
    this.tokens--;
    return true;
  }
}
