import { XlsxEditor } from '@betteroffice/xlsx-react'
import { XlsxFormulaBar, XlsxSheetControls, XlsxSnackbar, XlsxToolbar } from './XlsxToolbar'
import type { PaneProps } from './types'

const bar = (
  <>
    <XlsxFormulaBar />
    <XlsxToolbar />
    <XlsxSheetControls />
    <XlsxSnackbar />
  </>
)

/** Excel. Like PowerPoint it has no theme, so the grid stays light; the toolbar around it is the app's own. */
export default function XlsxPane({ file, onSave, onState, onReady }: PaneProps) {
  return (
    <XlsxEditor
      file={file}
      toolbar={bar}
      showSheetHeaders
      autosave={{ idleMs: 1500 }}
      onSave={onSave}
      onSaveState={(s, info) => onState(s, info.error)}
      onReady={(api) => onReady(async () => onSave(await api.save()))}
      style={{ height: '100%' }}
    />
  )
}
