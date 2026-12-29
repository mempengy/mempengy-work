// A git host over HTTPS behind `git http-backend`, on a loopback address of its own, with a certificate made for the test. A server
// reaches it as it would any host, at port 443, when it trusts the certificate (`NODE_EXTRA_CA_CERTS`).
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';

export const GIT_HOST = '127.0.0.2';
/** A model vendor the certificate is also good for, so that one trusted file serves both stand-ins. */
export const VENDOR_HOST = 'api.openai.com';

function makeCertificate(dir: string) {
  const [key, certificate] = [join(dir, 'key.pem'), join(dir, 'certificate.pem')];
  const names = ['-subj', `/CN=${GIT_HOST}`, '-addext', `subjectAltName=IP:${GIT_HOST},DNS:${VENDOR_HOST}`];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', key, '-out', certificate, ...names], {
    stdio: 'ignore'
  });

  return { key, certificate };
}

/** Runs `git http-backend` for one request and sends what it answers. */
async function serveGit(root: string, request: IncomingMessage, response: ServerResponse) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }

  const content = Buffer.concat(chunks);
  const [path, query = ''] = (request.url ?? '/').split('?');
  const backend = spawn('git', ['http-backend'], {
    env: {
      PATH: process.env.PATH ?? '',
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      REQUEST_METHOD: request.method ?? 'GET',
      PATH_INFO: path,
      QUERY_STRING: query,
      CONTENT_TYPE: String(request.headers['content-type'] ?? ''),
      CONTENT_LENGTH: String(content.length),
      HTTP_CONTENT_ENCODING: String(request.headers['content-encoding'] ?? ''),
      HTTP_GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
      REMOTE_USER: 'someone'
    }
  });
  const out: Buffer[] = [];
  backend.stdout.on('data', (chunk: Buffer) => out.push(chunk));
  backend.stdin.on('error', () => undefined);
  backend.stdin.end(content);
  await new Promise((done) => backend.on('close', done));
  const raw = Buffer.concat(out);
  const split = raw.indexOf('\r\n\r\n');
  const fields = raw
    .subarray(0, split)
    .toString()
    .split('\r\n')
    .map((line) => [line.slice(0, line.indexOf(':')).toLowerCase(), line.slice(line.indexOf(':') + 1).trim()]);
  const status = fields.find(([name]) => name === 'status');
  response.writeHead(status ? Number(status[1].split(' ')[0]) : 200, Object.fromEntries(fields.filter(([name]) => name !== 'status')));
  response.end(raw.subarray(split + 4));
}

/** Starts the host in `dir`, or gives nothing where its address cannot be listened on. */
export async function startGitHost(dir: string) {
  const root = join(dir, 'repositories');
  mkdirSync(root, { recursive: true });
  const { key, certificate } = makeCertificate(dir);
  const seen: string[] = [];
  const server = createServer({ key: readFileSync(key), cert: readFileSync(certificate) }, (request, response) => {
    seen.push(`${request.method} ${request.url} ${request.headers.authorization ?? ''}`);
    void serveGit(root, request, response);
  });
  const isListening = await new Promise<boolean>((done) => {
    server.once('error', () => done(false));
    server.listen(443, GIT_HOST, () => done(true));
  });
  if (!isListening) {
    return undefined;
  }

  return {
    certificate,
    key,
    seen,
    /** A bare repository at `name` with one commit of `files`. */
    createRepository(name: string, files: Record<string, string>) {
      const bare = join(root, name);
      const work = mkdtempSync(join(dir, 'seed-'));
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { cwd: work });
      git('init', '-q', '-b', 'main');
      for (const [file, text] of Object.entries(files)) {
        writeFileSync(join(work, file), text);
      }

      git('add', '.');
      git('commit', '-q', '-m', 'first');
      execFileSync('git', ['clone', '-q', '--bare', work, bare]);
      execFileSync('git', ['config', 'http.receivepack', 'true'], { cwd: bare });
    },
    close() {
      server.closeAllConnections();
      server.close();
    }
  };
}
