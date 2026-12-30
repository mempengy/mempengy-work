import { bytes } from './bytes';
import { useEffect, useState } from 'react';
import type { DataUsage } from '@mempengy/shared/ipc';
import { api } from '@/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Modal } from '../ui/dialog';
import { errText } from './shared';
import { Alert } from '../ui/alert';
import { personaName } from '../../state';
import { copy } from '@mempengy/themes/active';

/** Deleting everything, behind a typed confirmation. */

export const CONFIRM_WORD = 'clear';

/** What clearing deletes, beside what it leaves. */
export function ClearSummary({ usage }: { usage: DataUsage | null }) {
  return (
    <div className="grid grid-cols-2 gap-2.5 text-xs leading-relaxed">
      <div className="rounded-lg bg-danger/10 px-3 py-2.5">
        <div className="mb-1 font-medium text-danger">{copy.settings.data.clear.deleted}</div>
        <ul className="list-disc pl-4">
          <li>{copy.settings.data.clear.chats(usage ? copy.settings.data.chatCount(usage.chats) : copy.settings.data.clear.everyChat)}</li>
          <li>{copy.settings.data.clear.usageStats}</li>
          <li>{copy.settings.data.clear.artifacts}</li>
          <li>{copy.settings.data.clear.files(personaName(), usage ? ` (${bytes(usage.workspaces)})` : '')}</li>
        </ul>
      </div>
      <div className="rounded-lg bg-muted/60 px-3 py-2.5">
        <div className="mb-1 font-medium">{copy.settings.data.clear.stays}</div>
        <ul className="list-disc pl-4">
          <li>{copy.settings.data.clear.settings}</li>
          <li>{copy.settings.data.clear.featureSettings}</li>
          <li>{copy.settings.data.clear.folders}</li>
        </ul>
      </div>
    </div>
  );
}

/** The word to type before anything is deleted. */
export function ConfirmWord({
  confirmWord = CONFIRM_WORD,
  word,
  onWord,
  onSubmit
}: {
  confirmWord?: string;
  word: string;
  onWord: (word: string) => void;
  onSubmit: () => void;
}) {
  return (
    <>
      <label className="mt-4 block text-xs font-medium" htmlFor="clear-confirm">
        {copy.settings.data.clear.type}
        <span className="font-mono">{confirmWord}</span>
        {copy.settings.data.clear.toConfirm}
      </label>
      <Input
        id="clear-confirm"
        className="mt-1 h-8 text-xs"
        placeholder={confirmWord}
        autoComplete="off"
        spellCheck={false}
        value={word}
        onChange={(e) => onWord((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => e.key === 'Enter' && onSubmit()}
      />
    </>
  );
}

export function ClearDialog({
  open,
  onOpenChange,
  usage,
  onExport
}: {
  open: boolean;
  onOpenChange: (isOpen: boolean) => void;
  usage: DataUsage | null;
  onExport: () => void;
}) {
  const [word, setWord] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setWord('');
      setError('');
      setBusy(false);
    }
  }, [open]);
  const submit = async () => {
    if (busy) {
      return;
    }

    if (word.trim().toLowerCase() !== CONFIRM_WORD) {
      return setError(copy.settings.data.clear.typeConfirm(CONFIRM_WORD));
    }

    setBusy(true);
    try {
      await api.data.clear();
    } catch (e) {
      setBusy(false);
      setError(errText(e));
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={copy.settings.data.clear.title} description={copy.settings.data.clear.warning(personaName())}>
      <ClearSummary usage={usage} />
      <p className="mt-3 text-xs text-muted-foreground">
        {copy.settings.data.clear.copyFirst}{' '}
        <button
          className="text-primary underline-offset-2 hover:underline"
          onClick={() => {
            onOpenChange(false);

            return onExport();
          }}
        >
          {copy.settings.data.exportAll}
        </button>
      </p>
      <ConfirmWord
        word={word}
        onWord={(next) => {
          setWord(next);
          setError('');
        }}
        onSubmit={() => void submit()}
      />
      {error && <Alert className="mt-2">{error}</Alert>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          {copy.common.cancel}
        </Button>
        <Button variant="danger" className="border-transparent bg-danger text-on-color hover:bg-danger hover:opacity-90" onClick={() => void submit()}>
          {busy ? copy.settings.data.clear.clearing : copy.settings.data.clear.action}
        </Button>
      </div>
    </Modal>
  );
}

export const ROW = 'flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3';

export function ClearSection({ isBusy, onOpen }: { isBusy: boolean; onOpen: () => void }) {
  return (
    <section>
      <h4 className="text-[13px] font-medium">{copy.settings.data.clear.section}</h4>
      <p className="mt-0.5 text-xs text-muted-foreground">{copy.settings.data.clear.sectionDetail}</p>
      <div className={`mt-3 ${ROW} border-danger/30`}>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium">{copy.settings.data.clear.action}</div>
          <div className="text-xs text-muted-foreground">{isBusy ? copy.settings.data.clear.unavailable : copy.settings.data.clear.explain(personaName())}</div>
        </div>
        <Button variant="danger" disabled={isBusy} onClick={onOpen}>
          {copy.settings.data.clear.open}
        </Button>
      </div>
    </section>
  );
}
