import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import type { Duplex } from 'node:stream';

/** What the proxy on a computer needs of the server-side egress, wherever it is: in this process, or across the executor channel. */
export interface EgressPort {
  /** Whether anything is set up: a person who has no git credential has commands that behave as they always did. */
  isActive(): boolean;
  /** A file with the CA bundle plus the egress authority, for tools to trust. Undefined until the server has sent its certificate. */
  caBundlePath(): string | undefined;
  /** Dummy CLI environment variables contributed by registered git providers so CLIs start without a local login. */
  cliEnv?(): Record<string, string>;
  /** A connection to `host`, answered by the server, or null when the server has nothing to do for that host. */
  open(request: { scope: GrantScope; host: string; port: number }): Promise<Duplex | null>;
}

/**
 * Who a command runs for. A chat's command is checked against that chat: whose it is, whether it runs, whether it may use an account.
 * A service command is the core's own, run for a person outside any chat (a feature's cache of clones): it may only read.
 */
export type GrantScope = { kind: 'chat'; chatId: string } | { kind: 'service'; ownerId: string };

/** What a running command may do through the proxy, found by the token in its proxy address. */
export interface ExecGrant {
  scope: GrantScope;
  /** The command has network access: a connection the server does not serve may go straight out. */
  hasNetwork: boolean;
  /** The command may reach package registries through the proxy. */
  hasRegistries: boolean;
}

/** The tokens in the proxy addresses of commands that are running. A token works until its command ends, and only on this machine. */
export class ExecGrants {
  private readonly grants = new Map<string, ExecGrant>();

  register(grant: ExecGrant): string {
    const token = `pgx_${randomBytes(18).toString('base64url')}`;
    this.grants.set(token, grant);

    return token;
  }

  lookup(token: string | undefined): ExecGrant | undefined {
    return token ? this.grants.get(token) : undefined;
  }

  release(token: string): void {
    this.grants.delete(token);
  }
}

/** The user name of a Basic `Proxy-Authorization` header, where the command's token is. */
export function tokenOfProxyHeader(header: string | undefined): string | undefined {
  const match = /^Basic\s+(.+)$/i.exec(header ?? '');

  return match ? Buffer.from(match[1], 'base64').toString().split(':')[0] : undefined;
}

/** Writes the trusted roots of Node plus the egress authority to a file, for the tools that take one bundle (`git`, `curl`, `gh`, `pip`). */
export function writeCaBundle(folder: string, authorityPem: string): string {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'egress-ca-bundle.pem');
  writeFileSync(file, `${rootCertificates.join('\n')}\n${authorityPem}\n`);

  return file;
}

/** The environment that makes a command's tools use the proxy and trust the authority. */
export function egressEnv(
  port: number,
  token: string,
  caBundle: string | undefined,
  caCertificatePath?: string,
  cliEnv?: Record<string, string>
): Record<string, string> {
  const url = `http://${token}:x@127.0.0.1:${port}`;

  return {
    HTTPS_PROXY: url,
    https_proxy: url,
    NO_PROXY: 'localhost,127.0.0.1',
    no_proxy: 'localhost,127.0.0.1',
    ...cliEnv,
    ...(caBundle
      ? {
          GIT_SSL_CAINFO: caBundle,
          SSL_CERT_FILE: caBundle,
          CURL_CA_BUNDLE: caBundle,
          REQUESTS_CA_BUNDLE: caBundle,
          NODE_EXTRA_CA_CERTS: caCertificatePath ?? caBundle
        }
      : {})
  };
}
