import { ChevronDown, FileText, Globe, Loader2, Monitor, PanelRight, Sparkles, SquareTerminal, TriangleAlert, Users, Wrench } from 'lucide-preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { activityPeekItem, isItemLive, summarize, type GroupItem } from '@/groups';
import { activeId } from '@/state';
import { draftLabel } from '@/tool-drafts';
import { isFileEdit, isShellTool } from '@/tool-kinds';
import type { Block } from '../../../../shared/transcript';
import { openTab, layoutOf } from '@/tabs';
import { setPane } from '@/layout';
import { cn } from '@/lib/utils';
import { FlowLinkCard } from '../FlowLinkCard';
import { A2UILinkCard } from '../A2UILinkCard';
import { HtmlLinkCard } from '../HtmlLinkCard';
import { AnimatedCheck, Collapse } from '../ui/motion';
import { ThoughtBlock } from './ThoughtBlock';
import { useElapsed } from './use-elapsed';
import { useCanAnimate, useEnter } from './enter';
import { FeatureToolView } from './FeatureToolView';
import { featureToolWords } from '@/contrib-host/registry';
import { copy } from '../../../../themes/active';

// ---------- tool presentation ----------
export const base = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

export const host = (url: string) => {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`).host;
  } catch {
    return url;
  }
};

/** A readable name from a bundle id: com.apple.TextEdit is TextEdit. */
export const appName = (bundleId: string) => humanize(bundleId.split('.').pop() ?? bundleId);

/** [done, while running] wording per tool. {x} is a short, human subject (a file, a site, a title) when the call has one. */
export const WORDS: Record<string, [string, string, ((arg: (key: string) => string) => string)?]> = {
  bash: [copy.chat.tools.bash.done, copy.chat.tools.bash.doing],
  execute: [copy.chat.tools.execute.done, copy.chat.tools.execute.doing],
  read_file: [copy.chat.tools.read_file.done, copy.chat.tools.read_file.doing, (arg) => base(arg('file_path') || arg('path'))],
  write_file: [copy.chat.tools.write_file.done, copy.chat.tools.write_file.doing, (arg) => base(arg('file_path') || arg('path'))],
  edit_file: [copy.chat.tools.edit_file.done, copy.chat.tools.edit_file.doing, (arg) => base(arg('file_path') || arg('path'))],
  multi_edit: [copy.chat.tools.edit_file.done, copy.chat.tools.edit_file.doing, (arg) => base(arg('path'))],
  delete: [copy.chat.tools.delete.done, copy.chat.tools.delete.doing, (arg) => base(arg('file_path') || arg('path'))],
  ls: [copy.chat.tools.ls.done, copy.chat.tools.ls.doing],
  glob: [copy.chat.tools.glob.done, copy.chat.tools.glob.doing],
  grep: [copy.chat.tools.grep.done, copy.chat.tools.grep.doing],
  task: [copy.chat.tools.task.done, copy.chat.tools.task.doing],
  use_tools: [copy.chat.tools.use_tools.done, copy.chat.tools.use_tools.doing],
  computer_list: [copy.chat.tools.computer_list.done, copy.chat.tools.computer_list.doing],
  computer_open_app: [copy.chat.tools.computer_open_app.done, copy.chat.tools.computer_open_app.doing, (arg) => appName(arg('app'))],
  computer_look: [copy.chat.tools.computer_look.done, copy.chat.tools.computer_look.doing, (arg) => appName(arg('app'))],
  computer_zoom: [copy.chat.tools.computer_zoom.done, copy.chat.tools.computer_zoom.doing, (arg) => appName(arg('app'))],
  computer_click: [copy.chat.tools.computer_click.done, copy.chat.tools.computer_click.doing, (arg) => appName(arg('app'))],
  computer_drag: [copy.chat.tools.computer_drag.done, copy.chat.tools.computer_drag.doing, (arg) => appName(arg('app'))],
  computer_scroll: [copy.chat.tools.computer_scroll.done, copy.chat.tools.computer_scroll.doing, (arg) => appName(arg('app'))],
  computer_type: [copy.chat.tools.computer_type.done, copy.chat.tools.computer_type.doing, (arg) => appName(arg('app'))],
  computer_key: [copy.chat.tools.computer_key.done, copy.chat.tools.computer_key.doing, (arg) => appName(arg('app'))],
  computer_set_value: [copy.chat.tools.computer_set_value.done, copy.chat.tools.computer_set_value.doing, (arg) => appName(arg('app'))],
  browser_navigate: [copy.chat.tools.browser_navigate.done, copy.chat.tools.browser_navigate.doing, (arg) => host(arg('url'))],
  browser_snapshot: [copy.chat.tools.browser_snapshot.done, copy.chat.tools.browser_snapshot.doing],
  browser_click: [copy.chat.tools.browser_click.done, copy.chat.tools.browser_click.doing],
  browser_type: [copy.chat.tools.browser_type.done, copy.chat.tools.browser_type.doing],
  browser_extract_text: [copy.chat.tools.browser_extract_text.done, copy.chat.tools.browser_extract_text.doing],
  browser_open_tab: [copy.chat.tools.browser_open_tab.done, copy.chat.tools.browser_open_tab.doing],
  browser_list_tabs: [copy.chat.tools.browser_list_tabs.done, copy.chat.tools.browser_list_tabs.doing],
  browser_close_tab: [copy.chat.tools.browser_close_tab.done, copy.chat.tools.browser_close_tab.doing],
  browser_show: [copy.chat.tools.browser_show.done, copy.chat.tools.browser_show.doing],
  browser_hide: [copy.chat.tools.browser_hide.done, copy.chat.tools.browser_hide.doing],
  artifact_create: [copy.chat.tools.artifact_create.done, copy.chat.tools.artifact_create.doing, (arg) => arg('title')],
  flow_create: [copy.chat.tools.flow_create.done, copy.chat.tools.flow_create.doing, (arg) => arg('title')],
  flow_update: [copy.chat.tools.flow_update.done, copy.chat.tools.flow_update.doing],
  a2ui_create: [copy.chat.tools.a2ui_create.done, copy.chat.tools.a2ui_create.doing, (arg) => arg('title')],
  a2ui_update: [copy.chat.tools.a2ui_update.done, copy.chat.tools.a2ui_update.doing],
  show_image: [copy.chat.tools.show_image.done, copy.chat.tools.show_image.doing],
  show_frame: [copy.chat.tools.show_frame.done, copy.chat.tools.show_frame.doing, (arg) => arg('title')],
  html_create: [copy.chat.tools.html_create.done, copy.chat.tools.html_create.doing, (arg) => arg('title')],
  html_update: [copy.chat.tools.html_update.done, copy.chat.tools.html_update.doing],
  office_create: [copy.chat.tools.office_create.done, copy.chat.tools.office_create.doing, (arg) => arg('title')],
  office_outline: [copy.chat.tools.office_outline.done, copy.chat.tools.office_outline.doing],
  office_read: [copy.chat.tools.office_read.done, copy.chat.tools.office_read.doing],
  office_find: [copy.chat.tools.office_find.done, copy.chat.tools.office_find.doing],
  office_preview: [copy.chat.tools.office_preview.done, copy.chat.tools.office_preview.doing],
  office_replace: [copy.chat.tools.office_replace.done, copy.chat.tools.office_replace.doing],
  pptx_edit: [copy.chat.tools.pptx_edit.done, copy.chat.tools.pptx_edit.doing],
  pptx_replace_slide: [copy.chat.tools.pptx_replace_slide.done, copy.chat.tools.pptx_replace_slide.doing],
  xlsx_write: [copy.chat.tools.xlsx_write.done, copy.chat.tools.xlsx_write.doing],
  artifact_section: [copy.chat.tools.artifact_section.done, copy.chat.tools.artifact_section.doing, (arg) => arg('heading')],
  artifact_edit: [copy.chat.tools.artifact_edit.done, copy.chat.tools.artifact_edit.doing],
  artifact_rename: [copy.chat.tools.artifact_rename.done, copy.chat.tools.artifact_rename.doing],
  artifact_read: [copy.chat.tools.artifact_read.done, copy.chat.tools.artifact_read.doing],
  artifact_lint: [copy.chat.tools.artifact_lint.done, copy.chat.tools.artifact_lint.doing],
  artifact_list: [copy.chat.tools.artifact_list.done, copy.chat.tools.artifact_list.doing],
  artifact_comments: [copy.chat.tools.artifact_comments.done, copy.chat.tools.artifact_comments.doing],
  artifact_comment_reply: [copy.chat.tools.artifact_comment_reply.done, copy.chat.tools.artifact_comment_reply.doing],
  artifact_comment_resolve: [copy.chat.tools.artifact_comment_resolve.done, copy.chat.tools.artifact_comment_resolve.doing],
  huddle_hatch: [copy.chat.tools.huddle_hatch.done, copy.chat.tools.huddle_hatch.doing],
  huddle_experts: [copy.chat.tools.huddle_experts.done, copy.chat.tools.huddle_experts.doing],
  artifact_comment_add: [copy.chat.tools.artifact_comment_add.done, copy.chat.tools.artifact_comment_add.doing]
};

export const humanize = (name: string) => {
  const spaced = name.replace(/[_-]+/g, ' ').trim();

  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** Long output is cut: a shell's from the start (the end is what matters), anything else from the end. */
function clipOutput(output: string, isShell: boolean): string {
  if (output.length <= 2000) {
    return output;
  }

  return isShell ? copy.chat.output.earlierHidden + output.slice(-4000) : output.slice(0, 2000) + copy.chat.output.truncated;
}

function toolIcon(name: string) {
  if (isShellTool(name)) {
    return <SquareTerminal size={14} />;
  }

  if (name.startsWith('browser_')) {
    return <Globe size={14} />;
  }

  if (name.startsWith('computer_')) {
    return <Monitor size={14} />;
  }

  if (name === 'task') {
    return <Users size={14} />;
  }

  const isAboutFiles = isFileEdit(name) || ['read_file', 'ls', 'glob', 'grep'].includes(name) || name.startsWith('artifact_');

  return isAboutFiles ? <FileText size={14} /> : <Wrench size={14} />;
}

/** Icon and plain-language label for a call. The raw payload is not part of it; it is shown on expand. */
export function toolMeta(name: string, args: Record<string, unknown>, running = false) {
  const str = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : '');
  const icon = toolIcon(name);
  const words = WORDS[name] ?? featureToolWords(name);
  if (!words) {
    return { icon, label: humanize(name) };
  }

  const detail = words[2]?.(str) ?? '';
  const text = words[running ? 1 : 0];

  return { icon, label: detail ? text.replace('{x}', detail) : text.replace(/ ?\{x\}/, '') };
}

/** "The agent wants to …": the action in the infinitive. */
export function wants(name: string, args: Record<string, unknown>) {
  const fileName = base(String(args.file_path ?? args.path ?? ''));
  if (name === 'bash_start') {
    return copy.chat.wants.startBackground;
  }

  if (isShellTool(name)) {
    return copy.chat.wants.run;
  }

  if (name === 'write_file') {
    return copy.chat.wants.write(fileName);
  }

  if (name === 'edit_file' || name === 'multi_edit') {
    return copy.chat.wants.edit(fileName);
  }

  if (name === 'delete') {
    return copy.chat.wants.delete(fileName);
  }

  if (name === 'computer_list') {
    return copy.chat.wants.seeApps;
  }

  if (name.startsWith('computer_')) {
    const app = appName(String(args.app ?? copy.chat.wants.anApp));
    const say: Record<string, (app: string) => string> = copy.chat.wants.app;

    return (say[name] ?? copy.chat.wants.app.other)(app);
  }

  return copy.chat.wants.use(humanize(name).toLowerCase());
}

/** What went in: the command for a shell call, else the arguments as JSON (nothing if there are none). */
export function toolInput(name: string, args: Record<string, unknown>) {
  if (isShellTool(name) && typeof args.command === 'string') {
    return args.command;
  }

  const long = Object.entries(args).filter(([, value]) => value !== undefined && value !== '');

  return long.length ? JSON.stringify(Object.fromEntries(long), null, 2) : '';
}

/** What a computer tool saw, small; a click makes it larger. */
function Screenshot({ src, label }: { src: string; label: string }) {
  const [large, setLarge] = useState(false);

  return (
    <button
      type="button"
      class="ml-[22px] mt-1 block"
      aria-label={large ? copy.chat.screenshot.smaller : copy.chat.screenshot.larger}
      aria-pressed={large}
      onClick={() => setLarge((isLarge) => !isLarge)}
    >
      <img src={src} alt={label} class={cn('rounded-md border object-contain', large ? 'max-h-[32rem]' : 'max-h-32')} />
    </button>
  );
}

/** A delegation to a sub-agent: one line in the conversation. Clicking it opens what the sub-agent did, in the right pane. */
export function DelegationRow({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId?: string }) {
  const running = b.state === 'running' || b.state === 'waiting';
  const thread = threadId ?? activeId.value;
  const canOpen = !threadId || threadId === activeId.value;
  const open = () => {
    if (!thread) {
      return;
    }

    openTab(thread, { kind: 'trace', id: b.callId });
    setPane(thread, true);
  };

  const on = !!thread && layoutOf(thread).active === `trace:${b.callId}`;
  const canAnimate = useCanAnimate(b.id);

  return (
    <div class={canAnimate ? 'enter' : ''}>
      <button
        class={cn(
          'activity-row group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left transition-colors hover:text-foreground',
          on ? 'text-foreground' : 'text-muted-foreground'
        )}
        title={String(b.args.description ?? '') || undefined}
        disabled={!canOpen}
        onClick={open}
      >
        <span class="activity-icon shrink-0 opacity-70">
          <Users size={14} />
        </span>
        <span class="min-w-0 flex-1 truncate">{running ? copy.chat.subagent.doing : copy.chat.subagent.done}</span>
        {b.state === 'done' && <AnimatedCheck animate={canAnimate} class="text-success/70" />}
        {b.state === 'error' && <TriangleAlert size={13} class="text-danger" />}
        {b.state === 'running' && <Loader2 size={13} class="shrink-0 animate-spin text-primary" />}
        {b.state === 'waiting' && <span class="ring-attn size-2 rounded-full bg-warning" />}
        <PanelRight size={12} class="shrink-0 opacity-0 transition-opacity group-hover:opacity-70" />
      </button>
    </div>
  );
}

function parseArtifactCard(block: Extract<Block, { kind: 'tool' }>, names: string[]) {
  if (!names.includes(block.name) || block.state !== 'done' || !block.output) {
    return null;
  }

  const idMatch = block.output.match(/#(\d+)/);
  if (!idMatch) {
    return null;
  }

  const titleMatch = block.output.match(/"([^"]+)"/);
  const title = titleMatch?.[1] ?? (typeof block.args.title === 'string' ? block.args.title : undefined);

  return { id: Number(idMatch[1]), title };
}

const FLOW_TOOLS = ['flow_create', 'flow_update'];
const A2UI_TOOLS = ['a2ui_create', 'a2ui_update'];
const HTML_TOOLS = ['html_create', 'html_update'];

export function ToolCard({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId?: string }) {
  if (b.name === 'task') {
    return <DelegationRow b={b} threadId={threadId} />;
  }

  return <ToolRow b={b} threadId={threadId} />;
}

function ToolRow({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId?: string }) {
  const running = b.state === 'running' || b.state === 'waiting';
  const meta = useMemo(() => toolMeta(b.name, b.args, running), [b.name, b.args, running]);
  const [chosen, setOpen] = useState<boolean | null>(null);
  const open = chosen ?? false;
  const input = useMemo(() => toolInput(b.name, b.args), [b.name, b.args]);
  const shell = isShellTool(b.name);
  // A command's end is what matters (the error, the summary), so a long output keeps its tail; anything else keeps its start.
  const output = useMemo(() => {
    if (!b.output) {
      return '';
    }

    let raw = clipOutput(b.output, shell);
    if (shell && input && raw.startsWith(`$ ${input}\n`)) {
      raw = raw.slice(input.length + 3);
    }

    return raw;
  }, [b.output, shell, input]);
  const hasBody = !!(input || output);
  const { flowCard, a2uiCard, htmlCard } = useMemo(
    () => ({
      flowCard: parseArtifactCard(b, FLOW_TOOLS),
      a2uiCard: parseArtifactCard(b, A2UI_TOOLS),
      htmlCard: parseArtifactCard(b, HTML_TOOLS)
    }),
    // oxlint-disable-next-line react/exhaustive-deps -- keyed on the fields the cards are parsed from, not on the block object
    [b.name, b.state, b.output, b.args.title]
  );
  const canAnimate = useCanAnimate(b.id);

  return (
    <div class={cn(canAnimate && 'enter', b.sub && 'ml-5')}>
      <button
        class="activity-row group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => hasBody && setOpen(!open)}
      >
        <span class="activity-icon shrink-0 opacity-70">{meta.icon}</span>
        <span class="min-w-0 flex-1 truncate">{meta.label}</span>
        {b.state === 'done' && <AnimatedCheck animate={canAnimate} class="text-success/70" />}
        {b.state === 'error' && <TriangleAlert size={13} class="text-danger" />}
        {b.state === 'running' && <Loader2 size={13} class="shrink-0 animate-spin text-primary" />}
        {b.state === 'waiting' && <span class="ring-attn size-2 rounded-full bg-warning" />}
        {hasBody && (
          <ChevronDown
            size={12}
            class={cn('shrink-0 opacity-0 transition-all duration-300 ease-[var(--ease)] group-hover:opacity-70', !open && '-rotate-90')}
          />
        )}
      </button>
      {flowCard && <FlowLinkCard flowId={flowCard.id} title={flowCard.title} className="mt-1.5" />}
      {a2uiCard && <A2UILinkCard a2uiId={a2uiCard.id} title={a2uiCard.title} className="mt-1.5" />}
      {htmlCard && <HtmlLinkCard htmlId={htmlCard.id} title={htmlCard.title} className="mt-1.5" />}
      <FeatureToolView b={b} threadId={threadId ?? activeId.value} />
      {b.image && <Screenshot src={b.image} label={meta.label} />}
      <Collapse open={open && hasBody}>
        {shell ? (
          <div class="ml-[11px] mt-1.5 select-text overflow-auto rounded-md border border-highlight/10 bg-terminal px-3.5 py-2.5 font-mono text-xs leading-5 text-terminal-foreground shadow-card">
            {input && (
              <pre class="whitespace-pre-wrap text-terminal-strong">
                <span class="select-none text-terminal-prompt">$ </span>
                {input}
              </pre>
            )}
            {output && <pre class="mt-1.5 whitespace-pre-wrap text-terminal-muted">{output}</pre>}
          </div>
        ) : (
          <div class="ml-[11px] mt-0.5 flex select-text flex-col gap-2 overflow-auto border-l pl-3 font-mono text-xs text-muted-foreground">
            {input && <pre class="whitespace-pre-wrap">{input}</pre>}
            {output && <pre class="whitespace-pre-wrap border-t border-dashed pt-2">{output}</pre>}
          </div>
        )}
      </Collapse>
    </div>
  );
}

/** Holds a value steady for at least `minIntervalMs` so fade-in transitions finish before the next text swap. */
function useSettledText(value: string | undefined, minIntervalMs = 280): string | undefined {
  const [shown, setShown] = useState(value);
  const lastAt = useRef(0);
  useEffect(() => {
    if (value === undefined) {
      setShown(undefined);
      lastAt.current = 0;

      return;
    }

    if (value === shown) {
      return;
    }

    const elapsed = Date.now() - lastAt.current;
    if (elapsed >= minIntervalMs) {
      lastAt.current = Date.now();
      setShown(value);

      return;
    }

    const timer = setTimeout(() => {
      lastAt.current = Date.now();
      setShown(value);
    }, minIntervalMs - elapsed);

    return () => clearTimeout(timer);
  }, [value, shown, minIntervalMs]);

  return shown;
}

/** The group's one-line peek at an item: a thought, or the label of a tool call. */
function peekLabel(item: GroupItem): string {
  if (item.kind === 'thought') {
    return copy.chat.status.thinking;
  }

  return toolMeta(item.name, item.args, item.state === 'running' || item.state === 'waiting').label;
}

function groupIcon(isWorking: boolean, hasTools: boolean) {
  if (isWorking) {
    return <Loader2 size={14} class="animate-spin text-primary" />;
  }

  return hasTools ? <Wrench size={14} /> : <Sparkles size={14} />;
}

/** Uninterrupted thoughts and tool calls folded into one expandable line. Collapsed by default; user can toggle. */
export function ActivityGroup({ items, active = false, threadId }: { items: GroupItem[]; active?: boolean; threadId?: string }) {
  const { live, current, peekItem, hasTools, failed, summary } = useMemo(() => {
    let cur: GroupItem | undefined;
    let tools = false;
    let err = false;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (!cur && isItemLive(it)) {
        cur = it;
      }

      if (it.kind === 'tool') {
        tools = true;
        if (it.state === 'error') {
          err = true;
        }
      }
    }

    return { live: !!cur, current: cur, peekItem: activityPeekItem(items), hasTools: tools, failed: err, summary: summarize(items) };
  }, [items]);
  const stayOpen = live || active;
  // While the computer is in use, the newest look stays in view even with the list closed.
  const latest = stayOpen ? [...items].reverse().find((i) => i.kind === 'tool' && !!i.image) : undefined;
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ top: false, bottom: false });
  const updateFade = () => {
    const el = listRef.current;
    if (!el) {
      return;
    }

    setFade({ top: el.scrollTop > 2, bottom: el.scrollHeight - el.scrollTop - el.clientHeight > 2 });
  };

  useEffect(() => {
    if (!open) {
      return;
    }

    const el = listRef.current;
    if (!el) {
      return;
    }

    if (stayOpen) {
      el.scrollTop = el.scrollHeight;
    }

    updateFade();
    const ro = new ResizeObserver(updateFade);
    ro.observe(el);

    return () => ro.disconnect();
  }, [open, items.length, stayOpen]);
  const thoughtSecs = useElapsed(current?.kind === 'thought' ? current.startedAt : undefined, current?.kind === 'thought' && current.streaming);
  const working = live || active;
  const liveThought = live && current?.kind === 'thought' ? current : undefined;
  const workingLabel = liveThought ? copy.chat.status.thinking : copy.chat.status.working;
  const rawThoughtLabel = working ? workingLabel : undefined;
  // A long tool call has no block until it is whole. While the model streams it, the draft is what the group is doing, so it takes the peek instead of the last finished action.
  const draft = active && threadId ? draftLabel(threadId) : null;
  const rawActionPeek = draft ?? (working && peekItem ? peekLabel(peekItem) : undefined);
  const liveThoughtLabel = useSettledText(rawThoughtLabel);
  const actionPeek = useSettledText(rawActionPeek);
  const liveThoughtMeta = liveThought && thoughtSecs >= 1 ? copy.common.seconds(thoughtSecs) : undefined;
  const peekWrapRef = useRef<HTMLSpanElement>(null);
  const prevPeekLeft = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = peekWrapRef.current;
    if (!el) {
      prevPeekLeft.current = null;

      return;
    }

    const nextLeft = el.getBoundingClientRect().left;
    const prev = prevPeekLeft.current;
    prevPeekLeft.current = nextLeft;
    if (prev === null) {
      return;
    }

    const dx = prev - nextLeft;
    if (Math.abs(dx) < 1) {
      return;
    }

    el.style.transition = 'none';
    el.style.transform = `translateX(${dx}px)`;
    void el.offsetWidth;
    el.style.transition = 'transform 240ms var(--ease)';
    el.style.transform = '';
  }, [liveThoughtLabel, actionPeek]);

  const groupEnter = useEnter(items[0].id);
  const summaryEnter = useEnter(items[0].id, 'ticker-in');

  return (
    <div class={groupEnter}>
      <button
        type="button"
        aria-expanded={open}
        class="activity-row group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => setOpen((isOpen) => !isOpen)}
      >
        <span class="activity-icon shrink-0 opacity-70">{groupIcon(working, hasTools)}</span>
        <span class="flex min-w-0 flex-1 items-baseline gap-2.5 overflow-hidden">
          {liveThoughtLabel ? (
            <>
              <span key={liveThoughtLabel} class="ticker-in shimmer shrink-0 truncate font-medium">
                {liveThoughtLabel}
              </span>
              {actionPeek && (
                <span ref={peekWrapRef} class="min-w-0 flex-1 overflow-hidden">
                  <span key={actionPeek} class="ticker-in block truncate text-muted-foreground/70">
                    {actionPeek}
                  </span>
                </span>
              )}
            </>
          ) : (
            <span key={summary} class={cn(summaryEnter, 'truncate')}>
              {summary}
            </span>
          )}
        </span>
        {liveThoughtMeta && <span class="shrink-0 text-xs tabular-nums text-muted-foreground/70">{liveThoughtMeta}</span>}
        {!working && failed && <TriangleAlert size={13} class="text-danger" />}
        <ChevronDown size={12} class={cn('shrink-0 transition-transform duration-300 ease-[var(--ease)]', !open && '-rotate-90')} />
      </button>
      {!open && latest?.kind === 'tool' && latest.image && <Screenshot src={latest.image} label={toolMeta(latest.name, latest.args).label} />}
      <Collapse open={open}>
        <div class="relative ml-[11px] mt-0.5 border-l">
          <div ref={listRef} onScroll={updateFade} class="activity-nested scroll-y flex max-h-96 flex-col pl-2">
            {items.map((it) => (it.kind === 'thought' ? <ThoughtBlock key={it.id} b={it} /> : <ToolCard key={it.id} b={it} threadId={threadId} />))}
          </div>
          {fade.top && <div class="pointer-events-none absolute inset-x-0 top-0 h-6 bg-gradient-to-b from-background to-transparent" />}
          {fade.bottom && <div class="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-background to-transparent" />}
        </div>
      </Collapse>
    </div>
  );
}
