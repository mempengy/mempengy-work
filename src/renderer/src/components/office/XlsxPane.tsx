import { EditorToolbar, ToolbarCommand, ToolbarGroup, ToolbarSeparator, XlsxEditor } from '@betteroffice/xlsx-react'
import type { PaneProps } from './types'

/** The basics: undo, text style, colour, alignment, number format, with the formula bar under them. A grid wants a docked bar, not a floating one. */
const bar = (
  <div class="pengy-flat" style={{ borderBottom: '1px solid rgba(0,0,0,.1)', background: '#fff', flex: 'none' }}>
    <style>{`.pengy-flat div { background: transparent !important; border-radius: 0 !important; }`}</style>
    <EditorToolbar mode="commands">
      <div style={{ height: 40, display: 'flex', alignItems: 'center' }}>
      <EditorToolbar.Toolbar mode="commands">
        <ToolbarGroup label="History">
          <ToolbarCommand id="undo" />
          <ToolbarCommand id="redo" />
        </ToolbarGroup>
        <ToolbarSeparator />
        <ToolbarGroup label="Text">
          <ToolbarCommand id="bold" />
          <ToolbarCommand id="italic" />
          <ToolbarCommand id="textColor" />
          <ToolbarCommand id="fillColor" />
        </ToolbarGroup>
        <ToolbarSeparator />
        <ToolbarGroup label="Cells">
          <ToolbarCommand id="horizontalAlignment" />
          <ToolbarCommand id="numberFormat" />
        </ToolbarGroup>
      </EditorToolbar.Toolbar>
      </div>
      <div style={{ height: 34, padding: '0 8px', display: 'flex', alignItems: 'center' }}>
        <EditorToolbar.FormulaBar />
      </div>
    </EditorToolbar>
  </div>
)

/** Excel. Like PowerPoint it has no theme, so it stays light. */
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
