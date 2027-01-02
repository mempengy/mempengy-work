import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/api';
import { baseName, personaName, settingsOpen, settingsTab, updateProject } from '@/state';
import { Alert } from '../ui/alert';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
import { Textarea } from '../ui/textarea';
import { errText } from '../settings/shared';
import type { InstructionScope, ProjectInfo, ProjectInstructions } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';

const LIMIT = 20_000;

interface InstructionsDialogProps {
  threadId: string;
  project: ProjectInfo | undefined;
  onClose: () => void;
}

/** The text of both scopes, as saved and as being edited. */
function useInstructionDrafts(threadId: string, project: ProjectInfo | undefined) {
  const [file, setFile] = useState<ProjectInstructions | null>(null);
  const [drafts, setDrafts] = useState<Record<InstructionScope, string>>({ shared: '', personal: project?.instructions ?? '' });
  const [isLoading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    api.instructions.project({ kind: 'thread', threadId }).then(
      (next) => {
        setFile(next);
        setDrafts((current) => ({ ...current, shared: next?.content ?? '' }));
        setLoading(false);
      },
      (e) => setError(errText(e))
    );
  }, [threadId]);
  const saved: Record<InstructionScope, string> = { shared: file?.content ?? '', personal: project?.instructions ?? '' };
  const setDraft = (scope: InstructionScope, text: string) => setDrafts((current) => ({ ...current, [scope]: text }));

  return { file, setFile, drafts, setDraft, saved, isLoading, error, setError };
}

/** Where the text of a scope lives, and the way to the instructions for every project. */
function Footer({ scope, file, onClose }: { scope: InstructionScope; file: ProjectInstructions | null; onClose: () => void }) {
  const words = copy.chat.instructionsDialog;
  const isShared = scope === 'shared';
  const openGlobal = () => {
    onClose();
    settingsTab.value = 'instructions';
    settingsOpen.value = true;
  };

  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      <span className={isShared ? 'font-mono' : undefined}>{isShared ? baseName(file?.path ?? null) : words.personalLocation}</span>
      {isShared && file && !file.exists && <span>{words.createdOnSave}</span>}
      <button type="button" className="ml-auto flex items-center gap-1 hover:text-foreground" onClick={openGlobal}>
        {words.allProjects}
        <ChevronRight size={13} />
      </button>
    </div>
  );
}

interface EditorProps {
  scope: InstructionScope;
  draft: string;
  /** The saved text is still being read. */
  isPending: boolean;
  busy: 'saving' | 'drafting' | null;
  onDraft: (draft: string) => void;
  onSuggest: () => void;
}

/** The text of one scope, with the offer to have it written while it is empty. */
function Editor({ scope, draft, isPending, busy, onDraft, onSuggest }: EditorProps) {
  const words = copy.chat.instructionsDialog;
  const isShared = scope === 'shared';

  return (
    <div className="relative">
      <Textarea
        className="h-72 pb-12"
        aria-label={isShared ? words.shared : words.personal}
        placeholder={isShared ? words.sharedExample : words.personalExample(personaName())}
        value={draft}
        disabled={isPending || busy === 'drafting'}
        onChange={(e) => onDraft((e.target as HTMLTextAreaElement).value)}
      />
      {!draft && !isPending && (
        <Button size="sm" variant="outline" className="absolute bottom-3 right-3" disabled={busy !== null} onClick={onSuggest}>
          {busy === 'drafting' ? words.drafting : words.draft}
        </Button>
      )}
    </div>
  );
}

/** A project's instructions: the file everyone on it gets, and the user's own that stay in the app. */
export function InstructionsDialog({ threadId, project, onClose }: InstructionsDialogProps) {
  const { file, setFile, drafts, setDraft, saved, isLoading, error, setError } = useInstructionDrafts(threadId, project);
  const [scope, setScope] = useState<InstructionScope>(project ? 'personal' : 'shared');
  const [savedPersonal, setSavedPersonal] = useState(project?.instructions ?? '');
  const [busy, setBusy] = useState<'saving' | 'drafting' | null>(null);
  const words = copy.chat.instructionsDialog;
  const draft = drafts[scope];
  const isShared = scope === 'shared';
  const isPending = isShared && isLoading;
  const isDirty = draft !== (isShared ? saved.shared : savedPersonal);
  const run = async (kind: 'saving' | 'drafting', work: () => Promise<void>) => {
    setBusy(kind);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run('saving', async () => {
      if (isShared) {
        const next = await api.instructions.saveProject(draft, { kind: 'thread', threadId });
        setFile(next);
        setDraft('shared', next?.content ?? draft);
      } else if (project && (await updateProject(project.id, { instructions: draft }))) {
        setSavedPersonal(draft);
      }
    });
  const suggest = () => {
    const target = scope;

    return run('drafting', async () => setDraft(target, await api.instructions.draft(threadId, target)));
  };

  return (
    <Modal open onOpenChange={(isOpen) => !isOpen && onClose()} title={words.title(project?.name ?? copy.common.thisFolder)}>
      <div className="grid gap-3">
        {error && <Alert>{error}</Alert>}
        <Tabs value={scope} onValueChange={(next) => setScope(next as InstructionScope)}>
          <TabsList>
            <TabsTrigger value="shared">{words.shared}</TabsTrigger>
            {project && <TabsTrigger value="personal">{words.personal}</TabsTrigger>}
          </TabsList>
        </Tabs>
        <p className="text-[13px] text-muted-foreground">{isShared ? words.sharedDetail : words.personalDetail}</p>
        <Editor scope={scope} draft={draft} isPending={isPending} busy={busy} onDraft={(next) => setDraft(scope, next)} onSuggest={() => void suggest()} />
        <Footer scope={scope} file={file} onClose={onClose} />
        <div className="flex justify-end">
          <Button disabled={busy !== null || isPending || !isDirty || draft.length > LIMIT} onClick={() => void save()}>
            {busy === 'saving' ? copy.common.saving : copy.common.save}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
