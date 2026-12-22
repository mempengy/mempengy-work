/** Which addresses a browser tab may open. */
import { copy } from '../../themes/active';

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.0\.0\.0|\[?::1\]?$|.*\.local$)/i;

/** The address as a URL, taking https when it names no scheme. Throws for one that is not allowed. */
export function checkAddress(raw: string, allowLocal = false): URL {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new Error(copy.system.browser.invalidUrl(raw));
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(copy.system.browser.blockedScheme(url.protocol));
  }

  if (!allowLocal && PRIVATE_HOST.test(url.hostname)) {
    throw new Error(copy.system.browser.blockedAddress(url.hostname));
  }

  return url;
}
