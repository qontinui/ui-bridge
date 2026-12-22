import type { Server } from 'node:http';
import { connect } from 'node:net';

export interface RawUpload {
  port: number;
  /** The request target. */
  path: string;
  /** Body bytes to send. */
  length: number;
  /** How long the server has to answer and to read the upload off. */
  ms: number;
  /** Send the body chunked, with no `Content-Length`. */
  chunked?: boolean;
}

/**
 * Whether the server answers an over-limit upload 413 and reads it off to its
 * end within `ms`, driven by a raw socket that always sends the whole body.
 *
 * `fetch` cannot answer this: undici may stop uploading and close the socket
 * as soon as the 413 arrives (seen on Linux, and dependent on how much is
 * already in flight), so the request then never ends whatever the server does.
 * A raw client sends every byte, so the request ends only if the server keeps
 * reading: a request stopped after reading began, or a connection closed under
 * the upload, still fails this. (A request nobody began reading is drained by
 * Node itself once its response finishes, so it passes.)
 */
export async function rawUploadReadOffWithin(
  server: Server,
  { port, path, length, ms, chunked = false }: RawUpload
): Promise<boolean> {
  const ended = new Promise<true>((resolve) =>
    server.once('request', (req) => req.on('end', () => resolve(true)))
  );
  const socket = connect(port, '127.0.0.1');
  let answer = '';
  const answered = new Promise<true>((resolve) =>
    socket.on('data', (d) => {
      answer += d.toString('latin1');
      if (answer.includes('\r\n')) resolve(true);
    })
  );
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('error', reject);
  });
  // Writes after the final destroy below are absorbed here.
  socket.on('error', () => {});
  socket.write(
    `POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n` +
      (chunked ? 'Transfer-Encoding: chunked\r\n\r\n' : `Content-Length: ${length}\r\n\r\n`)
  );
  const block = Buffer.alloc(64 * 1024, 0x78);
  void (async () => {
    for (let sent = 0; sent < length && socket.writable; sent += block.length) {
      const data = block.subarray(0, Math.min(block.length, length - sent));
      const wire = chunked
        ? Buffer.concat([Buffer.from(`${data.length.toString(16)}\r\n`), data, Buffer.from('\r\n')])
        : data;
      if (!socket.write(wire)) {
        await new Promise<void>((resolve) => {
          const done = () => {
            socket.off('drain', done);
            socket.off('close', done);
            resolve();
          };
          socket.once('drain', done);
          socket.once('close', done);
        });
      }
    }
    if (chunked && socket.writable) socket.write('0\r\n\r\n');
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  // Both, within `ms`: the server read the upload to its end, and the raw
  // request's own status line arrived (it can trail the request's 'end').
  const readOff = await Promise.race([Promise.all([ended, answered]).then(() => true), timedOut]);
  clearTimeout(timer);
  socket.destroy();
  return readOff && answer.split('\r\n')[0] === 'HTTP/1.1 413 Payload Too Large';
}
