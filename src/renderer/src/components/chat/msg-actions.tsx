import { useState } from 'preact/hooks'
import { Check, Copy } from 'lucide-preact'
import { Tip } from '../ui/tooltip'
import { Button } from '../ui/button'

export function when(at: number) {
  const m = Math.floor((Date.now() - at) / 60000)
  if (m < 1) return 'Just now'
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = new Date(at)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })}, ${time}`
}

export function MsgTime({ at }: { at?: number }) {
  return at === undefined ? null : <span class="mr-1 text-xs text-muted-foreground" title={new Date(at).toLocaleString()}>{when(at)}</span>
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }, () => {})
  }
  return (
    <Tip label={copied ? 'Copied' : 'Copy'}>
      <Button variant="ghost" size="xs" aria-label="Copy message" onClick={copy}>
        {copied ? <Check size={11} /> : <Copy size={11} />}
      </Button>
    </Tip>
  )
}
