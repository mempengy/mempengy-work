// What the operator says in the environment about connections made for users. Read here once, and passed on as values.
import { readAllowedInternalHosts, type AddressPolicy } from './network';

const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];

/** Whether Node was told to send its requests through the proxy the environment names. Without that it ignores those variables. */
const isProxyInUse = (environment: NodeJS.ProcessEnv) =>
  (environment.NODE_USE_ENV_PROXY === '1' || /(^|\s)--use-env-proxy(\s|$)/.test(environment.NODE_OPTIONS ?? '')) &&
  PROXY_VARIABLES.some((name) => environment[name]);

/**
 * The address rules for the gateway and git. A proxy looks names up itself, so the address that was checked would not be the one
 * connected to: a server set up with one is refused at start.
 */
export function readAddressPolicy(environment: NodeJS.ProcessEnv): AddressPolicy {
  if (isProxyInUse(environment)) {
    throw new Error(
      'PENGY_AGENT_IN_CONTAINER=1 cannot be used with an outgoing proxy: a proxy looks names up itself, so internal addresses could not be kept from containers. Unset NODE_USE_ENV_PROXY and the proxy variables.'
    );
  }

  return { allowedInternalHosts: readAllowedInternalHosts(environment.PENGY_ALLOWED_INTERNAL_HOSTS) };
}
