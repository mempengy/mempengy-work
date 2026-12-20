import { useRef } from 'preact/hooks'
import { PptxEditor } from '@betteroffice/pptx-react'
import { Floating } from './Floating'
import { PptxToolbar } from './PptxToolbar'
import type { PaneProps } from './types'

/** The slide being shown. The editor offers no callback for it, but its slide list marks the current one. */
const currentSlideId = (): string | undefined =>
  document.querySelector<HTMLElement>("[data-testid='pptx-worker-editor'] button[data-slide-id][aria-current='page']")?.dataset['slideId']

type Api = NonNullable<ReturnType<typeof useRef<Parameters<NonNullable<React.ComponentProps<typeof PptxEditor>['onReady']>>[0] | null>>['current']>

/** Sets (or, with `null`, clears) the current slide's own background through the editor, so it can be undone with the rest. */
async function setBackground(api: Api | null, rgb: string | null): Promise<void> {
  const slideId = currentSlideId()
  if (!api || !slideId) return
  await api.applyEdits({
    expectVersion: await api.version(),
    steps: [{ op: 'setSlideBackground', target: { slideId }, background: rgb ? { type: 'solid', color: { rgb } } : null }]
  } as never)
}

const makeBar = (apply: (rgb: string | null) => void, comment: PaneProps['comment']) => (
  <Floating bottom={8} plain>
    <PptxToolbar setBackground={apply} comment={comment} />
  </Floating>
)

/** PowerPoint. The slide itself stays white, like a slide on a desk; the panels around it follow the app's light or dark theme. */
export default function PptxPane({ file, onSave, onState, onReady, onEmpty, comment }: PaneProps) {
  /** Deleting the last slide removes the slide list too, with its Add button, so the user cannot get another slide. Tell the shell. */
  const check = async (api: { readContent: () => Promise<{ ok: boolean; slides?: unknown[] }> }) => {
    const r = await api.readContent().catch(() => null)
    if (r?.ok) onEmpty?.((r.slides?.length ?? 0) === 0)
  }
  const editor = useRef<Parameters<NonNullable<React.ComponentProps<typeof PptxEditor>['onReady']>>[0] | null>(null)
  const bar = makeBar((rgb) => void setBackground(editor.current, rgb).catch(() => undefined), comment)
  return (
    <>
    {/* The editor has no switch for its speaker-notes box, which is the only <label> directly under its root; a light editor does without. Its slate-blue panels become a darker shade of the app's warm gray (same hue, so the slide still stands out; the editor is light-only, so it is fixed, not themed). */}
    <style>{`[data-testid='pptx-worker-editor'] > label { display: none !important; }
      [data-testid='pptx-worker-editor'] div[style*='rgb(226, 232, 240)'] { background: var(--pptx-canvas) !important; }
      [data-testid='pptx-worker-editor'] { --pptx-canvas: oklch(0.945 0.006 78); --pptx-list: oklch(0.97 0.005 78); }
      .dark [data-testid='pptx-worker-editor'] { --pptx-canvas: oklch(0.145 0.008 255); --pptx-list: oklch(0.2 0.009 255); }
      [data-testid='pptx-worker-editor'] div[style*='rgb(238, 241, 245)'] { background: var(--pptx-list) !important; border-right-color: var(--border) !important; }
      /* Adding and deleting slides live in the toolbar; hide the editor's own buttons under the list. */
      [data-testid='pptx-worker-editor'] div[style*='flex-wrap: wrap'][style*='padding-top: 8px'] { display: none !important; }`}</style>
    <PptxEditor
      file={file}
      toolbar={bar}
      autosave={{ idleMs: 1500 }}
      onSave={onSave}
      onSaveState={(s, info) => onState(s, info.error)}
      onReady={(api) => {
        editor.current = api
        onReady(async () => void (await api.save()))
        void check(api as never)
      }}
      onDocumentChange={() => editor.current && void check(editor.current as never)}
      style={{ height: '100%' }}
    />
    </>
  )
}
