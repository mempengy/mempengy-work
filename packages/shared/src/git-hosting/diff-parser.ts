import type { DiffFile, DiffFileStatus, DiffHunk, DiffLine, DiffSide } from './review';

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/** Parses a standard unified diff (from `git diff` or a PR/MR patch) into structured files, hunks and line numbers. */
export function parseUnifiedDiff(raw: string): DiffFile[] {
  if (!raw.trim()) {
    return [];
  }

  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const flushHunk = () => {
    if (current && currentHunk) {
      current.hunks.push(currentHunk);
      currentHunk = null;
    }
  };

  const flushFile = () => {
    flushHunk();
    if (current) {
      files.push(current);
      current = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('diff --git ')) {
      flushFile();
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const oldPath = match ? unquoteGitPath(match[1]) : '';
      const path = match ? unquoteGitPath(match[2]) : '';
      current = {
        path,
        oldPath: oldPath && oldPath !== path ? oldPath : undefined,
        status: 'modified',
        additions: 0,
        deletions: 0,
        isBinary: false,
        hunks: []
      };
      continue;
    }

    if (!current) {
      continue;
    }

    if (line.startsWith('new file mode ')) {
      current.status = 'added';
      continue;
    }

    if (line.startsWith('deleted file mode ')) {
      current.status = 'deleted';
      continue;
    }

    if (line.startsWith('rename from ')) {
      current.status = 'renamed';
      current.oldPath = unquoteGitPath(line.slice('rename from '.length));
      continue;
    }

    if (line.startsWith('rename to ')) {
      current.status = 'renamed';
      current.path = unquoteGitPath(line.slice('rename to '.length));
      continue;
    }

    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      current.isBinary = true;
      continue;
    }

    if (
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('index ') ||
      line.startsWith('old mode ') ||
      line.startsWith('new mode ') ||
      line.startsWith('similarity index ')
    ) {
      continue;
    }

    const hunkMatch = HUNK_HEADER.exec(line);
    if (hunkMatch) {
      flushHunk();
      oldLine = Number(hunkMatch[1]);
      const oldCount = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      newLine = Number(hunkMatch[3]);
      const newCount = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      currentHunk = { header: line, oldStart: oldLine, oldCount, newStart: newLine, newCount, lines: [] };
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith('\\ No newline at end of file')) {
      continue;
    }

    if (line.startsWith('+')) {
      currentHunk.lines.push({ kind: 'add', oldLine: null, newLine, content: line.slice(1) });
      current.additions++;
      newLine++;
    } else if (line.startsWith('-')) {
      currentHunk.lines.push({ kind: 'del', oldLine, newLine: null, content: line.slice(1) });
      current.deletions++;
      oldLine++;
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({ kind: 'context', oldLine, newLine, content: line.slice(1) });
      oldLine++;
      newLine++;
    }
  }

  flushFile();

  return files;
}

/** Parses a single file's patch string (e.g. from GitHub `/pulls/:num/files` or GitLab `/diffs`). */
export function parseSingleFilePatch(input: {
  path: string;
  oldPath?: string;
  status: DiffFileStatus;
  patch?: string;
  additions?: number;
  deletions?: number;
  isBinary?: boolean;
}): DiffFile {
  if (!input.patch || input.isBinary) {
    return {
      path: input.path,
      oldPath: input.oldPath,
      status: input.status,
      additions: input.additions ?? 0,
      deletions: input.deletions ?? 0,
      isBinary: Boolean(input.isBinary),
      hunks: []
    };
  }

  const synthetic = `diff --git a/${input.oldPath ?? input.path} b/${input.path}\n${input.patch}`;
  const parsed = parseUnifiedDiff(synthetic)[0];
  if (!parsed) {
    return {
      path: input.path,
      oldPath: input.oldPath,
      status: input.status,
      additions: input.additions ?? 0,
      deletions: input.deletions ?? 0,
      isBinary: false,
      hunks: []
    };
  }

  parsed.status = input.status;
  parsed.oldPath = input.oldPath && input.oldPath !== input.path ? input.oldPath : undefined;
  if (input.additions !== undefined) {
    parsed.additions = input.additions;
  }

  if (input.deletions !== undefined) {
    parsed.deletions = input.deletions;
  }

  return parsed;
}

