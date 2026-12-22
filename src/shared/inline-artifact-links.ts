import type { ArtifactKind } from './ipc';

export type InlineArtifactMarker = { type: 'artifact'; id: number; kind: ArtifactKind; title: string };
export type InlineArtifactPart = { type: 'text'; value: string } | InlineArtifactMarker;

const markerPattern = /\\?\[\\?\[(doc|flow|a2ui|html|office):[ \t]*(\d+)(?:[ \t]*\\?\|[ \t]*([^\]\\\r\n]*?))?[ \t]*\\?\]\\?\]/g;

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
    if (!Number.isInteger(id) || id <= 0) {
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
  markdown.replace(/^[ \t>]*\|.*$/gm, (row) => row.replace(/(\[\[(?:doc|flow|a2ui|html|office):[ \t]*\d+[ \t]*)(?<!\\)\|(?=[^\]\n|]*\]\])/g, '$1\\|'));

const skipChildren = new Set(['code', 'inlineCode', 'link', 'linkReference', 'image', 'imageReference', 'html']);

/** Remark plugin: replace artifact-marker text with custom inline nodes for the chat renderer. */
export function remarkArtifactLinks() {
  return (tree: any) => {
    const visit = (node: any) => {
      if (!node || skipChildren.has(node.type) || !Array.isArray(node.children)) {
        return;
      }

      const children: any[] = [];
      for (const child of node.children) {
        if (child.type !== 'text' || typeof child.value !== 'string') {
          visit(child);
          children.push(child);
          continue;
        }

        for (const part of splitArtifactMarkers(child.value)) {
          if (part.type === 'text') {
            if (part.value) {
              children.push({ ...child, value: part.value });
            }

            continue;
          }

          const label = part.title || `${part.kind} #${part.id}`;
          children.push({
            type: 'link',
            url: '',
            children: [{ type: 'text', value: label }],
            data: {
              hName: 'pengy-artifact-link',
              hProperties: {
                'data-artifact-id': String(part.id),
                'data-artifact-kind': part.kind,
                'data-artifact-title': part.title
              }
            }
          });
        }
      }

      node.children = children;
    };

    visit(tree);
  };
}
