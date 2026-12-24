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

  return `${[`# ${title.trim()}`, ...body].join('\n\n')}\n`;
}

export const pendingCount = (md: string) => (md.match(new RegExp(PENDING.source, 'g')) ?? []).length;

interface Span {
  start: number;
  bodyStart: number;
  end: number;
  level: number;
}

/** A heading as it is compared: letter case and Markdown marks do not make it another one. */
export const normalizeHeading = (text: string) =>
  text
    .replace(/[#*_`\\]/g, '')
    .trim()
    .toLowerCase();

interface Heading {
  at: number;
  end: number;
  level: number;
  text: string;
}

/** Every heading line, in order. Ignores code fences. */
function headingLines(md: string): Heading[] {
  let offset = 0;
  let isInFence = false;
  const found: Heading[] = [];
  for (const line of md.split('\n')) {
    if (/^\s*```/.test(line)) {
      isInFence = !isInFence;
    }

    const match = !isInFence && line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (match) {
      found.push({ at: offset, end: offset + line.length, level: match[1].length, text: match[2] });
    }

    offset += line.length + 1;
  }

  return found;
}

/** Each heading with the text directly under it, up to the next heading of any level. */
export function ownSections(md: string): { heading: string; level: number; body: string }[] {
  const found = headingLines(md);

  return found.map(({ text, level, end }, index) => ({ heading: text, level, body: md.slice(end, found[index + 1]?.at ?? md.length).trim() }));
}

/** From the heading line to the next heading of the same or a higher level. */
function spanOf(md: string, found: Heading[], index: number): Span {
  const { at, end, level } = found[index];
  const next = found.slice(index + 1).find((later) => later.level <= level);

  return { start: at, bodyStart: Math.min(end + 1, md.length), end: next ? next.at : md.length, level };
}

/** Where the sections under this heading lie. More than one when the document uses the heading again. */
export function findSections(md: string, heading: string): Span[] {
  const found = headingLines(md);
  const want = normalizeHeading(heading);

  return found.flatMap((candidate, index) => (normalizeHeading(candidate.text) === want ? [spanOf(md, found, index)] : []));
}

/** The first section under this heading. */
export const findSection = (md: string, heading: string): Span | null => findSections(md, heading)[0] ?? null;

export const headings = (md: string) => headingLines(md).map((heading) => heading.text);

const noHeading = (md: string, heading: string) =>
  `There is no heading "${heading}". Headings: ${
    headings(md)
      .map((title) => `"${title}"`)
      .join(', ') || '(none)'
  }.`;

/** The headings alone, each with the length of its section (subsections included) and whether it is still to be written. */
export function describeOutline(md: string): string {
  const found = headingLines(md);

  return found
    .map((heading, index) => {
      const { bodyStart, end } = spanOf(md, found, index);
      const body = md.slice(bodyStart, end).trim();
      const isPending = new RegExp(`^${PENDING.source}$`).test(body);

      return `${'#'.repeat(heading.level)} ${heading.text} (${isPending ? 'pending' : `${body.length.toLocaleString('en-US')} characters`})`;
    })
    .join('\n');
}

/** The text of these sections, headings included, in the order asked for. Throws a message the model can act on. */
export function readSections(md: string, wanted: string[]): string {
  return wanted
    .flatMap((heading) => {
      const sections = findSections(md, heading);
      if (!sections.length) {
        throw new Error(noHeading(md, heading));
      }

      return sections.map(({ start, end }) => md.slice(start, end).trim());
    })
    .join('\n\n');
}

/**
 * Write a section's body. Only a section that is still pending (or empty) can be filled, so the agent never
 * overwrites text the user typed or an earlier write. Throws a message the model can act on.
 */
export function fillSection(md: string, heading: string, body: string): string {
  const section = findSection(md, heading);
  if (!section) {
    throw new Error(noHeading(md, heading));
  }

  const current = md.slice(section.bodyStart, section.end).trim();
  if (current && !new RegExp(`^${PENDING.source}$`).test(current)) {
    throw new Error(`Section "${heading}" already has content (the user may have written it). Use artifact_edit to change it.`);
  }

  const text = body
    .replace(/^\s*#{1,6}\s+.*\n+/, (match) => (normalizeHeading(match.replace(/^\s*#+\s+/, '')) === normalizeHeading(heading) ? '' : match))
    .trim(); // drop a repeated heading line

  return `${md.slice(0, section.bodyStart)}\n${text}\n\n${md.slice(section.end).replace(/^\n+/, '')}`;
}
