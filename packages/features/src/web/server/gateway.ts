// The search services' keys, added by the gateway of a server whose users have containers: each to its own service only.
import type { GatewaySecretRule } from '@mempengy/feature-api/main';

const SERVICES: Record<string, { name: string; headers: (key: string) => Record<string, string> }> = {
  'https://api.search.brave.com': { name: 'brave', headers: (key) => ({ 'x-subscription-token': key }) },
  'https://api.tavily.com': { name: 'tavily', headers: (key) => ({ authorization: `Bearer ${key}` }) },
  'https://api.exa.ai': { name: 'exa', headers: (key) => ({ 'x-api-key': key }) }
};

export const searchGatewaySecrets: GatewaySecretRule = {
  kind: 'feature',
  find({ id, target }, kept) {
    const service = id === 'search' ? SERVICES[target.origin] : undefined;
    const key = service && kept.secret(service.name);

    return key ? { origins: [target.origin], headers: service.headers(key) } : undefined;
  }
};
