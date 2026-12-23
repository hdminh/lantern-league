/**
 * Where the game server is. Normally the server that sent this page. A build can name another one with
 * VITE_SERVER_URL, or 'none' for a plain file host such as GitHub Pages, where only play against the AI works.
 */
const wanted = import.meta.env.VITE_SERVER_URL as string | undefined;

export const SERVER_URL: string | null =
  wanted === 'none' ? null : wanted || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

/**
 * How long to keep trying before the first connection. A server that sent this page is awake. A separate one may be on
 * a free host that sleeps while nobody plays and needs about a minute to start.
 */
export const WAKE_MS = SERVER_URL !== null && wanted ? 120_000 : 0;

/** Wake a sleeping server before anybody waits for it. The answer does not matter, so nothing reads it. */
export function wakeServer(): void {
  if (WAKE_MS === 0) return;
  fetch(new URL('/', SERVER_URL!.replace(/^ws/, 'http')), { mode: 'no-cors', cache: 'no-store' }).catch(() => {});
}

/** Page that explains how to run the server. */
export const SOURCE_URL = import.meta.env.VITE_SOURCE_URL as string | undefined;
