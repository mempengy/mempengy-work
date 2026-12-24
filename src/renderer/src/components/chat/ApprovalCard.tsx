import { Globe, MoreHorizontal, Pencil, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { type Decision } from '../../../../shared/events';
import { allowKey } from '../../../../shared/command-allow';
import { decideThread } from '@/agent';
import { personaName } from '@/state';
import { type Block, type Request } from '../../../../shared/transcript';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Checkbox } from '../ui/checkbox';
import { Textarea } from '../ui/textarea';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { AnimatedCheck, Collapse } from '../ui/motion';
import { toolMeta } from './tool-words';
import { describeRequest, editableText, editedArgs, type RequestWords } from './approval-words';
import { ApprovalPreview, ReplyBox } from './approval-parts';
import { useCanAnimate } from './enter';
import { isShellTool } from '@/tool-kinds';
import { copy } from '../../../../themes/active';
import { chatSlots } from '../../chat-slots';
import { ComputerAccessCard } from './ComputerAccessCard';
import { REQUEST_ACCESS } from '../../../../shared/computer';
import { customDescription } from './RequestPreview';
import { useApprovalSandbox, type useThreadSandbox } from './use-thread-environment';
import { usePaneProject, usePaneThreadId } from '@/pane-context';

type ApprovalBlock = Extract<Block, { kind: 'approval' }>;

type Sandbox = ReturnType<typeof useThreadSandbox>;

function sandboxBadge(args: Record<string, unknown>, sb: Sandbox) {
  if (!sb.enabled || args.unsandboxed === true) {
    return { label: copy.chat.approval.unsandboxed, cls: 'bg-danger/15 text-danger' };
  }

  if (sb.network || args.network === true) {
    return { label: copy.chat.approval.online, cls: 'bg-muted text-muted-foreground' };
  }

  return { label: copy.chat.approval.offline, cls: 'bg-muted text-muted-foreground' };
}

/** The edit box of a one-request card, with its network and sandbox choices. */
function useRequestEdit(single: Request | null) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(single ? editableText(single.call.name, single.call.args) : '');
  const [isInvalid, setInvalid] = useState(false);
  const [netOpt, setNetOpt] = useState(Boolean(single?.call.args.network));
  const [unsandboxedOpt, setUnsandboxedOpt] = useState(Boolean(single?.call.args.unsandboxed));

  return { editing, setEditing, draft, setDraft, isInvalid, setInvalid, netOpt, setNetOpt, unsandboxedOpt, setUnsandboxedOpt };
}

type RequestEdit = ReturnType<typeof useRequestEdit>;

/** The command itself asks for the network: offer to stop asking for it, right beside Allow. */
function asksForNetwork(approval: ApprovalBlock) {
  return approval.requests.some((request) => isShellTool(request.call.name) && !!request.call.args.network && !request.call.args.unsandboxed);
}

/** A command asks only to accept connections: offer to stop asking for that, without giving network access. */
function asksToListen(approval: ApprovalBlock) {
  return approval.requests.some((request) => isShellTool(request.call.name) && !!request.call.args.listen && !request.call.args.unsandboxed);
}

/** What the calls ask of the sandbox that could be allowed for the rest of the chat: the network first, else only servers. */
function sandboxAsks(approval: ApprovalBlock, sandbox: Sandbox) {
  const isClosed = sandbox.enabled && !sandbox.network;
  const wantsNet = isClosed && asksForNetwork(approval);

  return { wantsNet, wantsListen: isClosed && !wantsNet && asksToListen(approval) };
}

/** What can be done with the request besides plain Allow and Deny. */
function useApprovalOptions(approval: ApprovalBlock, single: Request | null, sandbox: Sandbox) {
  const isSingleShell = !!single && isShellTool(single.call.name);
  const canEdit = !!single && single.allowed.includes('edit');
  const canChangeSandbox = isSingleShell && canEdit && sandbox.enabled;
  const canNet = canChangeSandbox && !sandbox.network && !single!.call.args.network && !single!.call.args.unsandboxed;
  const { wantsNet, wantsListen } = sandboxAsks(approval, sandbox);
  const canUnsandbox = canChangeSandbox && !single!.call.args.unsandboxed;
  // "Always allow" is remembered for the chat's project, so it needs one, and a call that can be allowed for good (not a network or unsandboxed run).
  const always = single && canEdit ? allowKey(single.call.name, single.call.args) : null;
  const project = usePaneProject();
  const canAlways = !!always && !!project;

  return { isSingleShell, canEdit, canNet, wantsNet, wantsListen, canUnsandbox, always, project, canAlways };
}

