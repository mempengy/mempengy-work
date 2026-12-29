// The gateway with a stand-in vendor: answers pass as they are sent and at the pace they are read, closing either side closes the other,
// a vendor that does not begin to answer is given up and a long answer is not, and no secret comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createGzip, gzipSync } from 'node:zlib';
import { startVendorPlane, until, VENDOR_KEY } from '../support/gateway-vendor';
import { fieldOf } from '../support/field';

/** The next piece of an answer that is being read. */
const nextPiece = (answer: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    answer.once('data', (chunk: Buffer) => {
      answer.pause();
      resolve(chunk.toString());
    });
    answer.once('error', reject);
    answer.resume();
  });

async function readAll(answer: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of answer) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
}

test('pieces arrive as they are sent, not at the end', async () => {
  let sent: ServerResponse | undefined;
  const { open } = await startVendorPlane('gateway-streaming', (_incoming, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: {"n":1}\n\n');
    sent = response;
  });
  const answer = await open('/v1/chat').answer;
  assert.equal(await nextPiece(answer), 'data: {"n":1}\n\n');
  // Only now is the second piece written, so it cannot have been waited for.
  sent!.write('data: {"n":2}\n\n');
  assert.equal(await nextPiece(answer), 'data: {"n":2}\n\n');
  sent!.end();
});

test('a compressed answer passes piece by piece, decoded, and is counted', async () => {
  let zip: ReturnType<typeof createGzip> | undefined;
  const { open, usageRows } = await startVendorPlane('gateway-streaming', (_incoming, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'content-encoding': 'gzip' });
    zip = createGzip();
    zip.pipe(response);
    zip.write('data: {"choices":[]}\n\n');
    zip.flush();
  });
  const answer = await open('/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"model":"m"}' }).answer;
  assert.equal(answer.headers['content-encoding'], undefined);
  assert.equal(await nextPiece(answer), 'data: {"choices":[]}\n\n');
  zip!.end('data: {"usage":{"prompt_tokens":6,"completion_tokens":2}}\n\n');
  assert.match(String(await readAll(answer)), /prompt_tokens/);
  const [row] = await usageRows();
  assert.deepEqual([row.input, row.output], [6, 2]);
});

