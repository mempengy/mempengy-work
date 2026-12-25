import type { CaptureSource } from '../capture';

/** Screen capture. The browser's own channels are its feature's contract. */
export interface CaptureIpc {
  /** Says what the page is about to stream with `getDisplayMedia`. */
  'capture:choose': (source: CaptureSource) => void;
}
