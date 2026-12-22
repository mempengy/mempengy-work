import { MAX_MEMBERS, PRESET_HATS, type Hat } from '../../../../shared/huddle/hats';
import { huddleHeading } from '../../huddle/title';
import { MemberAvatar } from '../../huddle/components/MemberAvatar';
import { colorOf } from '../../huddle/hat-colors';
import { ChevronDown, Globe, MoreHorizontal, Pencil, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { type Decision } from '../../../../shared/events';
import { allowKey } from '../../../../shared/command-allow';
import { pending } from '@/attachments';
import { decide, decideThread } from '@/agent';
import { api } from '@/api';
import { activeProject, settings } from '@/state';
import { type Block, type Request } from '../../../../shared/transcript';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Checkbox } from '../ui/checkbox';
import { Textarea } from '../ui/textarea';
import { Input } from '../ui/input';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { AnimatedCheck, Collapse } from '../ui/motion';
import { base, toolInput, toolMeta, wants } from './tool-display';
import { useCanAnimate } from './enter';
import { isShellTool } from '@/tool-kinds';
import { activeId, personaName } from '../../state';
import { copy } from '../../../../themes/active';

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

const BOILERPLATE_DESC = /^Tool execution requires approval\b/i;

function customDescription(desc?: string): string | undefined {
  const trimmed = desc?.trim();

  return trimmed && !BOILERPLATE_DESC.test(trimmed) ? trimmed : undefined;
}

function shellMetaChips(args: Record<string, unknown>): string[] {
  const chips: string[] = [];
  if (typeof args.timeout_sec === 'number' && Number.isFinite(args.timeout_sec) && args.timeout_sec > 0) {
    chips.push(copy.chat.approval.timeout(args.timeout_sec));
  }

  return chips;
}

function summarizeCommand(text: string): string | null {
  const match = text.match(/cat\s+>>?\s*([^\s;&|'"]+)\s*<<-?\s*['"]?[A-Za-z_]\w*['"]?/);
  if (!match) {
    return null;
  }

  const lines = text.split('\n').length;

  return copy.chat.approval.writes(base(match[1]), lines);
}

function RequestPreview({ name, args }: { name: string; args: Record<string, unknown> }) {
  const input = toolInput(name, args);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);
  const isShell = isShellTool(name);
  const lines = input ? input.split('\n').length : 0;
  const summary = isShell && input ? summarizeCommand(input) : null;
  const chips = isShell ? shellMetaChips(args) : [];

  useEffect(() => {
    if (expanded) {
      return;
    }

    const el = preRef.current;
    if (!el) {
      return;
    }

    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 2);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);

    return () => ro.disconnect();
  }, [input, expanded]);

  if (!input) {
    return null;
  }

  const showToggle = expanded || overflows;

  return (
    <div class="mt-2">
      {(summary || chips.length > 0) && (
        <div class="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {summary && <span>{summary}</span>}
          {chips.map((c) => (
            <span key={c} class="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
              {c}
            </span>
          ))}
        </div>
      )}
      <div class="relative overflow-hidden rounded-md border border-border/70 bg-muted/50">
        <pre ref={preRef} class={cn('select-text overflow-auto whitespace-pre-wrap px-3 py-2 font-mono text-xs', !expanded && 'max-h-48')}>
          {input}
        </pre>
        {!expanded && overflows && <div class="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-muted/95 to-transparent" />}
      </div>
      {showToggle && (
        <button
          type="button"
          class="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => setExpanded((v) => !v)}
        >
          <ChevronDown size={12} class={cn('transition-transform', expanded && 'rotate-180')} />
          {expanded ? copy.chat.approval.showLess : copy.chat.approval.showAll(lines)}
        </button>
      )}
    </div>
  );
}

