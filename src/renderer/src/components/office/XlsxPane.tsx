import { XlsxEditor } from '@betteroffice/xlsx-react'
import { XlsxFormulaBar, XlsxSheetControls, XlsxSnackbar, XlsxToolbar } from './XlsxToolbar'
import type { PaneProps } from './types'

// The editor sizes its scroll spacer to the currently used cells. Keep Excel's
// full default sheet reachable even when the workbook starts mostly empty.
const GRID_SCROLL_CSS = `
[role='application'][aria-label='Spreadsheet editor'] [data-testid='xlsx-scroll'] > :first-child {
  min-width: 1048576px !important;
  min-height: 25165824px !important;
}`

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
    <>
      <style>{GRID_SCROLL_CSS}</style>
      <XlsxEditor
        file={file}
        toolbar={makeBar(comment)}
        showSheetHeaders
        autosave={{ idleMs: 1500 }}
        onSave={onSave}
        onSaveState={(s, info) => onState(s, info.error)}
        onReady={(api) => onReady(async () => onSave(await api.save()))}
        style={{ height: '100%', minHeight: 0, minWidth: 0 }}
      />
    </>
  )
}
