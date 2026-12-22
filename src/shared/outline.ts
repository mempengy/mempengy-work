// Outline-first documents: a section that has not been written yet holds one marker line, `[[pending: what goes here]]`.
// The editor shows it as a placeholder; the agent replaces it with artifact_section.

/** Matches a marker, tolerating the backslashes a markdown round trip may add before brackets. */
export const PENDING = /\\?\[\\?\[pending:\s*([^\]\\]*?)\s*\\?\]\\?\]/;

export interface OutlineItem {
  heading: string;
  intent?: string;
  level?: number;
}

export const marker = (intent?: string) => `[[pending: ${(intent ?? 'to be written').replace(/[\]\[\n]/g, ' ').trim()}]]`;

/** A new document: the title, then each heading followed by its pending marker. */
export function buildOutline(title: string, items: OutlineItem[]): string {
  const body = items.map((i) => `${'#'.repeat(i.level ?? 2)} ${i.heading.trim()}\n\n${marker(i.intent)}`);

  return [`# ${title.trim()}`, ...body].join('\n\n') + '\n';
}

export const pendingCount = (md: string) => (md.match(new RegExp(PENDING.source, 'g')) ?? []).length;

interface Span {
  start: number;
  bodyStart: number;
  end: number;
  level: number;
}

const norm = (s: string) =>
  s
    .replace(/[#*_`\\]/g, '')
    .trim()
    .toLowerCase();

/** Where a heading's section lies: from the heading line to the next heading of the same or a higher level. Ignores code fences. */
function findSection(md: string, heading: string): Span | null {
  const lines = md.split('\n');
  let offset = 0;
  let fence = false;
  const heads: { at: number; end: number; level: number; text: string }[] = [];
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      fence = !fence;
    }

    const m = !fence && line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (m) {
      heads.push({ at: offset, end: offset + line.length, level: m[1].length, text: m[2] });
    }

    offset += line.length + 1;
  }

  const want = norm(heading);
  const i = heads.findIndex((h) => norm(h.text) === want);
  if (i < 0) {
    return null;
  }

  const next = heads.slice(i + 1).find((h) => h.level <= heads[i].level);

  return { start: heads[i].at, bodyStart: Math.min(heads[i].end + 1, md.length), end: next ? next.at : md.length, level: heads[i].level };
}

export const headings = (md: string) => {
  let fence = false;
  const out: string[] = [];
  for (const line of md.split('\n')) {
    if (/^\s*```/.test(line)) {
      fence = !fence;
    }

    const m = !fence && line.match(/^#{1,6}\s+(.*?)\s*#*\s*$/);
    if (m) {
      out.push(m[1]);
    }
  }

  return out;
};

/**
 * Write a section's body. Only a section that is still pending (or empty) can be filled, so the agent never
 * overwrites text the user typed or an earlier write. Throws a message the model can act on.
 */
export function fillSection(md: string, heading: string, body: string): string {
  const s = findSection(md, heading);
  if (!s) {
    throw new Error(
      `There is no heading "${heading}". Headings: ${
        headings(md)
          .map((h) => `"${h}"`)
          .join(', ') || '(none)'
      }.`
    );
  }

  const current = md.slice(s.bodyStart, s.end).trim();
  if (current && !new RegExp(`^${PENDING.source}$`).test(current)) {
    throw new Error(`Section "${heading}" already has content (the user may have written it). Use artifact_edit to change it.`);
  }

  const text = body.replace(/^\s*#{1,6}\s+.*\n+/, (m) => (norm(m.replace(/^\s*#+\s+/, '')) === norm(heading) ? '' : m)).trim(); // drop a repeated heading line

  return md.slice(0, s.bodyStart) + '\n' + text + '\n\n' + md.slice(s.end).replace(/^\n+/, '');
}
