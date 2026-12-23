import { Brain, Cable, Diff, FileText, Folder, GitBranch, List, Shield } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import { filesTick } from '@/agent';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import { activeProject, baseName, setThreadSandbox, settings, settingsOpen, settingsTab } from '@/state';
import { Button } from '../ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Switch } from '../ui/switch';
import { Delta, totalDelta } from '../rightpane/ChangeList';
import { InstructionsDialog } from './InstructionsDialog';
import { useGitState } from './GitBadge';
import { useThreadEnvironment } from './use-thread-environment';
import { copy } from '../../../../themes/active';

const ROW = 'flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px]';

interface RowProps {
  icon: typeof Folder;
  onClick?: () => void;
  title?: string;
  children: ComponentChildren;
}

function Row({ icon: Icon, onClick, title, children }: RowProps) {
  const content = (
    <>
      <Icon size={15} class="shrink-0 text-muted-foreground" />
      {children}
    </>
  );

  return onClick ? (
    <button type="button" title={title} onClick={onClick} class={`${ROW} transition-colors hover:bg-accent`}>
      {content}
    </button>
  ) : (
    <div class={ROW}>{content}</div>
  );
}

/** How many connectors wait for a sign-in, and the added and removed lines in the folder. Read each time the menu opens. */
function useCounts(threadId: string) {
  const [reconnects, setReconnects] = useState(0);
  const [delta, setDelta] = useState<{ added: number; removed: number } | null>(null);
  const tick = filesTick.value;
  useEffect(() => {
    let isStale = false;
    api.mcp.list().then(
      (servers) => !isStale && setReconnects(servers.filter((server) => server.needsSignIn || (server.auth === 'oauth' && !server.ok)).length),
      () => {}
    );
    api.git.changes(threadId).then(
      (changes) => !isStale && setDelta(totalDelta(changes)),
      () => !isStale && setDelta(null)
    );

    return () => void (isStale = true);
  }, [threadId, tick]);

  return { reconnects, delta };
}

interface SandboxRowProps {
  threadId: string;
  isRunning: boolean;
  environment: ReturnType<typeof useThreadEnvironment>;
}

function SandboxRow({ threadId, isRunning, environment }: SandboxRowProps) {
  const words = copy.chat.environment;
  const isSandboxed = environment?.sandbox ?? settings.value?.sandbox.enabled ?? true;
  const isLocked = isRunning || !environment || environment.isSandboxLocked;

  return (
    <>
      <Row icon={Shield}>
        <span class="min-w-0 flex-1">{words.sandbox}</span>
        <Switch on={isSandboxed} label={words.sandbox} disabled={isLocked} onChange={(isOn) => void setThreadSandbox(threadId, isOn)} />
      </Row>
      {(isRunning || environment?.isSandboxLocked) && <p class="px-2 pb-1 pl-[34px] text-xs text-muted-foreground">{words.sandboxLocked}</p>}
      {settings.value?.sandboxAvailable === false && <p class="px-2 pb-1 pl-[34px] text-xs text-warning">{words.sandboxUnavailable}</p>}
    </>
  );
}

interface MenuBodyProps {
  threadId: string;
  isRunning: boolean;
  onClose: () => void;
  onInstructions: () => void;
}

/** The rows of the menu. Mounted only while it is open, so everything is read afresh. */
function MenuBody({ threadId, isRunning, onClose, onInstructions }: MenuBodyProps) {
  const environment = useThreadEnvironment(threadId, isRunning);
  const git = useGitState(threadId);
  const { reconnects, delta } = useCounts(threadId);
  const words = copy.chat.environment;
  const folder = environment?.folder ?? null;
  const openSettings = (tab: 'memory' | 'connectors') => {
    onClose();
    settingsTab.value = tab;
    settingsOpen.value = true;
  };

  const openChanges = () => {
    onClose();
    openTab(threadId, { kind: 'changes' });
    setPane(threadId, true);
  };

  return (
    <>
      <div class="px-2 pb-1 pt-1.5 text-xs font-medium text-muted-foreground">{words.title}</div>
      <SandboxRow threadId={threadId} isRunning={isRunning} environment={environment} />
      <Row icon={Folder} title={words.reveal} onClick={folder ? () => void api.files.reveal(folder, threadId) : undefined}>
        <span class="max-w-[50%] shrink-0 truncate">{baseName(folder) ?? words.noFolder}</span>
        {folder && <span class="min-w-0 flex-1 truncate text-muted-foreground">{folder}</span>}
      </Row>
      {git && (
        <Row icon={GitBranch}>
          <span class="truncate">{git.detached ? copy.chat.git.detached : (git.branch ?? copy.chat.git.noBranch)}</span>
        </Row>
      )}
      <Row icon={FileText} onClick={onInstructions}>
        {words.instructions}
      </Row>
      <Row icon={Brain} onClick={() => openSettings('memory')}>
        {words.memory}
      </Row>
      <div class="my-1 border-t" />
      <Row icon={Cable} onClick={() => openSettings('connectors')}>
        <span class="flex-1">{words.connectors}</span>
        {reconnects > 0 && <span class="text-xs text-muted-foreground">{words.reconnect(reconnects)}</span>}
      </Row>
      {delta && (
        <>
          <div class="my-1 border-t" />
          <Row icon={Diff} onClick={openChanges}>
            <span class="flex-1">{words.changes}</span>
            {delta.added || delta.removed ? <Delta {...delta} /> : <span class="text-xs text-muted-foreground">{words.noChanges}</span>}
          </Row>
        </>
      )}
    </>
  );
}

/** A code chat's surroundings: its sandbox switch, folder, branch, instructions, memory, connectors and changes. */
export function EnvironmentMenu({ threadId, isRunning }: { threadId: string; isRunning: boolean }) {
  const [isOpen, setOpen] = useState(false);
  const [isEditing, setEditing] = useState(false);
  const editInstructions = () => {
    setOpen(false);
    setEditing(true);
  };

  return (
    <>
      <Popover open={isOpen} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" class="shrink-0" aria-label={copy.chat.environment.open}>
            <List size={15} />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" class="w-80">
          {isOpen && <MenuBody threadId={threadId} isRunning={isRunning} onClose={() => setOpen(false)} onInstructions={editInstructions} />}
        </PopoverContent>
      </Popover>
      {isEditing && <InstructionsDialog threadId={threadId} project={activeProject()} onClose={() => setEditing(false)} />}
    </>
  );
}
