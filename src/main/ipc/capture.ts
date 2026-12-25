import type { Deps, Handlers } from './types';

/** The screen capture channel: which stream a page may have. The browser's own channels belong to its feature. */
export const captureHandlers = ({ capture }: Deps) =>
  ({
    'capture:choose': (_e, source) => capture.choose(source)
  }) satisfies Partial<Handlers>;
