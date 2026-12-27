const SPACE = /\s/;

/**
 * Cuts `text` before its last `count` words, so that only those need an element each. A word carries the white space in front
 * of it, and is known by where it starts, which stays the same while text is added after it.
 */
export function splitFreshWords(text: string, count: number) {
  let start = text.length;
  const skipBack = (isSpace: boolean) => {
    while (start > 0 && SPACE.test(text[start - 1]) === isSpace) {
      start--;
    }
  };

  skipBack(true);
  for (let i = 0; i < count && start > 0; i++) {
    skipBack(false);
    skipBack(true);
  }

  let offset = start;
  const words = (text.slice(start).match(/\s*\S+/g) ?? []).map((word) => {
    const fresh = { offset, text: word };
    offset += word.length;

    return fresh;
  });

  return { settled: text.slice(0, start), words, trailing: text.slice(offset) };
}
