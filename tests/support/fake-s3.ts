import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

interface StoredObject {
  body: Buffer;
  headers: Record<string, string>;
  modifiedAt: Date;
}

type Objects = Map<string, StoredObject>;

const escapeXml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const unescapeXml = (value: string) => value.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>');

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks);
}

function fail(request: IncomingMessage, response: ServerResponse, status: number, code: string) {
  response.writeHead(status, { 'content-type': 'application/xml' });
  response.end(request.method === 'HEAD' ? undefined : `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
}

async function putObject(objects: Objects, key: string, request: IncomingMessage, response: ServerResponse) {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if ((name.startsWith('x-amz-meta-') || name === 'content-type') && typeof value === 'string') {
      headers[name] = value;
    }
  }

  objects.set(key, { body: await readBody(request), headers, modifiedAt: new Date() });
  response.writeHead(200, { etag: '"fake"' });
  response.end();
}

function getObject(objects: Objects, key: string, request: IncomingMessage, response: ServerResponse) {
  const found = objects.get(key);
  if (!found) {
    return fail(request, response, 404, 'NoSuchKey');
  }

  response.writeHead(200, { ...found.headers, 'content-length': String(found.body.length), 'last-modified': found.modifiedAt.toUTCString() });
  response.end(request.method === 'HEAD' ? undefined : found.body);
}

/** A listing in pages of two, so that a client has to page. */
function listObjects(objects: Objects, bucket: string, url: URL, response: ServerResponse) {
  const prefix = url.searchParams.get('prefix') ?? '';
  const after = url.searchParams.get('continuation-token') ?? '';
  const matching = [...objects.keys()].filter((name) => name.startsWith(prefix) && name > after).sort();
  const page = matching.slice(0, 2);
  const more = matching.length > page.length;
  const contents = page.map((name) => `<Contents><Key>${escapeXml(name)}</Key><Size>${objects.get(name)!.body.length}</Size></Contents>`).join('');
  const token = more ? `<NextContinuationToken>${escapeXml(page.at(-1)!)}</NextContinuationToken>` : '';
  response.writeHead(200, { 'content-type': 'application/xml' });
  response.end(`<?xml version="1.0"?><ListBucketResult><Name>${bucket}</Name><IsTruncated>${more}</IsTruncated>${token}${contents}</ListBucketResult>`);
}

async function deleteObjects(objects: Objects, request: IncomingMessage, response: ServerResponse) {
  const raw = await readBody(request);
  const body = raw.toString('utf8');
  for (const match of body.matchAll(/<Key>([^<]*)<\/Key>/g)) {
    objects.delete(unescapeXml(match[1]));
  }

  response.writeHead(200, { 'content-type': 'application/xml' });
  response.end('<?xml version="1.0"?><DeleteResult></DeleteResult>');
}

/**
 * Enough of S3's HTTP interface for the blob store: put, get, head and delete of an object, a listing in pages of two, and the batch
 * delete. Path-style addressing only. It does not check signatures: the AWS SDK is trusted to sign.
 */
export async function startFakeS3(bucket: string): Promise<{ endpoint: string; objects: Objects; close: () => Promise<void> }> {
  const objects: Objects = new Map();
  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://fake');
    const [, requestedBucket, ...rest] = url.pathname.split('/');
    const key = decodeURIComponent(rest.join('/'));
    const isListing = request.method === 'GET' && url.searchParams.get('list-type') === '2';
    const isBatchDelete = request.method === 'POST' && url.searchParams.has('delete');
    if (requestedBucket !== bucket) {
      return fail(request, response, 404, 'NoSuchBucket');
    }

    if (isListing) {
      return listObjects(objects, bucket, url, response);
    }

    if (isBatchDelete) {
      return deleteObjects(objects, request, response);
    }

    if (!key) {
      return fail(request, response, 400, 'NotImplemented');
    }

    switch (request.method) {
      case 'PUT':
        return putObject(objects, key, request, response);
      case 'GET':
      case 'HEAD':
        return getObject(objects, key, request, response);
      case 'DELETE':
        objects.delete(key);
        response.writeHead(204);

        return response.end();
      default:
        return fail(request, response, 400, 'NotImplemented');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return { endpoint: `http://127.0.0.1:${port}`, objects, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
