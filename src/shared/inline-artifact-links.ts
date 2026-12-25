import type { ArtifactKind } from './ipc';
import { isArtifactKind } from './artifact-kinds';

export type InlineArtifactMarker = { type: 'artifact'; id: number; kind: ArtifactKind; title: string };
export type InlineArtifactPart = { type: 'text'; value: string } | InlineArtifactMarker;

const markerPattern = /\\?\[\\?\[([a-z][a-z0-9]*):[ \t]*(\d+)(?:[ \t]*\\?\|[ \t]*([^\]\\\r\n]*?))?[ \t]*\\?\]\\?\]/g;

const standalonePattern = new RegExp(`^${markerPattern.source}$`);

/** The link that a line of text is, when the line holds nothing else; null otherwise. */
export function parseArtifactLink(text: string): InlineArtifactMarker | null {
  const match = text.trim().match(standalonePattern);
  const id = Number(match?.[2]);
  if (!match || !isArtifactKind(match[1]) || !Number.isInteger(id) || id <= 0) {
    return null;
  }

  return { type: 'artifact', kind: match[1] as ArtifactKind, id, title: (match[3] ?? '').trim() };
}

export interface MarkerMatch {
  index: number;
  end: number;
  marker: InlineArtifactMarker;
}

/** Every artifact marker in `text`, with where it sits. */
export function findArtifactMarkers(text: string): MarkerMatch[] {
  const found: MarkerMatch[] = [];
  for (const match of text.matchAll(markerPattern)) {
    const id = Number(match[2]);
    if (!isArtifactKind(match[1]) || !Number.isInteger(id) || id <= 0) {
      continue;
    }

    found.push({
      index: match.index,
      end: match.index + match[0].length,
      marker: { type: 'artifact', kind: match[1] as ArtifactKind, id, title: (match[3] ?? '').trim() }
    });
  }

  return found;
}

/** Split artifact markers embedded in prose, leaving all other text untouched. */
export function splitArtifactMarkers(text: string): InlineArtifactPart[] {
  const parts: InlineArtifactPart[] = [];
  let cursor = 0;
  for (const { index, end, marker } of findArtifactMarkers(text)) {
    if (index > cursor) {
      parts.push({ type: 'text', value: text.slice(cursor, index) });
    }

    parts.push(marker);
    cursor = end;
  }

  if (cursor < text.length) {
    parts.push({ type: 'text', value: text.slice(cursor) });
  }

  return parts.length ? parts : [{ type: 'text', value: text }];
}

export const artifactMarker = (kind: ArtifactKind, id: number, title?: string) => {
  const name = title?.replace(/[\[\]|\n]/g, ' ').trim();

  return name ? `[[${kind}:${id}|${name}]]` : `[[${kind}:${id}]]`;
};

/** A bare `|` inside a marker would split a table row in two; agents and people write it that way. */
export const escapeMarkerPipes = (markdown: string) =>
  markdown.replace(/^[ \t>]*\|.*$/gm, (row) => row.replace(/(\[\[(?:[a-z][a-z0-9]*):[ \t]*\d+[ \t]*)(?<!\\)\|(?=[^\]\n|]*\]\])/g, '$1\\|'));

const skipChildren = new Set(['code', 'inlineCode', 'link', 'linkReference', 'image', 'imageReference', 'html']);

/** The parts of a markdown syntax node that this plugin reads or writes. */
interface MarkdownNode {
  type: string;
  value?: unknown;
  url?: string;
  children?: MarkdownNode[];
  // oxlint-disable-next-line id-denylist -- key of the markdown syntax tree
  data?: Record<string, unknown>;
}

const toArtifactNode = (marker: InlineArtifactMarker): MarkdownNode => ({
  type: 'link',
  url: '',
  children: [{ type: 'text', value: marker.title || `${marker.kind} #${marker.id}` }],
  // oxlint-disable-next-line id-denylist -- key of the markdown syntax tree
  data: {
    hName: 'pengy-artifact-link',
    hProperties: {
      'data-artifact-id': String(marker.id),
      'data-artifact-kind': marker.kind,
      'data-artifact-title': marker.title
    }
  }
});

/** A text node cut at its markers. Empty text between two of them is dropped. */
const splitTextNode = (node: MarkdownNode, text: string): MarkdownNode[] =>
  splitArtifactMarkers(text).flatMap((part) => {
    if (part.type !== 'text') {
      return [toArtifactNode(part)];
    }

    return part.value ? [{ ...node, value: part.value }] : [];
  });

/** Remark plugin: replace artifact-marker text with custom inline nodes for the chat renderer. */
export function remarkArtifactLinks() {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (!node || skipChildren.has(node.type) || !Array.isArray(node.children)) {
        return;
      }

      const children: MarkdownNode[] = [];
      for (const child of node.children) {
        if (child.type !== 'text' || typeof child.value !== 'string') {
          visit(child);
          children.push(child);
          continue;
        }

        children.push(...splitTextNode(child, child.value));
      }

      node.children = children;
    };

    visit(tree);
  };
}
