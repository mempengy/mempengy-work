import { XlsxEditor } from '@betteroffice/xlsx-react'
import { XlsxFormulaBar, XlsxSheetControls, XlsxSnackbar, XlsxToolbar } from './XlsxToolbar'
import type { PaneProps } from './types'

const makeBar = (comment: PaneProps['comment']) => (
  <>
    <XlsxFormulaBar />
    <XlsxToolbar comment={comment} />
    <XlsxSheetControls />
    <XlsxSnackbar />
  </>
)

/** Excel. Like PowerPoint it has no theme, so the grid stays light; the toolbar around it is the app's own. */
export default function XlsxPane({ file, onSave, onState, onReady, comment }: PaneProps) {
  return (
    <XlsxEditor
      file={file}
      toolbar={makeBar(comment)}
      showSheetHeaders
      autosave={{ idleMs: 1500 }}
      onSave={onSave}
      onSaveState={(s, info) => onState(s, info.error)}
      onReady={(api) => onReady(async () => onSave(await api.save()))}
      style={{ height: '100%' }}
    />
  )
}
