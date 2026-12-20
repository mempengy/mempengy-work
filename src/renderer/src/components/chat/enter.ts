import { createContext } from 'preact'
import { useContext } from 'preact/hooks'

/**
 * Blocks with an id at or below this were already on screen when the chat was opened. They appear at once; only blocks that
 * arrive afterwards fade in, so switching chats looks the same every time.
 */
export const Calm = createContext(0)

export const useEnter = (id: number, cls = 'enter') => (useContext(Calm) >= id ? '' : cls)
