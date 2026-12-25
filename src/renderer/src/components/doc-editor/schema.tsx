/** The blocks a document can hold beyond the editor's own: charts, diagrams and links to other artifacts. */
import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core';
import { createReactBlockSpec } from '@blocknote/react';
import { signal } from '@preact/signals';
import { CHIP } from '../../../../shared/doc-chips';
import { copy } from '../../../../themes/active';
import { A2UILinkCard } from '../A2UILinkCard';
import { ArtifactLinkContent } from '../doc-artifact-links';
import { featureArtifactType } from '@/contrib-host/artifact-types';
import { HtmlLinkCard } from '../HtmlLinkCard';
import { MermaidDiagram } from '../MermaidDiagram';

export const editorDark = signal(false);

// Custom block: a bar chart the agent can insert (data is a JSON string prop).
const PriceChart = createReactBlockSpec(
  {
    type: 'priceChart',
    // oxlint-disable-next-line id-denylist -- saved documents store the chart prop as data
    propSchema: { title: { default: copy.editor.doc.chart }, data: { default: '[]' } },
    content: 'none'
  },
  {
    render: (props) => {
      const rows: [string, number][] = JSON.parse(props.block.props.data);
      const max = Math.max(...rows.map((row) => row[1]), 1);

      return (
        <div class="my-1 w-full rounded-lg border bg-card p-4" contentEditable={false}>
          <div class="mb-3 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{props.block.props.title}</div>
          <div class="space-y-2.5">
            {rows.map(([name, value], i) => (
              <div key={name} class="flex items-center gap-3">
                <span class="w-14 text-xs text-muted-foreground">{name}</span>
                <div class="h-5 flex-1 overflow-hidden rounded-sm bg-muted">
                  <div
                    class="h-full origin-left rounded-sm bg-primary/80"
                    style={{ width: `${(value / (max * 1.25)) * 100}%`, animation: `grow-x 0.9s ${300 + i * 150}ms var(--ease) both` }}
                  />
                </div>
                <span class="w-8 text-right font-mono text-xs">${value}</span>
              </div>
            ))}
          </div>
        </div>
      );
    }
  }
);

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

// Custom block: clickable link card to a separate interactive flow artifact (`[[flow:<id>|<title>]]`).
const FlowLinkBlock = createReactBlockSpec(
  {
    type: 'flowLink',
    propSchema: { flowId: { default: '' }, title: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => {
      const LinkCard = featureArtifactType('flow')?.LinkCard;

      return LinkCard ? <LinkCard id={Number(props.block.props.flowId)} title={props.block.props.title} /> : null;
    }
  }
);

// Custom block: clickable link card to a separate A2UI artifact (`[[a2ui:<id>|<title>]]`).
const A2UILinkBlock = createReactBlockSpec(
  {
    type: 'a2uiLink',
    propSchema: { a2uiId: { default: '' }, title: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => <A2UILinkCard a2uiId={Number(props.block.props.a2uiId)} title={props.block.props.title} />
  }
);

// Custom block: clickable link card to a separate HTML mockup artifact (`[[html:<id>|<title>]]`).
const HtmlLinkBlock = createReactBlockSpec(
  {
    type: 'htmlLink',
    propSchema: { htmlId: { default: '' }, title: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => <HtmlLinkCard htmlId={Number(props.block.props.htmlId)} title={props.block.props.title} />
  }
);

export const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    priceChart: PriceChart(),
    mermaid: MermaidBlock(),
    flowLink: FlowLinkBlock(),
    a2uiLink: A2UILinkBlock(),
    htmlLink: HtmlLinkBlock()
  },
  inlineContentSpecs: { ...defaultInlineContentSpecs, [CHIP]: ArtifactLinkContent }
});
