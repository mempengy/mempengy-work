import { useRef } from 'preact/hooks'
import { DocxEditor, type DocxEditorRef } from '@betteroffice/docx-react'
import '@betteroffice/docx-react/styles.css'
import type { PaneProps } from './types'

/** Word. The one editor with a colour mode, so it follows the app's. */
export default function DocxPane({ file, dark, onSave, onState, onReady }: PaneProps) {
  const ref = useRef<DocxEditorRef | null>(null)
  return (
    <DocxEditor
      ref={(r: DocxEditorRef | null) => {
        ref.current = r
        if (r) onReady(async () => void (await r.save().then((b) => b && onSave(new Uint8Array(b)))))
      }}
      documentBuffer={file}
      autosave={{ idleMs: 1500 }}
      onSave={(buf) => onSave(new Uint8Array(buf))}
      onSaveState={(s, info) => onState(s, info.error)}
      colorMode={dark ? 'dark' : 'light'}
      style={{ height: '100%' }}
    />
  )
}