function ApprovalCardDefault({ b, threadId }: { b: Extract<Block, { kind: 'approval' }>; threadId?: string }) {
  const sb0 = settings.value?.sandbox ?? { enabled: true, network: true };
  const pending = b.status === 'pending';
  const [editing, setEditing] = useState(false);
  const single = b.requests.length === 1 ? b.requests[0] : null;
  const isSingleShell = !!single && isShellTool(single.call.name);
  const canEdit = !!single && single.allowed.includes('edit');
  const initial = single
    ? typeof single.call.args.command === 'string'
      ? (single.call.args.command as string)
      : JSON.stringify(single.call.args, null, 2)
    : '';
  const [draft, setDraft] = useState(initial);
  const [netOpt, setNetOpt] = useState(Boolean(single?.call.args.network));
  const [unsandboxedOpt, setUnsandboxedOpt] = useState(Boolean(single?.call.args.unsandboxed));
  const canNet = isSingleShell && canEdit && sb0.enabled && !sb0.network && !single!.call.args.network && !single!.call.args.unsandboxed;
  // The command itself asks for the network: offer to stop asking for it, right beside Allow.
  const wantsNet = sb0.enabled && !sb0.network && b.requests.some((r) => isShellTool(r.call.name) && !!r.call.args.network && !r.call.args.unsandboxed);
  const canUnsandbox = isSingleShell && canEdit && sb0.enabled && !single!.call.args.unsandboxed;
  // "Always allow" is remembered for the chat's project, so it needs one, and a call that can be allowed for good (not a network or unsandboxed run).
  const always = single && canEdit ? allowKey(single.call.name, single.call.args) : null;
  const project = activeProject();
  const canAlways = !!always && !!project;
  const send = (d: Decision[]) => void (threadId ? decideThread(threadId, d) : decide(d));
  const label = {
    pending: copy.chat.approval.needsOk,
    approved: copy.chat.approval.allowed,
    rejected: copy.chat.approval.notAllowed,
    edited: copy.chat.approval.edited
  }[b.status];
  const canAnimate = useCanAnimate(b.id);
  const enter = canAnimate ? 'enter' : '';
  const singleBadge = isSingleShell ? sandboxBadge(single!.call.args) : null;
  const usesComputer = b.requests.some((r) => r.call.name.startsWith('computer_'));
  // Once decided, it is a record, not a prompt: one quiet line like a tool call, no box.
  if (!pending) {
    return (
      <div class={cn(enter, 'activity-row flex items-center gap-2 px-1 py-1 text-muted-foreground')}>
        <span class="activity-icon shrink-0">
          {b.status === 'rejected' ? (
            <ShieldAlert size={14} class="text-danger/80" />
          ) : (
            <AnimatedCheck animate={canAnimate} size={14} class="text-success/70" />
          )}
        </span>
        <span class="shrink-0">{label}</span>
        <span class="min-w-0 flex-1 truncate opacity-80">{b.requests.map((r) => toolMeta(r.call.name, r.call.args).label).join(', ')}</span>
      </div>
    );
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
        <span>{label}</span>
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
          {b.requests.map((r: Request) => {
            const rb = !single && isShellTool(r.call.name) ? sandboxBadge(r.call.args) : null;
            const desc = customDescription(r.description);

            return (
              <div key={r.call.id}>
                <p class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                  <span>
                    {copy.chat.approval.wantsTo(personaName())}
                    <span class="font-medium text-foreground">{wants(r.call.name, r.call.args)}</span>.
                  </span>
                  {rb && (
                    <Badge shape="pill" class={rb.cls}>
                      {rb.label}
                    </Badge>
                  )}
                </p>
                {desc && <p class="mt-0.5 text-xs text-muted-foreground">{desc}</p>}
                {editing && single ? (
                  <div class="mt-1.5 space-y-2">
                    <Textarea
                      class="min-h-24 max-h-80 resize-y p-2.5 font-mono text-xs"
                      value={draft}
                      onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
                      spellcheck={false}
                    />
                    {isSingleShell && (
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
                    )}
                  </div>
                ) : (
                  <RequestPreview name={r.call.name} args={r.call.args} />
                )}
              </div>
            );
          })}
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
              {(canEdit || canNet || canUnsandbox || canAlways) && (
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
                      <MenuItem onSelect={() => setEditing(true)}>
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
              )}
            </>
          )}
        </div>
      </Collapse>
    </div>
  );
}