type ApprovalOptions = ReturnType<typeof useApprovalOptions>;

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
  sandbox: Sandbox;
}

function RequestItem({ request, isSingle, isSingleShell, editor, sandbox }: RequestItemProps) {
  const rb = !isSingle && isShellTool(request.call.name) ? sandboxBadge(request.call.args, sandbox) : null;
  const desc = customDescription(request.description);
  const words = describeRequest(request.call.name, request.call.args, personaName());

  return (
    <div>
      {!isSingle && (
        <p class="flex flex-wrap items-center gap-1.5 font-medium">
          <span>{words.title}</span>
          {rb && (
            <Badge shape="pill" class={rb.cls}>
              {rb.label}
            </Badge>
          )}
        </p>
      )}
      {words.location && <p class="break-all font-mono text-[11px] text-muted-foreground">{words.location}</p>}
      {words.hint && <p class="mt-0.5 text-xs text-muted-foreground">{words.hint}</p>}
      {desc && <p class="mt-0.5 text-xs text-muted-foreground">{desc}</p>}
      {editor.editing && isSingle ? (
        <div class="mt-1.5 space-y-2">
          <Textarea
            class={cn('min-h-24 max-h-80 resize-y p-2.5', words.hasVisibleEdit ? 'text-[13px]' : 'font-mono text-xs')}
            value={editor.draft}
            onInput={(e) => {
              editor.setInvalid(false);
              editor.setDraft((e.target as HTMLTextAreaElement).value);
            }}
            spellcheck={false}
          />
          {editor.isInvalid && (
            <p role="alert" class="text-xs text-danger">
              {copy.chat.approval.invalidEdit}
            </p>
          )}
          {isSingleShell && <ShellOptions editor={editor} />}
        </div>
      ) : (
        <ApprovalPreview request={request} preview={words.preview} />
      )}
    </div>
  );
}

interface ActionProps {
  b: ApprovalBlock;
  words: RequestWords | null;
  options: ApprovalOptions;
  send: (decisions: Decision[]) => void;
  onEdit: () => void;
  approveWith: (extra: Record<string, unknown>, scope?: 'chat') => void;
}

