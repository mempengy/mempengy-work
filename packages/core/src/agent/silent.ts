/**
 * What an agent writes when it has nothing to say. Small models find it hard to end a turn with no text, so they are given something
 * to write, and it is taken out before the chat sees or saves it.
 */
export const SILENT_MARKER = '[silent]';

const startsLikeMarker = (text: string): boolean => SILENT_MARKER.startsWith(text.toLowerCase());

/**
 * Takes the marker out of one message at a time, as it streams. A message that starts with the marker is dropped whole, with whatever
 * the model added after it. At the end of a message only the marker goes. Anywhere else it is ordinary text.
 */
export class SilentFilter {
  private hasWritten = false;
  private isSilent = false;
  /** Text not passed on yet, because it may turn out to be the marker. */
  private held = '';

  /** Takes the next piece of the message and returns what can be shown now. */
  push(piece: string): string {
    if (this.isSilent) {
      return '';
    }

    this.held += piece;
    if (!this.hasWritten) {
      const start = this.held.trimStart();
      if (start.toLowerCase().startsWith(SILENT_MARKER)) {
        this.isSilent = true;
        this.held = '';

        return '';
      }

      if (startsLikeMarker(start)) {
        return '';
      }
    }

    return this.release(this.heldFrom());
  }

  /** The message is complete: returns what was held back, without the marker, and gets ready for the next one. */
  end(): string {
    const isMarker = this.held.trim().toLowerCase() === SILENT_MARKER;
    const rest = isMarker ? '' : this.held;
    this.held = '';
    this.hasWritten = false;
    this.isSilent = false;

    return rest;
  }

  private release(until: number): string {
    const shown = this.held.slice(0, until);
    this.held = this.held.slice(until);
    this.hasWritten ||= shown.length > 0;

    return shown;
  }

  /** Where a possible marker starts at the end of what is held: white space, then the marker or its beginning. */
  private heldFrom(): number {
    const tail = /\s+(\[[a-z]*\]?\s*)?$/i.exec(this.held);
    if (!tail) {
      // The white space before it was held on its own, or the marker has nothing before it: then it is ordinary text.
      return this.held.length;
    }

    return startsLikeMarker((tail[1] ?? '').trimEnd()) ? tail.index : this.held.length;
  }
}
