// How a computer becomes a compute runtime of a server: it trades a single-use join token for its own credential, keeps that credential
// in its data folder, and from then on connects with it. The token is never kept; the credential is never shown.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { join } from 'node:path';
import type { Agent } from 'node:http';
import { CREDENTIAL_FILE, startCompute, type StartComputeOptions } from './compute-main';

/** The join path on a server: `POST /api/compute/join` with the token, answered with the runtime id and credential. */
export const joinUrlOf = (hubUrl: string): URL => new URL('/api/compute/join', hubUrl);

/** Trades a join token for a credential. Throws a sentence a person can act on. */
export function redeemJoinToken(hubUrl: string, token: string, agent?: Agent): Promise<{ runtimeId: string; credential: string }> {
  const url = joinUrlOf(hubUrl);
  const body = JSON.stringify({ token });

  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      { method: 'POST', agent, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, timeout: 15_000 },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (response.statusCode === 200) {
            try {
              resolve(JSON.parse(text) as { runtimeId: string; credential: string });
            } catch {
              reject(new Error("The server answered with something this computer could not read. Is the address the server's?"));
            }

            return;
          }

          reject(
            new Error(
              response.statusCode === 401
                ? 'The server did not accept the join code. It works once and for 15 minutes: add the computer again to get a new one.'
                : `The server refused to add this computer (${response.statusCode}).`
            )
          );
        });
      }
    );
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', (error) => reject(new Error(`Could not reach the server at ${url.origin}: ${error.message}`)));
    request.end(body);
  });
}

/** Whether `NO_PROXY` says to reach this host directly: a name, a `.suffix`, an `*.suffix`, an address, or `*`. */
export function isProxyBypassed(hostname: string, noProxy: string | undefined): boolean {
  return (noProxy ?? '')
    .split(',')
    .map((entry) =>
      entry
        .trim()
        .toLowerCase()
        .replace(/^\*?\./, '')
    )
    .filter(Boolean)
    .some((entry) => entry === '*' || hostname.toLowerCase() === entry || hostname.toLowerCase().endsWith(`.${entry}`));
}

/**
 * The proxy to reach a server through, from the environment, or none. `HTTPS_PROXY` is for `https` addresses only, and a host named in
 * `NO_PROXY` is reached directly, as other tools do: a server on this machine or on the same network never goes out through a proxy.
 */
export async function proxyAgentFor(hubUrl: string, env: NodeJS.ProcessEnv = process.env): Promise<Agent | undefined> {
  const url = new URL(hubUrl);
  const proxy = env.HTTPS_PROXY ?? env.https_proxy;
  if (!proxy || url.protocol !== 'https:' || isProxyBypassed(url.hostname, env.NO_PROXY ?? env.no_proxy)) {
    return undefined;
  }

  const { HttpsProxyAgent } = await import('https-proxy-agent');

  return new HttpsProxyAgent(proxy);
}

export interface ComputeRoleOptions extends Omit<StartComputeOptions, 'credential'> {
  /** The runtime's own credential, when it has one (from the environment). */
  credential?: string;
  /** A join token to trade for one, the first time. */
  joinToken?: string;
}

/**
 * Starts this machine as a compute runtime. It connects with the credential it was given, or the one it saved, or else trades the join
 * token for one and saves it, so a restart reconnects with no token.
 */
export async function startComputeRole(options: ComputeRoleOptions): Promise<{ stop: () => void }> {
  const file = join(options.dataDir, CREDENTIAL_FILE);
  let credential = options.credential?.trim() || undefined;
  if (!credential) {
    try {
      credential = readFileSync(file, 'utf8').trim() || undefined;
    } catch {
      // Not joined yet.
    }
  }

  if (!credential) {
    if (!options.joinToken) {
      throw new Error(
        'This computer has not joined a server yet. Give it the join code the server showed (PENGY_JOIN_TOKEN) or a runtime credential (PENGY_COMPUTE_CREDENTIAL).'
      );
    }

    const joined = await redeemJoinToken(options.hubUrl, options.joinToken, options.agent);
    credential = joined.credential;
    options.runtimeId = joined.runtimeId;
    mkdirSync(options.dataDir, { recursive: true });
    writeFileSync(file, credential, { mode: 0o600 });
  }

  return startCompute({ ...options, credential, runtimeId: options.runtimeId ?? /^pgc_([0-9a-f-]{36})\./.exec(credential)?.[1] });
}
