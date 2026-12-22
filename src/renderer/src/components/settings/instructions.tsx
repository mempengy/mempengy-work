import { Check } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { type ProjectInstructions } from '../../../../shared/ipc';
import { baseName, settings } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert } from '../ui/alert';
import { api } from '@/api';
import { Textarea } from '../ui/textarea';
import { errText } from './shared';
import { copy } from '../../../../themes/active';

export function Instructions() {
  const current = settings.value!;
  const [saved, setSaved] = useState(current.instructions);
  const [draft, setDraft] = useState(current.instructions);
  const [proj, setProj] = useState<ProjectInstructions | null | undefined>(undefined);
  const [pdraft, setPdraft] = useState('');
  const [busy, setBusy] = useState<'g' | 'p' | null>(null);
  const [err, setErr] = useState('');
  const [flash, setFlash] = useState<'g' | 'p' | null>(null);
  useEffect(() => {
    void api.instructions.project().then((project) => {
      setProj(project);

      return setPdraft(project?.content ?? '');
    });
  }, [current.workspace]);
  const done = (scope: 'g' | 'p') => {
    setFlash(scope);

    return setTimeout(() => setFlash(null), 1600);
  };

  const saveGlobal = async () => {
    setBusy('g');
    setErr('');
    try {
      settings.value = await api.instructions.setGlobal(draft);
      setSaved(draft);
      done('g');
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const saveProject = async () => {
    setBusy('p');
    setErr('');
    try {
      const result = await api.instructions.saveProject(pdraft);
      setProj(result);
      setPdraft(result?.content ?? pdraft);
      done('p');
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const submitKey = (fn: () => void) => (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && (e.preventDefault(), fn());
  const gDirty = draft !== saved;
  const pDirty = pdraft !== (proj?.content ?? '');
  const bar = (dirty: boolean, which: 'g' | 'p', onSave: () => void, onDiscard: () => void) => (
    <div class="mt-2 flex h-7 items-center gap-2">
      {flash === which ? (
        <span class="flex items-center gap-1 text-xs text-success">
          <Check size={13} class="pop" />
          {copy.common.saved}
        </span>
      ) : (
        <>
          <Button size="sm" disabled={!dirty || busy !== null} onClick={onSave}>
            {busy === which ? copy.common.saving : copy.common.save}
          </Button>
          {dirty && (
            <Button size="sm" variant="ghost" onClick={onDiscard}>
              {copy.common.discard}
            </Button>
          )}
          {dirty && <span class="text-xs text-muted-foreground">{copy.common.saveKeys}</span>}
        </>
      )}
    </div>
  );

  return (
    <div class="grid gap-7">
      {err && <Alert>{err}</Alert>}
      <section>
        <div class="flex items-baseline justify-between">
          <h4 class="text-[13px] font-medium">{copy.settings.instructions.global}</h4>
          <span class={cn('text-xs tabular-nums', draft.length > 20_000 ? 'text-danger' : 'text-muted-foreground')}>
            {draft.length.toLocaleString()} / 20,000
          </span>
        </div>
        <p class="mb-2 mt-0.5 text-xs text-muted-foreground">{copy.settings.instructions.globalDetail}</p>
        <Textarea
          class="h-40"
          aria-label={copy.settings.instructions.globalLabel}
          placeholder={copy.settings.instructions.globalExample}
          value={draft}
          onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
          onKeyDown={submitKey(saveGlobal)}
        />
        {bar(gDirty && draft.length <= 20_000, 'g', saveGlobal, () => setDraft(saved))}
      </section>
      <section>
        <div class="flex items-baseline justify-between">
          <h4 class="text-[13px] font-medium">{copy.settings.instructions.forFolder(baseName(current.workspace) ?? copy.common.thisFolder)}</h4>
          {proj && <span class="text-xs text-muted-foreground">{proj.exists ? 'AGENTS.md' : copy.settings.instructions.noFile}</span>}
        </div>
        {proj === null && (
          <div class="mt-2 rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">{copy.settings.instructions.linkFolder}</div>
        )}
        {proj && (
          <>
            <p class="mb-2 mt-0.5 text-xs text-muted-foreground">
              {copy.settings.instructions.rulesBefore}
              <code class="rounded-sm bg-muted px-1">AGENTS.md</code>
              {copy.settings.instructions.rulesAfter}
            </p>
            <Textarea
              class="h-36"
              aria-label={copy.settings.instructions.folderLabel}
              placeholder={copy.settings.instructions.folderExample}
              value={pdraft}
              onInput={(e) => setPdraft((e.target as HTMLTextAreaElement).value)}
              onKeyDown={submitKey(saveProject)}
            />
            {bar(pDirty && pdraft.length <= 20_000, 'p', saveProject, () => setPdraft(proj.content))}
          </>
        )}
      </section>
      <p class="text-xs text-muted-foreground">{copy.settings.instructions.priority}</p>
    </div>
  );
}
