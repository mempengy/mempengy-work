import { Globe, MoreHorizontal, Pencil, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { type Decision } from '../../../../shared/events';
import { allowKey } from '../../../../shared/command-allow';
import { decide, decideThread } from '@/agent';
import { activeProject, settings, personaName } from '@/state';
import { type Block, type Request } from '../../../../shared/transcript';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Checkbox } from '../ui/checkbox';
import { Textarea } from '../ui/textarea';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { AnimatedCheck, Collapse } from '../ui/motion';
import { toolMeta, wants } from './tool-words';
import { useCanAnimate } from './enter';
import { isShellTool } from '@/tool-kinds';
import { copy } from '../../../../themes/active';
import { HuddleSuggestion } from './HuddleSuggestion';
import { ComputerAccessCard } from './ComputerAccessCard';
import { REQUEST_ACCESS } from '../../../../shared/computer';
import { customDescription, RequestPreview } from './RequestPreview';

type ApprovalBlock = Extract<Block, { kind: 'approval' }>;

export function sandboxBadge(args: Record<string, unknown>) {
  const sb = settings.value?.sandbox ?? { enabled: true, network: true };
  if (!sb.enabled || args.unsandboxed === true) {
    return { label: copy.chat.approval.unsandboxed, cls: 'bg-danger/15 text-danger' };
  }

  if (sb.network || args.network === true) {
    return { label: copy.chat.approval.online, cls: 'bg-muted text-muted-foreground' };
  }

  return { label: copy.chat.approval.offline, cls: 'bg-muted text-muted-foreground' };
}

/** What the edit box starts with: the command itself, or all the arguments as JSON. */
function editableText(args: Record<string, unknown>): string {
  return typeof args.command === 'string' ? args.command : JSON.stringify(args, null, 2);
}

function sandboxSettings() {
  return settings.value?.sandbox ?? { enabled: true, network: true };
}

/** The edit box of a one-request card, with its network and sandbox choices. */
function useRequestEdit(single: Request | null) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(single ? editableText(single.call.args) : '');
  const [netOpt, setNetOpt] = useState(Boolean(single?.call.args.network));
  const [unsandboxedOpt, setUnsandboxedOpt] = useState(Boolean(single?.call.args.unsandboxed));

  return { editing, setEditing, draft, setDraft, netOpt, setNetOpt, unsandboxedOpt, setUnsandboxedOpt };
}

type RequestEdit = ReturnType<typeof useRequestEdit>;

/** The command itself asks for the network: offer to stop asking for it, right beside Allow. */
function asksForNetwork(approval: ApprovalBlock) {
  return approval.requests.some((request) => isShellTool(request.call.name) && !!request.call.args.network && !request.call.args.unsandboxed);
}

/** What can be done with the request besides plain Allow and Deny. */
function approvalOptions(approval: ApprovalBlock, single: Request | null) {
  const sandbox = sandboxSettings();
  const isSingleShell = !!single && isShellTool(single.call.name);
  const canEdit = !!single && single.allowed.includes('edit');
  const canChangeSandbox = isSingleShell && canEdit && sandbox.enabled;
  const canNet = canChangeSandbox && !sandbox.network && !single!.call.args.network && !single!.call.args.unsandboxed;
  const wantsNet = sandbox.enabled && !sandbox.network && asksForNetwork(approval);
  const canUnsandbox = canChangeSandbox && !single!.call.args.unsandboxed;
  // "Always allow" is remembered for the chat's project, so it needs one, and a call that can be allowed for good (not a network or unsandboxed run).
  const always = single && canEdit ? allowKey(single.call.name, single.call.args) : null;
  const project = activeProject();
  const canAlways = !!always && !!project;

  return { isSingleShell, canEdit, canNet, wantsNet, canUnsandbox, always, project, canAlways };
}

type ApprovalOptions = ReturnType<typeof approvalOptions>;

function statusLabel(status: ApprovalBlock['status']) {
  return {
    pending: copy.chat.approval.needsOk,
    approved: copy.chat.approval.allowed,
    rejected: copy.chat.approval.notAllowed,
    edited: copy.chat.approval.edited
  }[status];
}

/** Once decided, it is a record, not a prompt: one quiet line like a tool call, no box. */
function DecidedRow({ b, canAnimate }: { b: ApprovalBlock; canAnimate: boolean }) {
  const enter = canAnimate ? 'enter' : '';
  const label = statusLabel(b.status);

  return (
    <div class={cn(enter, 'activity-row flex items-center gap-2 px-1 py-1 text-muted-foreground')}>
      <span class="activity-icon shrink-0">
        {b.status === 'rejected' ? <ShieldAlert size={14} class="text-danger/80" /> : <AnimatedCheck animate={canAnimate} size={14} class="text-success/70" />}
      </span>
      <span class="shrink-0">{label}</span>
      <span class="min-w-0 flex-1 truncate opacity-80">{b.requests.map((request) => toolMeta(request.call.name, request.call.args).label).join(', ')}</span>
    </div>
  );
}

