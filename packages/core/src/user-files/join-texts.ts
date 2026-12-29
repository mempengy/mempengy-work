import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '@mempengy/shared/guards';
import type { JoinTexts } from './types';

/** Takes from `mine` only what differs from `base`, so a field nobody changed here keeps what the other server wrote. */
export function joinRecords(base: Record<string, unknown>, mine: Record<string, unknown>, theirs: Record<string, unknown>): Record<string, unknown> {
  const joined: [string, unknown][] = [];
  for (const field of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    const [before, here, there] = [base, mine, theirs].map((record) => (Object.hasOwn(record, field) ? record[field] : undefined));
    let value = here;
    if (isDeepStrictEqual(here, before)) {
      value = there;
    } else if (isRecord(here) && isRecord(there)) {
      value = joinRecords(isRecord(before) ? before : {}, here, there);
    }

    if (value !== undefined) {
      joined.push([field, value]);
    }
  }

  return Object.fromEntries(joined);
}

function parseRecord(text: string | undefined): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text ?? '{}');

    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Two servers changed one JSON file at once: each keeps its own changes, and where both changed the same value the later save wins. */
export const joinJson: JoinTexts = ({ base, mine, theirs }) => {
  const [before, here, there] = [base, mine, theirs].map(parseRecord);

  return here && there ? JSON.stringify(joinRecords(before ?? {}, here, there), null, 2) : mine;
};