function MoreActions({ options, send, onEdit, approveWith }: Omit<ActionProps, 'b' | 'words'>) {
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
  const { b, words, options, send, onEdit } = props;
  const { wantsNet, wantsListen, canEdit, canNet, canUnsandbox, canAlways } = options;
  // An edit button on the card is not repeated in the menu.
  const hasEditButton = !!words?.hasVisibleEdit && canEdit;
  const hasMenu = (canEdit && !hasEditButton) || canNet || canUnsandbox || canAlways;

  return (
    <>
      <Button size="sm" onClick={() => send(b.requests.map(() => ({ type: 'approve' as const })))}>
        {words ? words.approve : copy.chat.approval.allowAll(b.requests.length)}
      </Button>
      {(wantsNet || wantsListen) && (
        <Button size="sm" variant="outline" onClick={() => send(b.requests.map(() => ({ type: 'approve' as const, scope: 'chat' as const })))}>
          {wantsNet ? copy.chat.approval.allowNetworkChat : copy.chat.approval.allowListenChat}
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        class="hover:border-danger/40 hover:bg-danger/5 hover:text-danger"
        onClick={() => send(b.requests.map(() => ({ type: 'reject' as const, message: 'The user did not allow this.' })))}
      >
        {words ? words.deny : copy.chat.approval.deny}
      </Button>
      {hasEditButton && (
        <Button size="sm" variant="ghost" onClick={onEdit}>
          {copy.chat.approval.edit}
        </Button>
      )}
      {hasMenu && <MoreActions {...props} options={{ ...options, canEdit: canEdit && !hasEditButton }} />}
    </>
  );
}

/** Allows the call with something changed, such as the network switched on. */
function approvalWith(request: Request, extra: Record<string, unknown>, scope?: 'chat'): Decision {
  return { type: 'edit', args: { ...request.call.args, ...extra }, ...(scope ? { scope } : {}) };
}

function ApprovalCardDefault({ b, threadId }: { b: ApprovalBlock; threadId?: string }) {
  const paneThreadId = usePaneThreadId();
  const single = b.requests.length === 1 ? b.requests[0] : null;
  const editor = useRequestEdit(single);
  const sandbox = useApprovalSandbox(threadId);
  const options = useApprovalOptions(b, single, sandbox);
  const { isSingleShell } = options;
  const { editing, setEditing, draft, netOpt, unsandboxedOpt } = editor;
  const send = (decisions: Decision[]) => void decideThread(threadId ?? paneThreadId, decisions);
  const canAnimate = useCanAnimate(b.id);
  const enter = canAnimate ? 'enter' : '';
  const singleBadge = isSingleShell ? sandboxBadge(single!.call.args, sandbox) : null;
  const usesComputer = b.requests.some((request) => request.call.name.startsWith('computer_'));
  const words = single ? describeRequest(single.call.name, single.call.args, personaName()) : null;
  if (b.status !== 'pending') {
    return <DecidedRow b={b} canAnimate={canAnimate} />;
  }

  const submitEdit = () => {
    if (!single) {
      return;
    }

    const args = editedArgs(single.call.name, single.call.args, draft);
    if (!args) {
      editor.setInvalid(true);

      return;
    }

    send([{ type: 'edit', args: isSingleShell ? { ...args, network: netOpt, unsandboxed: unsandboxedOpt } : args }]);
  };

  const approveWith = (extra: Record<string, unknown>, scope?: 'chat') => single && send([approvalWith(single, extra, scope)]);

  return (
    <div class={cn(enter, 'relative overflow-hidden rounded-lg border border-warning/35 bg-card p-3.5 pl-4 shadow-card')}>
      <div class="pointer-events-none absolute inset-y-0 left-0 w-[3px] bg-warning" />
      <div class="flex items-center gap-2 font-medium">
        <span>{words ? words.title : copy.chat.approval.manyTitle(b.requests.length)}</span>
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
            <RequestItem sandbox={sandbox} key={request.call.id} request={request} isSingle={!!single} isSingleShell={isSingleShell} editor={editor} />
          ))}
        </div>
        {usesComputer && <p class="mt-2 text-xs text-muted-foreground">{copy.chat.approval.otherApp(personaName())}</p>}
        <div class="mt-3 flex flex-wrap gap-2 pb-0.5">
          {editing ? (
            <>
              <Button size="sm" onClick={submitEdit}>
                {isSingleShell ? copy.chat.approval.runMine : copy.chat.approval.saveMine}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(false)}>
                {copy.common.cancel}
              </Button>
            </>
          ) : (
            <DecisionButtons b={b} words={words} options={options} send={send} onEdit={() => setEditing(true)} approveWith={approveWith} />
          )}
        </div>
        {single && !editing && <ReplyBox send={send} />}
      </Collapse>
    </div>
  );
}

/** A feature may have a card of its own for its tool; other requests get the default card. */
export function ApprovalCard({ b, threadId }: { b: Extract<Block, { kind: 'approval' }>; threadId?: string }) {
  const request = b.requests.length === 1 ? b.requests[0] : null;
  const FeatureCard = request && b.status === 'pending' ? chatSlots.approvalCards?.[request.call.name] : undefined;
  if (request && FeatureCard) {
    return <FeatureCard threadId={threadId} call={request.call} />;
  }

  if (request && b.status === 'pending' && request.call.name === REQUEST_ACCESS) {
    return <ComputerAccessCard threadId={threadId} args={request.call.args} />;
  }

  return <ApprovalCardDefault b={b} threadId={threadId} />;
}
