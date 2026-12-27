import { useEffect, useRef } from 'preact/hooks';
import type { DiffFile, PrivateNote } from '@mempengy/shared/features/code-review/common/types';
import { scrollToFile, scrollToFinding } from './scrollTargets';
import { activeFilePath } from './state';

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) {
    return false;
  }

  return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT' || element.isContentEditable;
}

interface Shortcuts {
  files: readonly DiffFile[];
  findings: readonly PrivateNote[];
  viewedPaths: ReadonlySet<string>;
  isBlocked: boolean;
  onToggleViewed: (filePath: string, viewed: boolean) => void;
}

/** J and K walk the files, N the findings, V marks the current file viewed. Listens once and reads the latest state when a key comes. */
export function useReviewShortcuts(shortcuts: Shortcuts): void {
  const latest = useRef(shortcuts);
  latest.current = shortcuts;
  const findingCursor = useRef(-1);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const { files, findings, viewedPaths, isBlocked, onToggleViewed } = latest.current;
      if (e.metaKey || e.ctrlKey || e.altKey || isBlocked || isTypingTarget(e.target)) {
        return;
      }

      const current = activeFilePath.peek();
      if (e.key === 'j' || e.key === 'k') {
        const index = files.findIndex((file) => file.path === current);
        const next = files[Math.min(files.length - 1, Math.max(0, index + (e.key === 'j' ? 1 : -1)))];
        if (next) {
          e.preventDefault();
          scrollToFile(next.path);
        }
      } else if (e.key === 'n' && findings.length > 0) {
        e.preventDefault();
        findingCursor.current = (findingCursor.current + 1) % findings.length;
        scrollToFinding(findings[findingCursor.current]);
      } else if (e.key === 'v' && current) {
        e.preventDefault();
        onToggleViewed(current, !viewedPaths.has(current));
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
