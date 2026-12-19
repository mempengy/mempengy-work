import { signal } from '@preact/signals'
import { classify, MAX_PER_MESSAGE, type Attachment } from '../../shared/attachments'
import { invoke, notice } from './state'

export type { Attachment }

/** Files waiting to go with the next message. `preview` is a local picture URL for images. */
export interface Pending {
  att: Attachment
  preview?: string
}
export const pending = signal<Pending[]>([])

/** Read files the user picked, dropped or pasted, and hand them to the main process. Problems go to the notice bar. */
export async function addFiles(files: File[]) {
  for (const f of files) {
    if (pending.value.length >= MAX_PER_MESSAGE) {
      notice.value = `Up to ${MAX_PER_MESSAGE} files per message.`
      break
    }
    try {
      const bytes = new Uint8Array(await f.arrayBuffer())
      const v = classify(f.name, f.type, bytes.byteLength, bytes.subarray(0, 8000))
      if (!v.ok) {
        notice.value = v.reason
        continue
      }
      const att = await invoke('attachments:add', f.name || 'pasted-image.png', f.type, bytes)
      pending.value = [...pending.value, { att, preview: att.kind === 'image' ? URL.createObjectURL(f) : undefined }]
    } catch (e: any) {
      notice.value = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    }
  }
}

export function removePending(id: string) {
  const p = pending.value.find((x) => x.att.id === id)
  if (p?.preview) URL.revokeObjectURL(p.preview)
  pending.value = pending.value.filter((x) => x.att.id !== id)
  void invoke('attachments:remove', id)
}

/** After sending, the files belong to the message: forget them here without deleting them. */
export function releasePending() {
  for (const p of pending.value) if (p.preview) URL.revokeObjectURL(p.preview)
  pending.value = []
}

const thumbs = new Map<string, Promise<string | null>>()
/** A picture for a sent message, loaded once from the main process. */
export const thumbOf = (id: string) => {
  let t = thumbs.get(id)
  if (!t) thumbs.set(id, (t = invoke('attachments:data', id)))
  return t
}

export const sizeLabel = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)
