/**
 * Where the game server is. Normally the server that sent this page. A build can name another one with
 * VITE_SERVER_URL, or 'none' for a plain file host such as GitHub Pages, where only play against the AI works.
 */
const wanted = import.meta.env.VITE_SERVER_URL as string | undefined;

export const SERVER_URL: string | null =
  wanted === 'none' ? null : wanted || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

/** Page that explains how to run the server. */
export const SOURCE_URL = import.meta.env.VITE_SOURCE_URL as string | undefined;
