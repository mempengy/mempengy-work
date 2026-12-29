// Picks single values out of JSON as it passes, however it is cut into pieces and however long it is: only the values asked for are
// held. A string that looks like JSON is a string, so text that quotes a field is not taken for it.

/** A wanted value longer than this is left out. */
const MAX_VALUE = 64 * 1024;
const MAX_KEY = 64;
const MAX_DEPTH = 1000;

interface Frame {
  isObject: boolean;
  isKeyNext: boolean;
  key: string;
}

export class JsonScanner {
  private stack: Frame[] = [];
  private isInString = false;
  private isEscaped = false;
  private key = '';
  /** The wanted value being held, and how deep it started. */
  private held: { path: string; depth: number; text: string } | undefined;
  /** The path of the value that comes next, when it is wanted. */
  private next: string | undefined;

  constructor(
    /** Object keys joined with dots; arrays on the way add nothing. */
    private readonly wanted: ReadonlySet<string>,
    private readonly found: (path: string, value: unknown) => void
  ) {}

  /** What follows is a new document. */
  reset(): void {
    this.stack = [];
    this.isInString = false;
    this.isEscaped = false;
    this.held = undefined;
    this.next = undefined;
  }

  push(text: string): void {
    for (const character of text) {
      this.take(character);
    }
  }

  private take(character: string): void {
    if (this.isInString) {
      this.takeInString(character);

      return;
    }

    // Outside every object and array only the start of one counts: the rest is what surrounds the documents.
    if (!this.stack.length && character !== '{' && character !== '[') {
      return;
    }

    if (this.held && this.stack.length === this.held.depth && (character === ',' || character === '}' || character === ']')) {
      this.finishHeld();
    }

    if (this.next !== undefined && !/\s/.test(character)) {
      this.held = { path: this.next, depth: this.stack.length, text: '' };
      this.next = undefined;
    }

    this.hold(character);
    this.takeStructure(character);
  }

  private takeStructure(character: string): void {
    const frame = this.stack.at(-1);
    if (character === '"') {
      this.isInString = true;
      this.key = '';
    } else if (character === '{' || character === '[') {
      this.open(character === '{');
    } else if (character === '}' || character === ']') {
      this.close();
    } else if (character === ':' && frame?.isObject) {
      this.expectValue();
    } else if (character === ',' && frame?.isObject) {
      frame.isKeyNext = true;
    }
  }

  private open(isObject: boolean): void {
    if (this.stack.length >= MAX_DEPTH) {
      this.reset();
    } else {
      this.stack.push({ isObject, isKeyNext: isObject, key: '' });
    }
  }

  private close(): void {
    this.stack.pop();
    if (this.held && this.stack.length === this.held.depth) {
      this.finishHeld();
    }
  }

  /** After a key's colon: whether what follows is one of those asked for. */
  private expectValue(): void {
    const path = this.stack
      .filter((each) => each.isObject)
      .map((each) => each.key)
      .join('.');
    if (!this.held && this.wanted.has(path)) {
      this.next = path;
    }
  }

  private takeInString(character: string): void {
    this.hold(character);
    const frame = this.stack.at(-1)!;
    if (this.isEscaped) {
      this.isEscaped = false;
    } else if (character === '\\') {
      this.isEscaped = true;
    } else if (character === '"') {
      this.isInString = false;
      if (frame.isObject && frame.isKeyNext) {
        frame.key = this.key;
        frame.isKeyNext = false;
      } else if (this.held && this.stack.length === this.held.depth) {
        this.finishHeld();
      }

      return;
    }

    if (frame.isObject && frame.isKeyNext && this.key.length < MAX_KEY) {
      this.key += character;
    }
  }

  private hold(character: string): void {
    if (this.held) {
      this.held.text += character;
      if (this.held.text.length > MAX_VALUE) {
        this.held = undefined;
      }
    }
  }

  private finishHeld(): void {
    const { path, text } = this.held!;
    this.held = undefined;
    try {
      this.found(path, JSON.parse(text));
    } catch {
      // Cut off or not JSON.
    }
  }
}
