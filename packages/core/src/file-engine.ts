/**
 * What the app does with the files that artifacts of kind `file` hold: make a blank one, read it as text, print it, and keep the
 * comments on it in place when it changes. Each engine is for one format and comes from the feature that owns the format
 * (`fileEngines` on its `MainFeature`, registered once per process), so the core never imports a codec or knows what a comment points
 * at in a file. A format with no engine reads as empty text and its comments keep no place.
 */
import type { FileAnchor, FileFormat } from '@mempengy/shared/ipc';

/** Where a comment points, in words for the agent: `line` says where, `focus` what to do about it. */
export interface AnchorWords {
  line: string;
  focus: string;
}

/** A comment as the engine is given it. */
export interface AnchoredComment {
  anchor: FileAnchor | null;
  quote: string;
}

/** A comment's place after the file changed. `isNewlyLost` is set when what it pointed at is gone and was there before. */
export interface FollowedAnchor {
  anchor: FileAnchor;
  quote: string;
  isNewlyLost: boolean;
}

export interface FileEngine {
  /** What a new file of the format is called until it is named. */
  untitled: string;
  /** The name of the tool group that changes files of the format. */
  toolGroup: string;
  /** What the agent needs to know to answer a comment on a file of the format; added to what `artifact_comments` says. */
  commentGuide?: string;
  /** What `target` means when the agent comments on a file of the format. */
  commentTarget?: string;
  blank(): Promise<Uint8Array>;
  /** The file as the text the document view and the agent read; empty when the file cannot be read. */
  textOf(bytes: Uint8Array): Promise<string>;
  /** The file as a PDF, or null when the format has no print form. */
  exportPdf?(bytes: Uint8Array): Promise<Uint8Array | null>;
  /** Where in the file a place the user picked is, with the name to give the comment's passage; undefined when it is nowhere. */
  anchorAt?(bytes: Uint8Array, spot: unknown): Promise<{ anchor: FileAnchor; quote: string } | undefined>;
  /** The anchor for a comment the agent leaves; throws, saying why, when the place does not exist. */
  anchorFor?(bytes: Uint8Array, place: { quote: string; target?: string; words?: string }): Promise<FileAnchor | undefined>;
  /** Where each comment points after the file changed from `before` to `after`; null for one that points nowhere. */
  followAnchors?(before: Uint8Array, after: Uint8Array, comments: AnchoredComment[]): Promise<(FollowedAnchor | null)[]>;
  /** An anchor in words, or null when it is not one of this format's. */
  wordsOfAnchor?(anchor: FileAnchor): AnchorWords | null;
}

// oxlint-disable-next-line user-scopes/no-module-state -- the engine registry: code that features bring, no user's data.
const engines = new Map<FileFormat, FileEngine>();

/** Called when a feature that owns formats starts (and by tests). A format given again is replaced. */
export const registerFileEngine = (format: FileFormat, engine: FileEngine): void => void engines.set(format, engine);

/** Forgets every engine; for tests. */
export const clearFileEngines = (): void => engines.clear();

/** The formats a feature makes files of. */
export const fileFormats = (): FileFormat[] => [...engines.keys()];

/** Whether a feature makes files of this format. */
export const hasFileEngine = (format: FileFormat): boolean => engines.has(format);

/** What a new file of the format is called until it is named. */
export const untitledFile = (format: FileFormat): string => engines.get(format)?.untitled ?? format;

/** The name of the tool group that changes files of the format, if a feature says. */
export const toolGroupOfFile = (format: FileFormat): string | undefined => engines.get(format)?.toolGroup;

/** What each feature that owns formats says about answering comments, once each. */
export const commentGuides = (): string[] => [
  ...new Set([...engines.values()].map((engine) => engine.commentGuide).filter((guide): guide is string => !!guide))
];

/** What `target` means for the formats that take one, once each. */
export const commentTargets = (): string[] => [
  ...new Set([...engines.values()].map((engine) => engine.commentTarget).filter((target): target is string => !!target))
];

export function blankFile(format: FileFormat): Promise<Uint8Array> {
  const engine = engines.get(format);
  if (!engine) {
    return Promise.reject(new Error(`No feature makes ${format} files in this build.`));
  }

  return engine.blank();
}

export const textOfFile = async (bytes: Uint8Array, format: FileFormat): Promise<string> => (await engines.get(format)?.textOf(bytes)) ?? '';

/** The file as a PDF; null when the format has none. */
export const pdfOfFile = async (bytes: Uint8Array, format: FileFormat): Promise<Uint8Array | null> => (await engines.get(format)?.exportPdf?.(bytes)) ?? null;

export const anchorAtFile = async (format: FileFormat, bytes: Uint8Array, spot: unknown) => engines.get(format)?.anchorAt?.(bytes, spot);

export const anchorForFile = async (format: FileFormat, bytes: Uint8Array, place: { quote: string; target?: string; words?: string }) =>
  engines.get(format)?.anchorFor?.(bytes, place);

/** Whether files of the format keep their comments in place. */
export const canFollowAnchors = (format: FileFormat): boolean => !!engines.get(format)?.followAnchors;

export const followAnchorsOfFile = async (format: FileFormat, before: Uint8Array, after: Uint8Array, comments: AnchoredComment[]) =>
  (await engines.get(format)?.followAnchors?.(before, after, comments)) ?? comments.map(() => null);

/** An anchor in words, whichever format it is of; null when no feature knows it. */
export function wordsOfAnchor(anchor: FileAnchor): AnchorWords | null {
  for (const engine of engines.values()) {
    const words = engine.wordsOfAnchor?.(anchor);
    if (words) {
      return words;
    }
  }

  return null;
}

/** Where a comment points, in words for the agent; empty when it points nowhere in particular. */
export const lineOfAnchor = (anchor: FileAnchor | null | undefined): string => (anchor ? (wordsOfAnchor(anchor)?.line ?? '') : '');
