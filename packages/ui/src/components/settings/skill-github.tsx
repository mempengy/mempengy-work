import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { GithubSkillPreview, SkillInfo } from '@mempengy/shared/ipc';
import { useSettingsScope } from '../../state/settings-scope';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Input } from '../ui/input';
import { Field, errText } from './shared';
import { copy } from '@mempengy/themes/active';

/** Importing a skill from GitHub: name the repository, review what was found, then add it. */
function useGithubImport(onClose: () => void, onInstalled: (skills: SkillInfo[]) => void) {
  const { api } = useSettingsScope();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [repo, setRepo] = useState('');
  const [ref, setRef] = useState('');
  const [path, setPath] = useState('');
  const [preview, setPreview] = useState<GithubSkillPreview | null>(null);

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setErr('');
    try {
      await work();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const review = () => attempt(async () => setPreview(await api.skills.previewGithub(repo.trim(), ref.trim() || undefined, path.trim() || undefined)));

  const install = () =>
    attempt(async () => {
      if (!preview) {
        return;
      }

      onInstalled(await api.skills.installGithub(preview.key, preview.fingerprint));
      setPreview(null);
      setRepo('');
      setRef('');
      setPath('');
      onClose();
    });

  const discard = () => {
    if (preview) {
      void api.skills.discardGithub(preview.key);
    }

    setPreview(null);
  };

  const close = () => {
    discard();
    setErr('');
    onClose();
  };

  return { busy, err, repo, setRepo, ref, setRef, path, setPath, preview, review, install, discard, close };
}

type GithubImport = ReturnType<typeof useGithubImport>;

function Review({ form, preview }: { form: GithubImport; preview: GithubSkillPreview }) {
  return (
    <>
      <div className="flex items-start gap-3 rounded-lg border border-primary/30 bg-card p-3.5">
        <div className="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          <Sparkles size={15} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium">{preview.name}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">{preview.description}</div>
          <div className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
            {copy.settings.skills.github.summary(preview.repo, preview.path, preview.ref, preview.files)}
          </div>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={form.busy} onClick={form.discard}>
          {copy.common.back}
        </Button>
        <Button disabled={form.busy} onClick={() => void form.install()}>
          {form.busy ? copy.common.adding : copy.settings.skills.github.add}
        </Button>
      </div>
    </>
  );
}

function Source({ form }: { form: GithubImport }) {
  return (
    <>
      <Field text={copy.settings.skills.github.repository}>
        <Input
          placeholder={copy.settings.skills.github.repositoryExample}
          spellCheck={false}
          value={form.repo}
          onChange={(e) => form.setRepo((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => e.key === 'Enter' && form.repo.trim() && void form.review()}
        />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field text={copy.settings.skills.github.ref} hint={copy.common.optional}>
          <Input placeholder="main" spellCheck={false} value={form.ref} onChange={(e) => form.setRef((e.target as HTMLInputElement).value)} />
        </Field>
        <Field text={copy.settings.skills.github.folder} hint={copy.common.optional}>
          <Input placeholder="skills/my-skill" spellCheck={false} value={form.path} onChange={(e) => form.setPath((e.target as HTMLInputElement).value)} />
        </Field>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={form.close}>
          {copy.common.cancel}
        </Button>
        <Button disabled={!form.repo.trim() || form.busy} onClick={() => void form.review()}>
          {form.busy ? copy.common.fetching : copy.settings.skills.github.reviewAction}
        </Button>
      </div>
    </>
  );
}

export function GithubSkillDialog({ open, onClose, onInstalled }: { open: boolean; onClose: () => void; onInstalled: (skills: SkillInfo[]) => void }) {
  const form = useGithubImport(onClose, onInstalled);
  const { preview } = form;

  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => !isOpen && form.close()}
      title={preview ? copy.settings.skills.review(preview.name) : copy.settings.skills.github.title}
      description={preview ? copy.settings.skills.github.reviewHint : copy.settings.skills.github.intro}
    >
      <div className="grid gap-3">
        {form.err && <Alert>{form.err}</Alert>}
        {preview ? <Review form={form} preview={preview} /> : <Source form={form} />}
      </div>
    </Modal>
  );
}
