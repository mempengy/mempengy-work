import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect, createServer as createSocketServer, type AddressInfo, type Server as SocketServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { ExecGrants, tokenOfProxyHeader, type EgressPort } from '../git-egress/port';

/** Hosts that serve packages for the common build tools. A host matches itself and its subdomains. */
export const REGISTRY_HOSTS = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'files.pythonhosted.org',
  'repo.maven.apache.org',
  'repo1.maven.org',
  'plugins.gradle.org',
  'plugins-artifacts.gradle.org',
  'services.gradle.org',
  'downloads.gradle.org',
  'proxy.golang.org',
  'sum.golang.org',
  'crates.io',
  'index.crates.io',
  'static.crates.io',
  'rubygems.org'
];

export interface RegistryProxyOptions {
  hosts?: string[];
  /** Ports a tunnel may go to. Package registries use 443 only; tests use others. */
  ports?: number[];
  /** The server's answer for git hosts, for commands that carry a token from `grants`. */
  egress?: EgressPort;
  grants?: ExecGrants;
}

export function hostAllowed(host: string, hosts: string[]): boolean {
  const hostname = host.toLowerCase().replace(/\.$/, '');

  return hosts.some((allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`));
}

/**
 * A proxy on this machine that lets sandboxed commands reach package registries and nothing else. The sandbox allows a command to connect
 * to this proxy only; the proxy opens a tunnel (HTTPS CONNECT) only to a registry host on an allowed port. It never reads the traffic.
 */
export class RegistryProxy {
  private server: Server;
  private sockets = new Set<Socket>();
  readonly ready: Promise<number>;
  private socketServer?: SocketServer;
  private socketFolder?: string;
  /** Where the same proxy listens as a unix socket, for sandboxes whose commands have no network, or undefined where that cannot be made. */
  socketPath?: string;
  private hosts: string[];
  private ports: number[];
  private egress?: EgressPort;
  readonly grants: ExecGrants;

  constructor(opts: RegistryProxyOptions = {}) {
    this.hosts = opts.hosts ?? REGISTRY_HOSTS;
    this.ports = opts.ports ?? [443];
    this.egress = opts.egress;
    this.grants = opts.grants ?? new ExecGrants();
    this.server = createServer((_req, response) => {
      // Plain HTTP through the proxy is not supported: registries use HTTPS.
      response.writeHead(403, { 'content-type': 'text/plain' });
      response.end('Only HTTPS to package registries is allowed here.\n');
    });
    this.server.on('connect', (request, client: Socket, head) => void this.onConnect(request.url, request.headers['proxy-authorization'], client, head));
    this.ready = new Promise((resolve) => this.server.listen(0, '127.0.0.1', () => resolve((this.server.address() as AddressInfo).port)));
    this.server.unref();
    this.listenOnSocket();
  }

  /** A folder only this user can enter, so no other user of the machine can use the proxy through it. */
  private listenOnSocket() {
    if (process.platform === 'win32') {
      return;
    }

    try {
      this.socketFolder = mkdtempSync(join(tmpdir(), 'pengy-proxy-'));
      const path = join(this.socketFolder, 'proxy.sock');
      this.socketServer = createSocketServer((socket) => this.server.emit('connection', socket));
      this.socketServer.on('error', () => (this.socketPath = undefined));
      this.socketServer.listen(path, () => (this.socketPath = path));
      this.socketServer.unref();
    } catch {
      this.socketPath = undefined;
    }
  }

  /** One CONNECT. A command with a token may be served by the server (git hosts with a credential), go straight out, or reach a registry. */
  private async onConnect(target: string | undefined, authorization: string | string[] | undefined, client: Socket, head: Buffer): Promise<void> {
    const [host, portText] = String(target ?? '').split(/:(?=\d+$)/);
    const port = Number(portText || 443);
    const refuse = (): void => void client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    if (!host) {
      return refuse();
    }

    const isEgress = !!this.egress?.isActive();
    const grant = isEgress ? this.grants.lookup(tokenOfProxyHeader(String(authorization ?? ''))) : undefined;
    const isRegistry = hostAllowed(host, this.hosts) && this.ports.includes(port);
    if (!grant && isEgress && !authorization) {
      // Tools send their proxy credentials only after being asked for them.
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="pengy"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');

      return;
    }

    if (!grant) {
      // Not a command of the egress: the proxy is the registry proxy it always was.
      return isRegistry ? this.direct(client, head, host, port) : refuse();
    }

    return this.serveCommand(client, head, { grant, host, port, isRegistry });
  }

  /** A command that proved which chat it is: the server serves the host if the person has a credential for it, else the command's own reach decides. */
  private async serveCommand(
    client: Socket,
    head: Buffer,
    { grant, host, port, isRegistry }: { grant: NonNullable<ReturnType<ExecGrants['lookup']>>; host: string; port: number; isRegistry: boolean }
  ): Promise<void> {
    client.on('error', () => client.destroy());
    const served = await this.egress?.open({ chatId: grant.chatId, host, port }).catch(() => null);
    if (served) {
      return this.bridge(client, served, head);
    }

    if (grant.hasNetwork || (grant.hasRegistries && isRegistry)) {
      return this.direct(client, head, host, port);
    }

    client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
  }

  private bridge(client: Socket, other: Duplex, head: Buffer): void {
    this.sockets.add(client);
    const drop = () => {
      this.sockets.delete(client);
      client.destroy();
      other.destroy();
    };

    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');

    if (head.length) {
      other.write(head);
    }

    other.pipe(client);
    client.pipe(other);
    client.on('error', drop);
    client.on('close', drop);
    other.on('error', drop);
    other.on('close', drop);
  }

  private direct(client: Socket, head: Buffer, host: string, port: number): void {
    const upstream = connect(port, host);
    this.sockets.add(client).add(upstream);
    const drop = () => {
      this.sockets.delete(client);
      this.sockets.delete(upstream);
      client.destroy();
      upstream.destroy();
    };

    let established = false;
    upstream.on('connect', () => {
      established = true;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) {
        upstream.write(head);
      }

      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => {
      if (!established) {
        client.write('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
      }

      drop();
    });
    client.on('error', drop);
    client.on('close', drop);
    upstream.on('close', drop);
  }

  close() {
    for (const socket of this.sockets) {
      socket.destroy();
    }

    this.server.close();
    this.socketServer?.close();
    if (this.socketFolder) {
      rmSync(this.socketFolder, { recursive: true, force: true });
    }
  }
}

/** Environment that points the common tools at the proxy. */
export function proxyEnv(port: number): Record<string, string> {
  const url = `http://127.0.0.1:${port}`;
  const java = `-Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=${port} -Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=${port}`;

  return {
    HTTPS_PROXY: url,
    https_proxy: url,
    HTTP_PROXY: url,
    http_proxy: url,
    NO_PROXY: 'localhost,127.0.0.1',
    no_proxy: 'localhost,127.0.0.1',
    JAVA_TOOL_OPTIONS: java
  };
}