test('a reader that does not read slows the vendor', async () => {
  const piece = Buffer.alloc(64 * 1024, 'a');
  const total = 1024 * piece.length;
  let written = 0;
  const { open } = await startVendorPlane('gateway-streaming', (_incoming, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream' });
    const write = () => {
      while (written < total) {
        written += piece.length;
        if (!response.write(piece)) {
          response.once('drain', write);

          return;
        }
      }

      response.end();
    };

    write();
  });
  const answer = await open('/v1/large').answer;
  answer.pause();
  // What is on the way fills up, and then nothing more is taken.
  let held = -1;
  for (let tries = 0; held !== written && tries < 40; tries++) {
    held = written;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  assert.equal(written, held, 'the vendor waits');
  assert.ok(held < total / 2, `only what fits on the way was taken: ${held}`);
  assert.equal(await fieldOf(readAll(answer), 'length'), total);
});

test('a container that goes away closes the vendor’s side at once, before the headers and in the middle', async () => {
  const closed: string[] = [];
  const arrived: string[] = [];
  const { open } = await startVendorPlane('gateway-streaming', (incoming, response) => {
    arrived.push(incoming.url!);
    response.on('close', () => closed.push(incoming.url!));
    if (incoming.url === '/v1/streams') {
      response.writeHead(200);
      response.write('a');
    }
  });
  const waiting = open('/v1/hangs');
  await until(() => arrived.length === 1, 'the request');
  waiting.request.destroy();
  await until(() => closed.includes('/v1/hangs'), 'the close before the headers');

  const streaming = open('/v1/streams');
  await nextPiece(await streaming.answer);
  streaming.request.destroy();
  await until(() => closed.includes('/v1/streams'), 'the close in the middle');
});

test('a vendor that breaks off closes the container’s side, and the answer does not look finished', async () => {
  let sent: ServerResponse | undefined;
  const { open } = await startVendorPlane('gateway-streaming', (_incoming, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: 1\n\n');
    sent = response;
  });
  const answer = await open('/v1/chat').answer;
  await nextPiece(answer);
  sent!.destroy();
  await assert.rejects(readAll(answer), /aborted|reset/i);
});

test('a vendor that does not begin to answer is given up with a clear error, and a long answer is not cut', async () => {
  const { open } = await startVendorPlane(
    'gateway-streaming',
    (incoming, response) => {
      if (incoming.url === '/v1/slow-stream') {
        response.writeHead(200);
        let pieces = 0;
        const timer = setInterval(() => {
          response.write('x');
          if (++pieces === 8) {
            clearInterval(timer);
            response.end();
          }
        }, 100);
      }
    },
    { gatewayLimits: { headerTimeoutMs: 300 } }
  );
  const hung = await open('/v1/hangs').answer;
  assert.equal(hung.statusCode, 503);
  assert.match(String(await readAll(hung)), /did not answer within/);
  const long = await open('/v1/slow-stream').answer;
  assert.equal(String(await readAll(long)), 'xxxxxxxx');
});

test('a large upload passes whole', async () => {
  let received = 0;
  const { open } = await startVendorPlane(
    'gateway-streaming',
    (incoming, response) => {
      incoming.on('data', (chunk: Buffer) => (received += chunk.length));
      incoming.on('end', () => response.end('ok'));
    },
    { gatewayLimits: { maxBufferedBytes: 1000 } }
  );
  for (const contentType of ['application/octet-stream', 'application/json']) {
    received = 0;
    const body = Buffer.alloc(3 * 1024 * 1024, 'b');
    const answer = await open('/v1/files', { method: 'POST', headers: { 'content-type': contentType, 'content-length': body.length }, body }).answer;
    assert.equal(String(await readAll(answer)), 'ok');
    assert.equal(received, body.length);
  }
});

test('nothing of the key comes back: not echoed, not split in two pieces, not in a header or an error', async () => {
  const { open } = await startVendorPlane('gateway-streaming', (incoming, response) => {
    const sent = incoming.headers.authorization!;
    if (incoming.url === '/v1/echo') {
      response.writeHead(200, { 'x-echo': sent, location: `/next?key=${VENDOR_KEY}` });
      response.write(`you sent ${sent.slice(0, 15)}`);
      setTimeout(() => response.end(`${sent.slice(15)} and ${VENDOR_KEY}.`), 50);
    } else if (incoming.url === '/v1/compressed') {
      response.writeHead(200, { 'content-encoding': 'gzip' });
      response.end(gzipSync(`echo ${VENDOR_KEY}`));
    } else if (incoming.url === '/v1/unknown-encoding') {
      response.writeHead(200, { 'content-encoding': 'rot13' });
      response.end('fx-irnaqbe');
    } else {
      const status = Number(incoming.url!.slice(4));
      response.writeHead(status, { 'content-type': 'application/json', 'www-authenticate': `Bearer token="${VENDOR_KEY}"` });
      response.end(JSON.stringify({ error: { message: `Incorrect key ${VENDOR_KEY.slice(0, 12)}****${VENDOR_KEY.slice(-10)}`, type: 'bad', code: 'no_key' } }));
    }
  });
  const read = async (path: string) => {
    const answer = await open(path).answer;
    const text = `${JSON.stringify(answer.headers)}${String(await readAll(answer))}`;
    for (let start = 0; start + 10 <= VENDOR_KEY.length; start++) {
      assert.ok(!text.includes(VENDOR_KEY.slice(start, start + 10)), `${path}: ${text}`);
    }

    return { status: answer.statusCode, text };
  };

  assert.match(String(await fieldOf(read('/v1/echo'), 'text')), /you sent \*+ and \*+\./);
  assert.match(String(await fieldOf(read('/v1/compressed'), 'text')), /echo \*+/);
  assert.equal(await fieldOf(read('/v1/unknown-encoding'), 'status'), 503);
  for (const status of [400, 401, 403, 429, 500]) {
    const answered = await read(`/v1/${status}`);
    assert.equal(answered.status, status);
    assert.match(answered.text, /no_key/);
    assert.doesNotMatch(answered.text, /www-authenticate/);
  }

  const trace = await open('/v1/echo', { method: 'TRACE' }).answer;
  assert.equal(trace.statusCode, 403);
});
