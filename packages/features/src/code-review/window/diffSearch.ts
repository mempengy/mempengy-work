import { signal } from '@preact/signals-react';
import type { DiffFile, DiffSide } from '@mempengy/shared/features/code-review/common/types';
import { activeFilePath, requestFileReveal } from './state';

export interface DiffSearchMatch {
  id: string;
  filePath: string;
  side: DiffSide;
  lineNumber: number;
  startCol: number;
  endCol: number;
}

export interface DiffSearchState {
  isOpen: boolean;
  query: string;
  isCaseSensitive: boolean;
  activeIndex: number;
  focusTick: number;
  matches: DiffSearchMatch[];
}

export const diffSearch = signal<DiffSearchState>({
  isOpen: false,
  query: '',
  isCaseSensitive: false,
  activeIndex: 0,
  focusTick: 0,
  matches: []
});

export function openDiffSearch(): void {
  const current = diffSearch.peek();
  diffSearch.value = { ...current, isOpen: true, focusTick: current.focusTick + 1 };
}

export function closeDiffSearch(): void {
  const current = diffSearch.peek();
  if (!current.isOpen) {
    return;
  }

  diffSearch.value = { ...current, isOpen: false };
}

export function resetDiffSearch(): void {
  diffSearch.value = { isOpen: false, query: '', isCaseSensitive: false, activeIndex: 0, focusTick: 0, matches: [] };
}

export function collectDiffMatches(files: readonly DiffFile[], query: string, isCaseSensitive: boolean): DiffSearchMatch[] {
  if (!query) {
    return [];
  }

  const needle = isCaseSensitive ? query : query.toLowerCase();
  const matches: DiffSearchMatch[] = [];

  for (const file of files) {
    for (const hunk of file.hunks) {
      for (const entry of hunk.lines) {
        const haystack = isCaseSensitive ? entry.content : entry.content.toLowerCase();
        const side: DiffSide = entry.kind === 'del' ? 'old' : 'new';
        const lineNumber = side === 'old' ? entry.oldLine : entry.newLine;
        if (lineNumber === null) {
          continue;
        }

        let offset = 0;
        let occurrence = 0;
        while (offset <= haystack.length - needle.length) {
          const foundAt = haystack.indexOf(needle, offset);
          if (foundAt === -1) {
            break;
          }

          matches.push({
            id: `${file.path}:${side}:${lineNumber}:${occurrence}`,
            filePath: file.path,
            side,
            lineNumber,
            startCol: foundAt,
            endCol: foundAt + needle.length
          });
          occurrence += 1;
          offset = foundAt + needle.length;
        }
      }
    }
  }

  return matches;
}

const RETRY_MS = 50;
const MAX_ATTEMPTS = 24;

export function scrollToSearchMatch(match: DiffSearchMatch | undefined): void {
  if (!match) {
    return;
  }

  activeFilePath.value = match.filePath;
  requestFileReveal(match.filePath);

  let attempts = 0;
  const tryScroll = () => {
    const exact = document.querySelector<HTMLElement>(`[data-search-match="${CSS.escape(match.id)}"]`);
    if (exact) {
      exact.scrollIntoView({ behavior: attempts === 0 ? 'smooth' : 'auto', block: 'center', inline: 'nearest' });

      return;
    }

    attempts += 1;
    if (attempts >= MAX_ATTEMPTS) {
      document.getElementById(`file-${match.filePath}`)?.scrollIntoView({ behavior: 'auto', block: 'start' });

      return;
    }

    setTimeout(tryScroll, RETRY_MS);
  };

  tryScroll();
}

export function setDiffSearchQuery(files: readonly DiffFile[], query: string): void {
  const current = diffSearch.peek();
  const matches = collectDiffMatches(files, query, current.isCaseSensitive);
  diffSearch.value = { ...current, query, matches, activeIndex: 0 };
  if (matches.length > 0) {
    scrollToSearchMatch(matches[0]);
  }
}

export function toggleDiffSearchCase(files: readonly DiffFile[]): void {
  const current = diffSearch.peek();
  const isCaseSensitive = !current.isCaseSensitive;
  const matches = collectDiffMatches(files, current.query, isCaseSensitive);
  diffSearch.value = { ...current, isCaseSensitive, matches, activeIndex: 0 };
  if (matches.length > 0) {
    scrollToSearchMatch(matches[0]);
  }
}

export function stepDiffSearch(delta: 1 | -1): void {
  const current = diffSearch.peek();
  const total = current.matches.length;
  if (total === 0) {
    return;
  }

  const nextIndex = (current.activeIndex + delta + total) % total;
  diffSearch.value = { ...current, activeIndex: nextIndex };
  scrollToSearchMatch(current.matches[nextIndex]);
}
