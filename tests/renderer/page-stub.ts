// Import this first in a test that loads window code: it gives modules that touch `window` while loading something to touch.
const page = globalThis as { window?: unknown; innerWidth?: number; addEventListener?: unknown; localStorage?: unknown };
page.window ??= {};
page.innerWidth ??= 1200;
page.addEventListener ??= () => undefined;
page.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
