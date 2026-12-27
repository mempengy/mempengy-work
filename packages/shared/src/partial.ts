/**
 * Read one string field out of a JSON object that is still being written (a tool call's arguments as they stream).
 * Returns the text so far, and whether the closing quote has arrived. Null if the key has not started yet.
 */
export function partialString(json: string, key: string): { value: string; closed: boolean } | null {
  const match = new RegExp(`"${key}"\\s*:\\s*"`).exec(json);
  if (!match) {
    return null;
  }

  let out = '';
  let i = match.index + match[0].length;
  while (i < json.length) {
    const char = json[i];
    if (char === '"') {
      return { value: out, closed: true };
    }

    if (char !== '\\') {
      out += char;
      i++;
      continue;
    }

    const following = json[i + 1];
    if (following === undefined) {
      break;
    } // an escape cut in half: wait for the rest

    if (following === 'u') {
      const hex = json.slice(i + 2, i + 6);
      if (hex.length < 4) {
        break;
      }

      if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += following; // not a real escape: keep the letter, like any other unknown escape
        i += 2;
        continue;
      }

      out += String.fromCharCode(parseInt(hex, 16));
      i += 6;
      continue;
    }

    out += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[following] ?? following;
    i += 2;
  }

  return { value: out, closed: false };
}
