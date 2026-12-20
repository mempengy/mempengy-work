import { PptxEditor } from '@betteroffice/pptx-react'
import type { PaneProps } from './types'

/** PowerPoint. The editor has no theme of its own, so it stays light in dark mode, like a slide on a desk. */
export default function PptxPane({ file, onSave, onState, onReady }: PaneProps) {
  return (
    <PptxEditor
      file={file}
      autosave={{ idleMs: 1500 }}
      onSave={onSave}
      onSaveState={(s, info) => onState(s, info.error)}
      onReady={(api) => onReady(async () => void (await api.save()))}
      style={{ height: '100%' }}
    />
  )
}
