/**
 * What the app does with the files that artifacts of kind `office` hold (Excel and PowerPoint): make a blank one, read it as text, and
 * list the slides of a deck for pins. The engine comes from the feature that owns the format, so the core never imports a codec.
 * Without one a file reads as empty text and has no slides.
 */
import type { DeckPage } from '../shared/slide-pin';
import type { OfficeFormat } from '../shared/ipc';

export interface FileEngine {
  blank(format: OfficeFormat): Promise<Uint8Array>;
  /** The file as the text the document view and the agent read; empty when the file cannot be read. */
  textOf(bytes: Uint8Array, format: OfficeFormat): Promise<string>;
  /** Every slide of a deck as a picture, in order. */
  slidePictures(bytes: Uint8Array): Promise<{ png: Uint8Array; width: number; height: number }[]>;
  /** Runs `fn` on the slides of a deck file. The pages are good only until it returns. */
  withDeckPages<TResult>(bytes: Uint8Array, fn: (pages: DeckPage[]) => TResult): Promise<TResult>;
}

let engine: FileEngine | undefined;

/** Called once when the feature that owns the formats starts (and by tests). */
export const setFileEngine = (given: FileEngine | undefined): void => {
  engine = given;
};

export function blankFile(format: OfficeFormat): Promise<Uint8Array> {
  if (!engine) {
    return Promise.reject(new Error(`No feature makes ${format} files in this build.`));
  }

  return engine.blank(format);
}

export const textOfFile = async (bytes: Uint8Array, format: OfficeFormat): Promise<string> => (engine ? engine.textOf(bytes, format) : '');

export const slidePicturesOf = async (bytes: Uint8Array): Promise<{ png: Uint8Array; width: number; height: number }[]> =>
  engine ? engine.slidePictures(bytes) : [];

export const withDeckPages = async <TResult>(bytes: Uint8Array, fn: (pages: DeckPage[]) => TResult): Promise<TResult> =>
  engine ? engine.withDeckPages(bytes, fn) : fn([]);
