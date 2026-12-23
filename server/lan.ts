import type { IncomingMessage } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { NetworkInterfaceInfo } from 'node:os';
import { isLoopback } from './access.ts';

/** Names of adapters that belong to virtual machines, containers and tunnels, on Windows, macOS and Linux. */
const VIRTUAL =
  /^(br-|bridge|cni|docker|feth|lxc|lxd|podman|ppp|tap|tun|utun|veth|virbr|vmnet|wg|zt)|hyper-v|tailscale|vboxnet|virtualbox|vmware|vpn|wireguard|zerotier/i;

/**
 * IPv4 addresses that a friend may reach, the most likely one first: physical adapters, then virtual ones.
 * A name can mislead, so virtual adapters stay in the list. Within each group the system order is kept.
 */
export function rankAdapters(adapters: NodeJS.Dict<NetworkInterfaceInfo[]>): string[] {
  return Object.entries(adapters)
    .sort(([a], [b]) => Number(VIRTUAL.test(a)) - Number(VIRTUAL.test(b)))
    .flatMap(([, list]) => list ?? [])
    // 169.254.x.x is what an interface without a real address gives itself. Nobody can join through it.
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map((a) => a.address);
}

export const lanAddresses = (): string[] => rankAdapters(networkInterfaces());

/**
 * True for a browser on this computer that talks to the server directly. A proxy on the same machine also
 * connects from loopback, but it passes on the public host name or adds a header about the real client.
 */
export function isLocalRequest(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
  const forwarded = Object.keys(req.headers).some((name) => name === 'forwarded' || name.startsWith('x-forwarded-'));
  return isLoopback(req.socket.remoteAddress) && ['localhost', '127.0.0.1', '[::1]'].includes(host) && !forwarded;
}
