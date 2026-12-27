import { Check } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { type ProjectInstructions } from '../../../../shared/ipc';
import { baseName, settings } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert } from '../ui/alert';
import { saveSettings } from '../../state/settings';
import { api } from '@/api';
import { Textarea } from '../ui/textarea';
import { errText } from './shared';
import { copy } from '../../../../themes/active';

const submitKey = (save: () => void) => (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && (e.preventDefault(), save());

interface SaveBarProps {
  isDirty: boolean;
  isSaved: boolean;
  isSaving: boolean;
  isBusy: boolean;
  onSave: () => void;
  onDiscard: () => void;
}

function SaveBar({ isDirty, isSaved, isSaving, isBusy, onSave, onDiscard }: SaveBarProps) {
  return (
    <div class="mt-2 flex h-7 items-center gap-2">
      {isSaved ? (
        <span class="flex items-center gap-1 text-xs text-success">
          <Check size={13} class="pop" />
          {copy.common.saved}
        </span>
      ) : (
        <>
          <Button size="sm" disabled={!isDirty || isBusy} onClick={onSave}>
            {isSaving ? copy.common.saving : copy.common.save}
          </Button>
          {isDirty && (
            <Button size="sm" variant="ghost" onClick={onDiscard}>
              {copy.common.discard}
            </Button>
          )}
          {isDirty && <span class="text-xs text-muted-foreground">{copy.common.saveKeys}</span>}
        </>
      )}
    </div>
  );
}

interface SectionProps {
  draft: string;
  onDraft: (draft: string) => void;
  onSave: () => void;
  children: preact.ComponentChildren;
}

function GlobalSection({ draft, onDraft, onSave, children }: SectionProps) {
  return (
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
        onInput={(e) => onDraft((e.target as HTMLTextAreaElement).value)}
        onKeyDown={submitKey(onSave)}
      />
      {children}
    </section>
  );
}

type ProjectSectionProps = SectionProps & { folder: string | null | undefined; proj: ProjectInstructions | null | undefined };

function ProjectSection({ folder, proj, draft, onDraft, onSave, children }: ProjectSectionProps) {
  return (
    <section>
      <div class="flex items-baseline justify-between">
        <h4 class="text-[13px] font-medium">{copy.settings.instructions.forFolder(baseName(folder ?? null) ?? copy.common.thisFolder)}</h4>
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
            value={draft}
            onInput={(e) => onDraft((e.target as HTMLTextAreaElement).value)}
            onKeyDown={submitKey(onSave)}
          />
          {children}
        </>
      )}
    </section>
  );
}

/** The saved text and the text being typed. A change from another window shows here too, unless there is unsaved typing to keep. */
function useSyncedDraft(stored: string) {
  const [saved, setSaved] = useState(stored);
  const [draft, setDraft] = useState(stored);
  useEffect(() => {
    if (draft === saved) {
      setSaved(stored);
      setDraft(stored);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- only a change from outside matters; typing here must not re-run it
  }, [stored]);

  return { saved, setSaved, draft, setDraft };
}

export function Instructions() {
  const current = settings.value!;
  const { saved, setSaved, draft, setDraft } = useSyncedDraft(current.instructions);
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
  const runSave = async (scope: 'g' | 'p', save: () => Promise<void>) => {
    setBusy(scope);
    setErr('');
    try {
      await save();
      setFlash(scope);
      setTimeout(() => setFlash(null), 1600);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const saveGlobal = () =>
    runSave('g', async () => {
      const result = await saveSettings(api.instructions.setGlobal(draft));
      if (!result) {
        return;
      }

      setSaved(draft);
    });
  const saveProject = () =>
    runSave('p', async () => {
      const result = await api.instructions.saveProject(pdraft);
      setProj(result);
      setPdraft(result?.content ?? pdraft);
    });

  const gDirty = draft !== saved;
  const pDirty = pdraft !== (proj?.content ?? '');

  return (
    <div class="grid gap-7">
      {err && <Alert>{err}</Alert>}
      <GlobalSection draft={draft} onDraft={setDraft} onSave={saveGlobal}>
        <SaveBar
          isDirty={gDirty && draft.length <= 20_000}
          isSaved={flash === 'g'}
          isSaving={busy === 'g'}
          isBusy={busy !== null}
          onSave={saveGlobal}
          onDiscard={() => setDraft(saved)}
        />
      </GlobalSection>
      <ProjectSection folder={current.workspace} proj={proj} draft={pdraft} onDraft={setPdraft} onSave={saveProject}>
        {proj && (
          <SaveBar
            isDirty={pDirty && pdraft.length <= 20_000}
            isSaved={flash === 'p'}
            isSaving={busy === 'p'}
            isBusy={busy !== null}
            onSave={saveProject}
            onDiscard={() => setPdraft(proj.content)}
          />
        )}
      </ProjectSection>
      <p class="text-xs text-muted-foreground">{copy.settings.instructions.priority}</p>
    </div>
  );
}
