/** Which addresses a browser tab may open. */

import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';

const PRIVATE_HOST =
  /^((.+\.)?localhost|127\..*|10\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*|169\.254\..*|0\.0\.0\.0|\[::1?\]|\[(f[cd][0-9a-f]{2}|fe80|::ffff):.*\]|.*\.local)$/i;

/** The only names a chat's own server is reached by. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** This machine or a private network. A name that only resolves to one is not recognised. */
export const isLocalHost = (hostname: string) => PRIVATE_HOST.test(hostname.replace(/\.$/, ''));

/** The port of this machine the address names, or null when it is not one a chat's server could be at. */
export function loopbackPort(url: URL): number | null {
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    return null;
  }

  return Number(url.port) || (url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80);
}

/** The address as a URL, taking https when it names no scheme (http for this machine). Throws for anything but a web address. */
export function parseWebAddress(raw: string): URL {
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw);
  const scheme = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(raw) ? 'http' : 'https';
  let url: URL;
  try {
    url = new URL(hasScheme ? raw : `${scheme}://${raw}`);
  } catch {
    throw new Error(browserCopy.system.invalidUrl(raw));
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(browserCopy.system.blockedScheme(url.protocol));
  }

  return url;
}
