import { Diff, FileText, Folder, GitBranch, List, Shield } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { api } from '@/api';
import { filesTick } from '@/agent';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import { setThreadSandbox, settings, settingsOpen, settingsTab } from '@/state';
import { Button } from '../ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Switch } from '../ui/switch';
import { Delta, totalDelta } from '../rightpane/ChangeList';
import { InstructionsDialog } from './InstructionsDialog';
import { ConnectorRows, useConnectors } from './ConnectorRows';
import { ConnectorDialog } from './ConnectorDialog';
import { FolderMenu } from './FolderMenu';
import { useGitState } from './GitBadge';
import { useThreadEnvironment } from './use-thread-environment';
import { copy } from '@mempengy/themes/active';
import { usePaneProject } from '@/pane-context';
import { settingsSections } from '@/contrib-host/registry';

const ROW = 'flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px]';

interface RowProps {
  icon: typeof Folder;
  onClick?: () => void;
  children: ReactNode;
}

function Row({ icon: Icon, onClick, children }: RowProps) {
  const content = (
    <>
      <Icon size={15} className="shrink-0 text-muted-foreground" />
      {children}
    </>
  );

  return onClick ? (
    <button type="button" onClick={onClick} className={`${ROW} transition-colors hover:bg-accent`}>
      {content}
    </button>
  ) : (
    <div className={ROW}>{content}</div>
  );
}

/** The added and removed lines in the folder. Read each time the menu opens. */
function useLineCounts(threadId: string) {
  const [delta, setDelta] = useState<{ added: number; removed: number } | null>(null);
  const tick = filesTick.value;
  useEffect(() => {
    let isStale = false;
    api.git.changes(threadId).then(
      (changes) => !isStale && setDelta(totalDelta(changes)),
      () => !isStale && setDelta(null)
    );

    return () => void (isStale = true);
  }, [threadId, tick]);

  return delta;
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
        <span className="min-w-0 flex-1">{words.sandbox}</span>
        <Switch on={isSandboxed} label={words.sandbox} disabled={isLocked} onChange={(isOn) => void setThreadSandbox(threadId, isOn)} />
      </Row>
      {(isRunning || environment?.isSandboxLocked) && <p className="px-2 pb-1 pl-[34px] text-xs text-muted-foreground">{words.sandboxLocked}</p>}
      {settings.value?.sandboxAvailable === false && <p className="px-2 pb-1 pl-[34px] text-xs text-warning">{words.sandboxUnavailable}</p>}
    </>
  );
}

interface MenuBodyProps {
  threadId: string;
  isRunning: boolean;
  environment: ReturnType<typeof useThreadEnvironment>;
  connectors: ReturnType<typeof useConnectors>;
  onClose: () => void;
  onInstructions: () => void;
  onConnector: (name: string) => void;
}

/** The rows of the menu. Mounted only while it is open, so what it reads itself is read afresh. */
function MenuBody({ threadId, isRunning, environment, connectors, onClose, onInstructions, onConnector }: MenuBodyProps) {
  const git = useGitState(threadId);
  const delta = useLineCounts(threadId);
  const words = copy.chat.environment;
  const folder = environment?.folder ?? null;
  const openSettings = (tab: `contrib:${string}`) => {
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
      <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-muted-foreground">{words.title}</div>
      <SandboxRow threadId={threadId} isRunning={isRunning} environment={environment} />
      {folder ? <FolderMenu threadId={threadId} folder={folder} isRunning={isRunning} rowClass={ROW} /> : <Row icon={Folder}>{words.noFolder}</Row>}
      {git && (
        <Row icon={GitBranch}>
          <span className="truncate">{git.detached ? copy.chat.git.detached : (git.branch ?? copy.chat.git.noBranch)}</span>
        </Row>
      )}
      <Row icon={FileText} onClick={onInstructions}>
        {words.instructions}
      </Row>
      {settingsSections()
        .filter((section) => section.group === 'personalize')
        .map((section) => (
          <Row key={section.id} icon={section.icon} onClick={() => openSettings(section.id)}>
            {section.label}
          </Row>
        ))}
      <div className="my-1 border-t" />
      <ConnectorRows list={connectors} rowClass={ROW} onOpen={onConnector} />
      {git && (
        <>
          <div className="my-1 border-t" />
          <Row icon={Diff} onClick={openChanges}>
            <span className="flex-1">{words.changes}</span>
            {delta && (delta.added || delta.removed ? <Delta {...delta} /> : <span className="text-xs text-muted-foreground">{words.noChanges}</span>)}
          </Row>
        </>
      )}
    </>
  );
}

/** The folder's menu is portaled outside the popover: using it must not count as clicking away. */
function keepForSubmenu(e: Event) {
  const target = (e as CustomEvent<{ originalEvent?: Event }>).detail?.originalEvent?.target;
  if (target instanceof Element && target.closest('[data-radix-popper-content-wrapper]')) {
    e.preventDefault();
  }
}

/** A code chat's surroundings: its sandbox switch, folder, branch, instructions, personal settings pages, connectors and changes. */
export function EnvironmentMenu({ threadId, isRunning }: { threadId: string; isRunning: boolean }) {
  const project = usePaneProject();
  const [isOpen, setOpen] = useState(false);
  const [isEditing, setEditing] = useState(false);
  const [connector, setConnector] = useState<string | null>(null);
  // Read before the menu opens, so that its rows do not change under the pointer, and again when it does.
  const environment = useThreadEnvironment(threadId, `${isRunning} ${isOpen}`);
  const connectors = useConnectors(isOpen, threadId);
  const openConnector = (name: string) => {
    setOpen(false);
    setConnector(name);
  };

  const editInstructions = () => {
    setOpen(false);
    setEditing(true);
  };

  return (
    <>
      <Popover open={isOpen} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" className="shrink-0" aria-label={copy.chat.environment.open}>
            <List size={15} />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80" onInteractOutside={keepForSubmenu}>
          {isOpen && (
            <MenuBody
              threadId={threadId}
              isRunning={isRunning}
              environment={environment}
              connectors={connectors}
              onClose={() => setOpen(false)}
              onInstructions={editInstructions}
              onConnector={openConnector}
            />
          )}
        </PopoverContent>
      </Popover>
      {connector && (
        <ConnectorDialog
          name={connector}
          onClose={() => setConnector(null)}
          onBack={() => {
            setConnector(null);
            setOpen(true);
          }}
        />
      )}
      {isEditing && <InstructionsDialog threadId={threadId} project={project} onClose={() => setEditing(false)} />}
    </>
  );
}