/** Formats a file's hunks with explicit line numbers and side markers so LLMs never miscount diff line numbers. */
export function formatNumberedDiff(file: DiffFile): string {
  if (file.isBinary) {
    return `File: ${file.path} (${file.status}, binary)`;
  }

  const out: string[] = [`File: ${file.path} (${file.status}, +${file.additions} -${file.deletions})`];
  for (const hunk of file.hunks) {
    out.push(hunk.header);
    for (const entry of hunk.lines) {
      if (entry.kind === 'del') {
        out.push(`-${String(entry.oldLine ?? '').padStart(4)} | ${entry.content}`);
      } else if (entry.kind === 'add') {
        out.push(`+${String(entry.newLine ?? '').padStart(4)} | ${entry.content}`);
      } else {
        out.push(` ${String(entry.newLine ?? '').padStart(4)} | ${entry.content}`);
      }
    }
  }

  return out.join('\n');
}

/** Validates or snaps a proposed `(side, line)` to an actual line present in `file`'s diff hunks; returns null if outside the diff. */
export function resolveDiffAnchor(file: DiffFile, side: DiffSide, line: number): { side: DiffSide; line: number } | null {
  const candidates: { side: DiffSide; line: number }[] = [];
  for (const hunk of file.hunks) {
    for (const entry of hunk.lines) {
      if (side === 'old' && entry.oldLine !== null) {
        candidates.push({ side: 'old', line: entry.oldLine });
      } else if (side === 'new' && entry.newLine !== null) {
        candidates.push({ side: 'new', line: entry.newLine });
      }
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  const exact = candidates.find((candidate) => candidate.line === line);
  if (exact) {
    return exact;
  }

  let nearest: { side: DiffSide; line: number } | null = null;
  let bestDistance = 4;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate.line - line);
    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = candidate;
    }
  }

  return nearest;
}

/** Extracts a compact pre-numbered snippet around `line` for inline Q&A context. */
export function extractHunkContext(file: DiffFile, side: DiffSide, line: number, radius = 25): string {
  const matchedHunks = file.hunks.filter((hunk) =>
    hunk.lines.some((entry) => {
      const target = side === 'old' ? entry.oldLine : entry.newLine;

      return target !== null && Math.abs(target - line) <= radius;
    })
  );

  if (matchedHunks.length === 0) {
    return formatNumberedDiff(file).slice(0, 6000);
  }

  const lines: string[] = [`File: ${file.path} (${file.status})`];
  for (const hunk of matchedHunks) {
    lines.push(hunk.header);
    for (const entry of hunk.lines) {
      const target = side === 'old' ? entry.oldLine : entry.newLine;
      if (target !== null && Math.abs(target - line) > radius) {
        continue;
      }

      lines.push(formatLine(entry));
    }
  }

  return lines.join('\n');
}

function formatLine(entry: DiffLine): string {
  if (entry.kind === 'del') {
    return `-${String(entry.oldLine ?? '').padStart(4)} | ${entry.content}`;
  }

  if (entry.kind === 'add') {
    return `+${String(entry.newLine ?? '').padStart(4)} | ${entry.content}`;
  }

  return ` ${String(entry.newLine ?? '').padStart(4)} | ${entry.content}`;
}

/** Rough token estimate (~4 chars/token) used to display diff size before running a review. */
export function estimateDiffTokens(files: readonly DiffFile[]): number {
  let chars = 0;
  for (const file of files) {
    if (file.isBinary) {
      continue;
    }

    chars += file.path.length + 40;
    for (const hunk of file.hunks) {
      chars += hunk.header.length + 1;
      for (const entry of hunk.lines) {
        chars += entry.content.length + 10;
      }
    }
  }

  return Math.max(100, Math.ceil(chars / 4));
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }

  return trimmed;
}
