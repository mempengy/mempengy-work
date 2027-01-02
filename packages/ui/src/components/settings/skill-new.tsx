import { useState } from 'react';
import type { SkillInfo } from '@mempengy/shared/ipc';
import { baseName } from '@/state';
import { useSettingsScope } from '../../state/settings-scope';
import { cn } from '@/lib/utils';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { Field, errText } from './shared';
import { copy } from '@mempengy/themes/active';

type Where = 'user' | 'project';

/** What is being written for a new skill. */
function useSkillDraft(onClose: () => void, onCreated: (skills: SkillInfo[]) => void) {
  const { api } = useSettingsScope();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [text, setText] = useState('');
  const [where, setWhere] = useState<Where>('user');

  const close = () => {
    setErr('');
    onClose();
  };

  const create = async () => {
    setBusy(true);
    setErr('');
    try {
      const result = await api.skills.create(name.trim(), desc, text, where);
      if (result) {
        onCreated(result);
        setName('');
        setDesc('');
        setText('');
        onClose();
      }
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return { busy, err, name, setName, desc, setDesc, text, setText, where, setWhere, create, close };
}

/** Everywhere, or only in the open folder. */
function ScopePicker({ where, onWhere }: { where: Where; onWhere: (where: Where) => void }) {
  const { settings } = useSettingsScope();
  const { workspace } = settings.value!;
  const choices = [
    ['user', copy.settings.skills.create.everywhere],
    ['project', copy.settings.skills.create.onlyIn(baseName(workspace) ?? copy.common.thisFolder)]
  ] as const;

  return (
    <div role="radiogroup" aria-label={copy.settings.skills.create.where} className="flex flex-wrap gap-1.5">
      {choices.map(([id, label]) => (
        <button
          key={id}
          role="radio"
          aria-checked={where === id}
          disabled={id === 'project' && !workspace}
          className={cn(
            'h-7 rounded-md border px-2.5 text-xs transition-colors disabled:opacity-40',
            where === id ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent'
          )}
          onClick={() => onWhere(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function NewSkillDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (skills: SkillInfo[]) => void }) {
  const { settings, personaName } = useSettingsScope();
  const draft = useSkillDraft(onClose, onCreated);

  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => !isOpen && draft.close()}
      title={copy.settings.skills.newSkillTitle}
      description={copy.settings.skills.create.intro}
    >
      <div className="grid gap-3">
        {draft.err && <Alert>{draft.err}</Alert>}
        <div className="grid gap-3">
          <Field text={copy.common.name}>
            <Input
              placeholder="weekly-report"
              spellCheck={false}
              value={draft.name}
              onChange={(e) => draft.setName((e.target as HTMLInputElement).value.toLowerCase().replace(/\s+/g, '-'))}
            />
          </Field>
          <Field text={copy.settings.skills.create.when(personaName())}>
            <Input
              placeholder={copy.settings.skills.create.whenExample}
              value={draft.desc}
              onChange={(e) => draft.setDesc((e.target as HTMLInputElement).value)}
            />
          </Field>
        </div>
        <Field text={copy.settings.skills.create.what} hint={copy.settings.skills.create.whatHint}>
          <Textarea
            className="h-32"
            placeholder={copy.settings.skills.create.whatExample}
            value={draft.text}
            onChange={(e) => draft.setText((e.target as HTMLTextAreaElement).value)}
          />
        </Field>
        <div className="grid gap-1.5">
          <div className="text-xs font-medium">{copy.settings.skills.create.where}</div>
          <div className="flex flex-wrap items-center gap-3">
            <ScopePicker where={draft.where} onWhere={draft.setWhere} />
            <div className="ml-auto flex gap-2">
              <Button variant="ghost" onClick={draft.close}>
                {copy.common.cancel}
              </Button>
              <Button disabled={draft.busy || !draft.name.trim() || !draft.desc.trim()} onClick={() => void draft.create()}>
                {copy.settings.skills.create.action}
              </Button>
            </div>
          </div>
          {!settings.value!.workspace && <p className="text-[11px] text-muted-foreground">{copy.settings.skills.create.openProject}</p>}
        </div>
      </div>
    </Modal>
  );
}