/** A huddle the persona wants to start (or add an expert to) waits for the user's word; other requests get the default card. */
export function ApprovalCard({ b, threadId }: { b: Extract<Block, { kind: 'approval' }>; threadId?: string }) {
  const r = b.requests.length === 1 ? b.requests[0] : null;
  if (r && b.status === 'pending' && (r.call.name === 'huddle_start' || r.call.name === 'huddle_add')) {
    return <HuddleSuggestion b={b} threadId={threadId} call={r.call} />;
  }

  return <ApprovalCardDefault b={b} threadId={threadId} />;
}

/** The prompt of an expert hatched for this chat: a line or two, and the rest opens on request. */
function HatchedPrompt({ prompt }: { prompt: string }) {
  const [open, setOpen] = useState(false);

  return (
    <div class="mt-1 text-xs leading-snug text-muted-foreground/80">
      <button type="button" class="inline-flex items-center gap-0.5 hover:text-foreground" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronDown class={cn('size-3 transition-transform', open && 'rotate-180')} />
        {open ? copy.chat.approval.hidePrompt : copy.chat.approval.showPrompt}
      </button>
      <Collapse open={open}>
        <p class="mt-1 whitespace-pre-wrap">{prompt}</p>
      </Collapse>
    </div>
  );
}

function HuddleSuggestion({
  b,
  threadId,
  call
}: {
  b: Extract<Block, { kind: 'approval' }>;
  threadId?: string;
  call: { id: string; name: string; args: Record<string, unknown> };
}) {
  const persona = personaName();
  const hatIds =
    call.name === 'huddle_start'
      ? Array.isArray(call.args.hats)
        ? (call.args.hats as string[])
        : []
      : typeof call.args.hat === 'string'
        ? [call.args.hat]
        : [];
  // Experts the facilitator hatched for this chat are not presets: they come from the chat.
  const [known, setKnown] = useState<Hat[]>(PRESET_HATS);
  // The main chat's card has no thread id of its own: it is the open chat.
  const chatId = threadId ?? activeId.value ?? undefined;
  useEffect(() => {
    void api.hats.list(chatId).then(
      (l) => Array.isArray(l) && l.length && setKnown(l),
      () => undefined
    );
  }, [chatId]);
  // Edit hats: tick and untick experts right on the card; Start then goes ahead with the chosen ones.
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string[]>(hatIds);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < MAX_MEMBERS ? [...p, id] : p));
  const changed = picked.length !== hatIds.length || picked.some((id) => !hatIds.includes(id));
  const shown = editing ? known : picked.map((id) => known.find((h) => h.id === id)).filter((h): h is Hat => !!h);
  const hats = picked.map((id) => known.find((h) => h.id === id)).filter((h): h is Hat => !!h);
  const goal = typeof call.args.goal === 'string' ? call.args.goal : '';
  const firstTake = Array.isArray(call.args.first_take) && call.args.first_take.length ? (call.args.first_take as string[]) : null;
  const send = (d: Decision[]) => void (threadId ? decideThread(threadId, d) : decide(d));
  const adding = call.name !== 'huddle_start';
  // A note back to the facilitator: the proposal is declined and it revises it.
  const [note, setNote] = useState('');
  const sendNote = () => {
    const text = note.trim();
    if (text) {
      send([
        {
          type: 'reject',
          message: `The user did not approve this ${adding ? 'addition' : copy.chat.huddle.session} as proposed and asks for a change: ${text}\nRevise the proposal accordingly and propose it again (hatch or look up experts if needed). Do not start anything without the user's approval.`
        }
      ]);
    }
  };

  const cost = Math.max(picked.length, 1) + 1;
  const [open, setOpen] = useState(false);
  const { title, long: rest } = huddleHeading(goal, typeof call.args.title === 'string' ? call.args.title : undefined);

  return (
    <div class="overflow-hidden rounded-2xl border bg-card">
      <div class="px-6 pb-1 pt-5">
        <div class="flex items-center gap-2 text-xs tracking-wide text-muted-foreground">
          <span>{copy.chat.huddle.proposes(persona, adding)}</span>
          <span class="ml-auto flex items-center gap-1.5">
            <span class="size-1.5 animate-pulse rounded-full bg-primary" />
            {copy.chat.status.waitingForYou}
          </span>
        </div>
        <div role="heading" aria-level={3} class="mt-3 font-serif text-[21px] font-normal leading-snug tracking-normal">
          {title || (adding ? copy.chat.huddle.addTo : copy.chat.huddle.start)}
        </div>
        {rest && (
          <>
            <Collapse open={open}>
              <p class="mt-2 text-sm leading-relaxed text-muted-foreground">{goal}</p>
            </Collapse>
            <button
              type="button"
              class="mt-2 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
              onClick={() => setOpen(!open)}
            >
              <ChevronDown class={cn('size-3.5 transition-transform', open && 'rotate-180')} />
              {open ? copy.chat.huddle.hideBrief : copy.chat.huddle.showBrief}
            </button>
          </>
        )}
      </div>
      <div class="px-6 pt-2">
        <div class="pb-1 pt-2 text-xs tracking-wide text-muted-foreground">{editing ? copy.chat.huddle.pick(MAX_MEMBERS) : copy.chat.huddle.who}</div>
        <ul class="divide-y">
          {shown.map((h) => (
            <li key={h.id} class="flex items-start gap-3 py-2.5">
              {editing && (
                <Checkbox
                  class="mt-2"
                  aria-label={copy.chat.huddle.include(h.name)}
                  checked={picked.includes(h.id)}
                  disabled={!picked.includes(h.id) && picked.length >= MAX_MEMBERS}
                  onChange={() => toggle(h.id)}
                />
              )}
              <MemberAvatar initials={h.initials} color={colorOf(h.color)} size={30} avatar={h.avatar} />
              <div class="min-w-0 flex-1">
                <div class="text-sm font-medium">
                  {h.name}
                  {firstTake && !firstTake.includes(h.id) && <span class="ml-1.5 text-xs font-normal text-muted-foreground">{copy.chat.huddle.onCall}</span>}
                </div>
                <div class="text-[13px] leading-snug text-muted-foreground">{h.short}</div>
                {h.hatched && <HatchedPrompt prompt={h.prompt} />}
              </div>
            </li>
          ))}
        </ul>
      </div>
      <div class="mx-6 mt-3 flex items-center gap-4 rounded-[10px] bg-muted/60 px-3.5 py-3">
        <div class="min-w-0 flex-1">
          <div class="text-[13px] font-medium">{copy.chat.huddle.cost(cost)}</div>
          <div class="mt-0.5 text-xs text-muted-foreground">{copy.chat.huddle.nothingStarts}</div>
        </div>
        <div class="flex w-28 gap-[3px]" aria-hidden="true">
          {Array.from({ length: Math.min(cost, 8) }, (_, i) => (
            <span key={i} class="h-1 flex-1 rounded-full bg-foreground" />
          ))}
        </div>
      </div>
      <div class="mx-6 mt-3 flex items-center gap-2">
        <Input
          value={note}
          placeholder={copy.chat.huddle.tellPlaceholder(persona)}
          aria-label={copy.chat.huddle.tell(persona)}
          onInput={(e) => setNote((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.isComposing) {
              e.preventDefault();
              sendNote();
            }
          }}
        />
        <Button variant="outline" size="sm" disabled={!note.trim()} onClick={sendNote}>
          {copy.common.send}
        </Button>
      </div>
      <div class="flex items-center gap-1.5 px-6 pb-5 pt-4">
        <Button
          variant="ghost"
          size="sm"
          class="-ml-2 text-muted-foreground"
          onClick={() => send([{ type: 'reject', message: `The user wants to continue without a huddle.` }])}
        >
          {copy.chat.huddle.solo(persona)}
        </Button>
        <span class="flex-1" />
        {!adding && (
          <Button variant="outline" size="sm" onClick={() => setEditing(!editing)}>
            {editing ? copy.common.done : copy.chat.huddle.editHats}
          </Button>
        )}
        <Button
          size="sm"
          disabled={picked.length === 0}
          onClick={() =>
            send([
              changed
                ? { type: 'edit', args: { ...call.args, hats: picked, first_take: firstTake ? firstTake.filter((id) => picked.includes(id)) : undefined } }
                : { type: 'approve' }
            ])
          }
        >
          {adding ? copy.chat.huddle.addToLower : copy.chat.huddle.startLower}
        </Button>
      </div>
    </div>
  );
}
