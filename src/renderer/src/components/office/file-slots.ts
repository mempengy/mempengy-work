/**
 * Which copy of an Office file is on screen, and which newer one is loading behind it. A pane that replaces another is built out of
 * sight and takes its place once it has painted, so the editor does not blink.
 */

interface Copy {
  version: number;
  /** Tells apart two opens of the same version. */
  epoch: number;
}

export interface FileSlots<File extends Copy> {
  shown: File | null;
  incoming: File | null;
}

/** A newly read file loads behind the one on screen when it can, and otherwise takes its place at once. */
export function receiveFile<File extends Copy>(slots: FileSlots<File>, file: File, canSwap: boolean): FileSlots<File> {
  return slots.shown && canSwap ? { shown: slots.shown, incoming: file } : { shown: file, incoming: null };
}

/** The incoming file takes the screen. A report from a copy that has since been replaced changes nothing. */
export function showIncoming<File extends Copy>(slots: FileSlots<File>, epoch: number): FileSlots<File> {
  return slots.incoming?.epoch === epoch ? { shown: slots.incoming, incoming: null } : slots;
}

export function dropIncoming<File extends Copy>(slots: FileSlots<File>, epoch: number): FileSlots<File> {
  return slots.incoming?.epoch === epoch ? { shown: slots.shown, incoming: null } : slots;
}

/**
 * Whether an agent's edit may be prepared on the open editor. Not when the store has moved past what the editor holds: the edit
 * would be made on the old deck and undo the newer one.
 */
export function canTakeEdit<File extends Copy>(slots: FileSlots<File>, storedVersion: number): boolean {
  return !!slots.shown && !slots.incoming && storedVersion <= slots.shown.version;
}
