const LOST = 'pengy:disconnected';
const RESTORED = 'pengy:reconnected';

/** Hears when the connection that brings this page its events is lost, and when it is back. Returns the way to stop. */
export function onConnectionChange(listeners: { onLost: () => void; onRestored: () => void }): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  window.addEventListener(LOST, listeners.onLost);
  window.addEventListener(RESTORED, listeners.onRestored);

  return () => {
    window.removeEventListener(LOST, listeners.onLost);
    window.removeEventListener(RESTORED, listeners.onRestored);
  };
}

export const announceLostConnection = () => window.dispatchEvent(new CustomEvent(LOST));
export const announceRestoredConnection = () => window.dispatchEvent(new CustomEvent(RESTORED));
