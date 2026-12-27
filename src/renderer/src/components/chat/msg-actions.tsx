import { useState } from 'preact/hooks';
import { Check, Copy } from 'lucide-preact';
import { Tip } from '../ui/tooltip';
import { Button } from '../ui/button';
import { copy as catalog } from '../../../../themes/active';

export function when(at: number) {
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) {
    return catalog.chat.time.justNow;
  }

  if (minutes < 60) {
    return catalog.chat.time.minutes(minutes);
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return catalog.chat.time.hours(hours);
  }

  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })}, ${time}`;
}

export function MsgTime({ at }: { at?: number }) {
  return at === undefined ? null : (
    <span class="mr-1 text-xs text-muted-foreground" title={new Date(at).toLocaleString()}>
      {when(at)}
    </span>
  );
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {}
    );
  };

  return (
    <Tip label={copied ? catalog.common.copied : catalog.common.copy}>
      <Button variant="ghost" size="xs" aria-label={catalog.chat.actions.copyMessage} onClick={copy}>
        {copied ? <Check size={11} /> : <Copy size={11} />}
      </Button>
    </Tip>
  );
}
