/** What an editor reports about saving the user's changes. */
export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error'

/** What the shell gives each format's pane. Every pane wraps one Better Office editor and speaks only this. */
export interface PaneProps {
  /** The file to open. A pane is remounted (by key) to open a different one. */
  file: Uint8Array
  dark: boolean
  /** Called with the saved file, after the editor's own quiet period. */
  onSave: (bytes: Uint8Array) => void
  onState: (state: SaveState, error?: Error) => void
  /** Hands the shell a way to save right now, for leaving the tab or sending a message. */
  onReady: (saveNow: () => Promise<void>) => void
}
