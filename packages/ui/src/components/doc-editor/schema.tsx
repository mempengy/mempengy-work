/** The blocks a document can hold beyond the editor's own: diagrams and links to other artifacts. */
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { createReactBlockSpec } from '@blocknote/react';
import { signal } from '@preact/signals-react';
import { CHIP } from '@mempengy/shared/doc-chips';
import type { ArtifactKind } from '@mempengy/shared/artifact-kinds';
import { ArtifactLinkCard } from '../ArtifactLinkCard';
import { ArtifactLinkContent } from '../doc-artifact-links';
import { MermaidDiagram } from '../MermaidDiagram';

export const editorDark = signal(false);

// Custom block: fenced ```mermaid code block rendered inline, round-tripped back to ```mermaid on save.
const MermaidBlock = createReactBlockSpec(
  {
    type: 'mermaid',
    propSchema: { code: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => <MermaidDiagram code={props.block.props.code} dark={editorDark.value} />
  }
);

// Custom block: clickable link card to a separate artifact (`[[<kind>:<id>|<title>]]` on a line of its own).
const ArtifactLinkBlock = createReactBlockSpec(
  {
    type: 'artifactLink',
    propSchema: { kind: { default: 'doc' }, artifactId: { default: '' }, title: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => (
      <ArtifactLinkCard kind={props.block.props.kind as ArtifactKind} id={Number(props.block.props.artifactId)} title={props.block.props.title} />
    )
  }
);

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    mermaid: MermaidBlock(),
    artifactLink: ArtifactLinkBlock()
  },
  inlineContentSpecs: { ...defaultInlineContentSpecs, [CHIP]: ArtifactLinkContent }
});