function ShellOptions({ editor }: { editor: RequestEdit }) {
  const { netOpt, setNetOpt, unsandboxedOpt, setUnsandboxedOpt } = editor;

  return (
    <div class="flex flex-wrap gap-4 text-xs text-muted-foreground">
      <label class="flex cursor-pointer items-center gap-1.5">
        <Checkbox checked={netOpt} onChange={(e) => setNetOpt((e.target as HTMLInputElement).checked)} />
        {copy.chat.approval.allowNetwork}
      </label>
      <label class="flex cursor-pointer items-center gap-1.5">
        <Checkbox checked={unsandboxedOpt} onChange={(e) => setUnsandboxedOpt((e.target as HTMLInputElement).checked)} />
        {copy.chat.approval.runUnsandboxed}
      </label>
    </div>
  );
}

interface RequestItemProps {
  request: Request;
  isSingle: boolean;
  isSingleShell: boolean;
  editor: RequestEdit;
}

function RequestItem({ request, isSingle, isSingleShell, editor }: RequestItemProps) {
  const rb = !isSingle && isShellTool(request.call.name) ? sandboxBadge(request.call.args) : null;
  const desc = customDescription(request.description);

  return (
    <div>
      <p class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
        <span>
          {copy.chat.approval.wantsTo(personaName())}
          <span class="font-medium text-foreground">{wants(request.call.name, request.call.args)}</span>.
        </span>
        {rb && (
          <Badge shape="pill" class={rb.cls}>
            {rb.label}
          </Badge>
        )}
      </p>
      {desc && <p class="mt-0.5 text-xs text-muted-foreground">{desc}</p>}
      {editor.editing && isSingle ? (
        <div class="mt-1.5 space-y-2">
          <Textarea
            class="min-h-24 max-h-80 resize-y p-2.5 font-mono text-xs"
            value={editor.draft}
            onInput={(e) => editor.setDraft((e.target as HTMLTextAreaElement).value)}
            spellcheck={false}
          />
          {isSingleShell && <ShellOptions editor={editor} />}
        </div>
      ) : (
        <RequestPreview name={request.call.name} args={request.call.args} />
      )}
    </div>
  );
}

interface ActionProps {
  b: ApprovalBlock;
  options: ApprovalOptions;
  send: (decisions: Decision[]) => void;
  onEdit: () => void;
  approveWith: (extra: Record<string, unknown>, scope?: 'chat') => void;
}

