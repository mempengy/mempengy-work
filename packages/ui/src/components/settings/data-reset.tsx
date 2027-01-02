import { useEffect, useState } from 'react';
import { api } from '@/api';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Alert } from '../ui/alert';
import { errText } from './shared';
import { ConfirmWord, ROW } from './data-clear';
import { personaName } from '../../state';
import { copy } from '@mempengy/themes/active';

/** Putting the app back to a first launch, behind a typed confirmation. */

export const RESET_WORD = 'reset';

function ResetDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (isOpen: boolean) => void }) {
  const [word, setWord] = useState('');
  const [error, setError] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setWord('');
      setError('');
      setIsBusy(false);
    }
  }, [open]);
  const submit = async () => {
    if (isBusy) {
      return;
    }

    if (word.trim().toLowerCase() !== RESET_WORD) {
      return setError(copy.settings.data.clear.typeConfirm(RESET_WORD));
    }

    setIsBusy(true);
    try {
      await api.data.reset();
    } catch (e) {
      setIsBusy(false);
      setError(errText(e));
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} title={copy.settings.data.reset.title} description={copy.settings.data.reset.warning(personaName())}>
      <ul className="list-disc pl-4 text-xs leading-relaxed">
        <li>{copy.settings.data.reset.chats}</li>
        <li>{copy.settings.data.reset.settings}</li>
        <li>{copy.settings.data.reset.extras}</li>
        <li>{copy.settings.data.reset.files(personaName())}</li>
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">{copy.settings.data.reset.folders}</p>
      <ConfirmWord
        confirmWord={RESET_WORD}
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
          {isBusy ? copy.settings.data.reset.resetting : copy.settings.data.reset.action}
        </Button>
      </div>
    </Modal>
  );
}

export function ResetRow({ isBusy }: { isBusy: boolean }) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className={`${ROW} border-danger/30`}>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{copy.settings.data.reset.action}</div>
        <div className="text-xs text-muted-foreground">{isBusy ? copy.settings.data.clear.unavailable : copy.settings.data.reset.explain}</div>
      </div>
      <Button variant="danger" disabled={isBusy} onClick={() => setIsOpen(true)}>
        {copy.settings.data.reset.open}
      </Button>
      <ResetDialog open={isOpen} onOpenChange={setIsOpen} />
    </div>
  );
}
