import { createContext } from 'preact';
import { useContext } from 'preact/hooks';

/**
 * Blocks with an id at or below this were already on screen when the chat was opened (or the view is not streaming/loading,
 * which provides `Infinity`). They appear at once; only blocks that arrive live afterwards animate in.
 */
export const Calm = createContext(0);

export const useCanAnimate = (id: number) => useContext(Calm) < id;

export const useEnter = (id: number, cls = 'enter') => (useCanAnimate(id) ? cls : '');
