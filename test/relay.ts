/** Slow link for play tests. Usage: node test/relay.ts [listen] [target] [oneWayMs] [jitterMs] */
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';

const [listen = 8790, target = 8787, delay = 50, jitter = 15] = process.argv.slice(2).map(Number);

function pipe(from: Socket, to: Socket): void {
  // One queue and one timer. Separate timers can fire out of order and swap chunks.
  const queue: { due: number; chunk: Buffer }[] = [];
  let timer: NodeJS.Timeout | null = null;
  const flush = (): void => {
    timer = null;
    while (queue.length > 0 && queue[0].due <= performance.now()) {
      const { chunk } = queue.shift()!;
      if (to.writable) to.write(chunk);
    }
    if (queue.length > 0) timer = setTimeout(flush, Math.max(1, queue[0].due - performance.now()));
  };
  let last = 0;
  from.on('data', (chunk: Buffer) => {
    last = Math.max(last, performance.now() + delay + (Math.random() * 2 - 1) * jitter);
    queue.push({ due: last, chunk });
    timer ??= setTimeout(flush, last - performance.now());
  });
  from.on('close', () => setTimeout(() => to.destroy(), delay + jitter + 20));
  from.on('error', () => to.destroy());
}

createServer((a) => {
  const b = connect(target, '127.0.0.1');
  a.setNoDelay(true);
  b.setNoDelay(true);
  pipe(a, b);
  pipe(b, a);
}).listen(listen, () => console.log(`relay ${listen} to ${target}, ${delay} ms each way, +-${jitter} ms`));
