import { signal } from '@preact/signals'
import { useState } from 'preact/hooks'
import type { ThreadRow } from '../../../shared/ipc'
import { api } from '@/api'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { Modal } from './ui/dialog'

/** The chat the export dialog is open for, or null when it is closed. */
export const exportTarget = signal<ThreadRow | null>(null)

/** Says what an export file holds, lets the user add the reasoning, then asks where to save it. */
export function ExportDialog() {
  const t = exportTarget.value
  const [reasoning, setReasoning] = useState(false)
  const [toolCalls, setToolCalls] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const close = () => { exportTarget.value = null; setError('') }
  const save = async () => {
    if (!t) return
    setBusy(true)
    setError('')
    try {
      const path = await api.threads.export(t.id, { reasoning, toolCalls })
      if (path) close() // null: the user cancelled the save dialog, so stay here
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal open={!!t} onOpenChange={(o) => !o && close()} title="Export chat" description={t ? `“${t.title}” will be saved as a Markdown (.md) file.` : ''}>
      <div class="space-y-3 text-[13px]">
        <div>
          <p class="font-medium">Included</p>
          <ul class="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
            <li>The chat title and every message you sent, in order</li>
            <li>The assistant’s replies</li>
            <li>A one-line note for each tool the assistant used (the name only)</li>
            <li>Errors that came up</li>
            <li>The names of attached files</li>
          </ul>
        </div>
        <div>
          <p class="font-medium">Not included</p>
          <ul class="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
            <li>Attachment contents and files the assistant created or changed</li>
            <li>Work done by sub-agents</li>
          </ul>
        </div>
        <label class="flex cursor-default items-start gap-2 rounded-md border bg-muted/30 p-2.5">
          <Checkbox class="mt-0.5" checked={reasoning} onChange={(e) => setReasoning((e.target as HTMLInputElement).checked)} />
          <span>
            <span class="font-medium">Also include the reasoning trace</span>
            <span class="block text-xs text-muted-foreground">The assistant’s thinking before each reply, in a collapsible section. It can be long and may contain details you did not see in the chat.</span>
          </span>
        </label>
        <label class="flex cursor-default items-start gap-2 rounded-md border bg-muted/30 p-2.5">
          <Checkbox class="mt-0.5" checked={toolCalls} onChange={(e) => setToolCalls((e.target as HTMLInputElement).checked)} />
          <span>
            <span class="font-medium">Also include tool calls</span>
            <span class="block text-xs text-muted-foreground">Logs the full input and output of every tool call in place of the one-line note. Outputs such as file contents or command results can be large and may include sensitive data.</span>
          </span>
        </label>
        {error && <p class="text-xs text-destructive">{error}</p>}
      </div>
      <div class="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>Cancel</Button>
        <Button disabled={busy} onClick={() => void save()}>Choose location…</Button>
      </div>
    </Modal>
  )
}
