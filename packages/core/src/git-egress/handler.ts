import type { Duplex } from 'node:stream';
import type { GitCredentials } from '../git-credentials';
import type { CertificateAuthority } from './ca';
import type { GitEgress, TunnelRequest } from './egress';

/** What a runtime's channel asks of the server for git traffic. Kept apart from `GitEgress` so the channel knows nothing of credentials. */
export interface EgressHandler {
  /** Whether this owner has anything to route, and the certificate the computer must trust to talk through the server. */
  configFor(ownerId: string): Promise<{ isActive: boolean; caCertificate: string }>;
  /** Opens a connection for a host: the way to serve it, or why not. */
  open(request: TunnelRequest): Promise<{ serve(connection: Duplex): Promise<void> } | { refusal: string }>;
}

export function createEgressHandler(parts: { egress: GitEgress; credentials: GitCredentials; authority: CertificateAuthority }): EgressHandler {
  return {
    configFor: async (ownerId) => {
      const hosts = await parts.credentials.hostsOf(ownerId);

      return { isActive: hosts.length > 0, caCertificate: parts.authority.certificatePem };
    },
    open: async (request) => {
      const refusal = await parts.egress.refusal(request);

      return refusal ? { refusal } : { serve: (connection) => parts.egress.serve(request, connection) };
    }
  };
}
