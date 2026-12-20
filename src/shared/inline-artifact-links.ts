import type { ArtifactKind } from './ipc'

export type InlineArtifactMarker = { type: 'artifact'; id: number; kind: ArtifactKind; title: string }
export type InlineArtifactPart = { type: 'text'; value: string } | InlineArtifactMarker

const markerPattern = /\\?\[\\?\[(doc|flow|a2ui|html|office):[ \t]*(\d+)(?:[ \t]*\\?\|[ \t]*([^\]\\\r\n]*?))?[ \t]*\\?\]\\?\]/g

/** Split artifact markers embedded in prose, leaving all other text untouched. */
export function splitArtifactMarkers(text: string): InlineArtifactPart[] {
  const markerRegex = new RegExp(markerPattern.source, 'g')
  const parts: InlineArtifactPart[] = []
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = markerRegex.exec(text))) {
    const id = Number(match[2])
    if (!Number.isInteger(id) || id <= 0) continue
    if (match.index > cursor) parts.push({ type: 'text', value: text.slice(cursor, match.index) })
    parts.push({ type: 'artifact', kind: match[1] as ArtifactKind, id, title: (match[3] ?? '').trim() })
    cursor = markerRegex.lastIndex
  }

  if (cursor < text.length) parts.push({ type: 'text', value: text.slice(cursor) })
  return parts.length ? parts : [{ type: 'text', value: text }]
}

const skipChildren = new Set(['code', 'inlineCode', 'link', 'linkReference', 'image', 'imageReference', 'html'])

/** Remark plugin: replace artifact-marker text with custom inline nodes for the chat renderer. */
export function remarkArtifactLinks() {
  return (tree: any) => {
    const visit = (node: any) => {
      if (!node || skipChildren.has(node.type) || !Array.isArray(node.children)) return
      const children: any[] = []
      for (const child of node.children) {
        if (child.type !== 'text' || typeof child.value !== 'string') {
          visit(child)
          children.push(child)
          continue
        }

        for (const part of splitArtifactMarkers(child.value)) {
          if (part.type === 'text') {
            if (part.value) children.push({ ...child, value: part.value })
            continue
          }
          const label = part.title || `${part.kind} #${part.id}`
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
          })
        }
      }
      node.children = children
    }
    visit(tree)
  }
}