function MoreActions({ options, send, onEdit, approveWith }: Omit<ActionProps, 'b'>) {
  const { canAlways, always, project, canEdit, canNet, canUnsandbox } = options;

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button size="icon" variant="ghost" aria-label={copy.chat.approval.more}>
          <MoreHorizontal size={14} />
        </Button>
      </MenuTrigger>
      <MenuContent class="w-64">
        {canAlways && (
          <MenuItem onSelect={() => send([{ type: 'approve', alwaysAllow: always! }])}>
            <ShieldCheck size={13} class="text-muted-foreground" />
            <span class="min-w-0 truncate">
              {copy.chat.approval.always}
              <code class="font-mono text-[12px]">{always}</code>
              {copy.chat.approval.inProject(project!.name)}
            </span>
          </MenuItem>
        )}
        {canEdit && (
          <MenuItem onSelect={onEdit}>
            <Pencil size={13} class="text-muted-foreground" />
            {copy.chat.approval.editFirst}
          </MenuItem>
        )}
        {canNet && (
          <MenuItem onSelect={() => approveWith({ network: true })}>
            <Globe size={13} class="text-muted-foreground" />
            {copy.chat.approval.onceNetwork}
          </MenuItem>
        )}
        {canNet && (
          <MenuItem onSelect={() => approveWith({ network: true }, 'chat')}>
            <Globe size={13} class="text-muted-foreground" />
            {copy.chat.approval.allowNetworkChatItem}
          </MenuItem>
        )}
        {canUnsandbox && (
          <MenuItem class="text-danger data-[highlighted]:text-danger" onSelect={() => approveWith({ unsandboxed: true })}>
            <ShieldOff size={13} />
            {copy.chat.approval.allowUnsandboxed}
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}

function DecisionButtons(props: ActionProps) {
  const { b, options, send } = props;
  const { wantsNet, canEdit, canNet, canUnsandbox, canAlways } = options;

  return (
    <>
      <Button size="sm" onClick={() => send(b.requests.map(() => ({ type: 'approve' as const })))}>
        {copy.chat.approval.allow}
      </Button>
      {wantsNet && (
        <Button size="sm" variant="outline" onClick={() => send(b.requests.map(() => ({ type: 'approve' as const, scope: 'chat' as const })))}>
          {copy.chat.approval.allowNetworkChat}
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        class="hover:border-danger/40 hover:bg-danger/5 hover:text-danger"
        onClick={() => send(b.requests.map(() => ({ type: 'reject' as const, message: 'The user did not allow this.' })))}
      >
        {copy.chat.approval.deny}
      </Button>
      {(canEdit || canNet || canUnsandbox || canAlways) && <MoreActions {...props} />}
    </>
  );
}

function ApprovalCardDefault({ b, threadId }: { b: ApprovalBlock; threadId?: string }) {
  const single = b.requests.length === 1 ? b.requests[0] : null;
  const editor = useRequestEdit(single);
  const options = approvalOptions(b, single);
  const { isSingleShell } = options;
  const { editing, setEditing, draft, netOpt, unsandboxedOpt } = editor;
  const send = (decisions: Decision[]) => void (threadId ? decideThread(threadId, decisions) : decide(decisions));
  const canAnimate = useCanAnimate(b.id);
  const enter = canAnimate ? 'enter' : '';
  const singleBadge = isSingleShell ? sandboxBadge(single!.call.args) : null;
  const usesComputer = b.requests.some((request) => request.call.name.startsWith('computer_'));
  if (b.status !== 'pending') {
    return <DecidedRow b={b} canAnimate={canAnimate} />;
  }

  const submitEdit = () => {
    const isCmd = single && typeof single.call.args.command === 'string';
    let args: Record<string, unknown>;
    try {
      args = isCmd ? { ...single!.call.args, command: draft, ...(isSingleShell ? { network: netOpt, unsandboxed: unsandboxedOpt } : {}) } : JSON.parse(draft);
    } catch {
      return; // invalid JSON: keep editing
    }

    send([{ type: 'edit', args }]);
  };

  const approveWith = (extra: Record<string, unknown>, scope?: 'chat') => {
    if (!single) {
      return;
    }

    send([{ type: 'edit', args: { ...single.call.args, ...extra }, ...(scope ? { scope } : {}) }]);
  };

  return (
    <div class={cn(enter, 'relative overflow-hidden rounded-lg border border-warning/35 bg-card p-3.5 pl-4 shadow-card')}>
      <div class="pointer-events-none absolute inset-y-0 left-0 w-[3px] bg-warning" />
      <div class="flex items-center gap-2 font-medium">
        <span>{statusLabel(b.status)}</span>
        {singleBadge && (
          <Badge shape="pill" class={cn('ml-auto', singleBadge.cls)}>
            {singleBadge.label}
          </Badge>
        )}
        {usesComputer && (
          <Badge shape="pill" class="ml-auto bg-danger/15 text-danger">
            {copy.chat.approval.outside}
          </Badge>
        )}
      </div>
      <Collapse open>
        <div class={cn('space-y-2 pt-2', b.requests.length > 1 && 'max-h-[50vh] overflow-y-auto pr-1')}>
          {b.requests.map((request: Request) => (
            <RequestItem key={request.call.id} request={request} isSingle={!!single} isSingleShell={isSingleShell} editor={editor} />
          ))}
        </div>
        {usesComputer && <p class="mt-2 text-xs text-muted-foreground">{copy.chat.approval.otherApp(personaName())}</p>}
        <div class="mt-3 flex flex-wrap gap-2 pb-0.5">
          {editing ? (
            <>
              <Button size="sm" onClick={submitEdit}>
                {copy.chat.approval.runMine}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(false)}>
                {copy.common.cancel}
              </Button>
            </>
          ) : (
            <DecisionButtons b={b} options={options} send={send} onEdit={() => setEditing(true)} approveWith={approveWith} />
          )}
        </div>
      </Collapse>
    </div>
  );
}

/** A huddle the persona wants to start (or add an expert to) waits for the user's word; other requests get the default card. */
export function ApprovalCard({ b, threadId }: { b: Extract<Block, { kind: 'approval' }>; threadId?: string }) {
  const request = b.requests.length === 1 ? b.requests[0] : null;
  if (request && b.status === 'pending' && (request.call.name === 'huddle_start' || request.call.name === 'huddle_add')) {
    return <HuddleSuggestion b={b} threadId={threadId} call={request.call} />;
  }

  if (request && b.status === 'pending' && request.call.name === REQUEST_ACCESS) {
    return <ComputerAccessCard threadId={threadId} args={request.call.args} />;
  }

  return <ApprovalCardDefault b={b} threadId={threadId} />;
}
