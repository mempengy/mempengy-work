import { BlockNoteSchema, defaultBlockSpecs } from '@blocknote/core'
import { createReactBlockSpec, useCreateBlockNote } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/shadcn'
import '@blocknote/shadcn/style.css'

// Custom block: a bar chart the agent can insert (data is a JSON string prop).
const PriceChart = createReactBlockSpec(
  {
    type: 'priceChart',
    propSchema: { title: { default: 'Chart' }, data: { default: '[]' } },
    content: 'none'
  },
  {
    render: (props) => {
      const rows: [string, number][] = JSON.parse(props.block.props.data)
      const max = Math.max(...rows.map((r) => r[1]), 1)
      return (
        <div class="my-1 w-full rounded-lg border bg-card p-4" contentEditable={false}>
          <div class="mb-3 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {props.block.props.title}
          </div>
          <div class="space-y-2.5">
            {rows.map(([name, v], i) => (
              <div key={name} class="flex items-center gap-3">
                <span class="w-14 text-xs text-muted-foreground">{name}</span>
                <div class="h-5 flex-1 overflow-hidden rounded bg-muted">
                  <div
                    class="h-full origin-left rounded bg-primary/80"
                    style={{ width: `${(v / (max * 1.25)) * 100}%`, animation: `grow-x 0.9s ${300 + i * 150}ms var(--ease) both` }}
                  />
                </div>
                <span class="w-8 text-right font-mono text-xs">${v}</span>
              </div>
            ))}
          </div>
        </div>
      )
    }
  }
)

const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, priceChart: PriceChart() }
})

const INITIAL: any[] = [
  { type: 'heading', props: { level: 1 }, content: 'Competitor pricing brief' },
  { type: 'paragraph', content: 'Q4 snapshot of team-plan pricing across our three closest competitors.' },
  { type: 'heading', props: { level: 2 }, content: 'Key findings' }
]

export function ArtifactEditor({ dark }: { dark: boolean }) {
  const editor = useCreateBlockNote({ schema, initialContent: INITIAL })
  return (
    <div class="scroll-y h-full">
      <div class="mx-auto max-w-[680px] select-text py-6">
        <BlockNoteView editor={editor} theme={dark ? 'dark' : 'light'} className="pengy-editor" />
      </div>
    </div>
  )
}
