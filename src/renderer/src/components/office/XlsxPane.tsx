import { XlsxEditor } from '@betteroffice/xlsx-react'
import type { PaneProps } from './types'

/** Excel. Like PowerPoint it has no theme, so it stays light. */
export default function XlsxPane({ file, onSave, onState, onReady }: PaneProps) {
  return (
    <XlsxEditor
      file={file}
      autosave={{ idleMs: 1500 }}
      onSave={onSave}
      onSaveState={(s, info) => onState(s, info.error)}
      onReady={(api) => onReady(async () => onSave(await api.save()))}
      style={{ height: '100%' }}
    />
  )
}
