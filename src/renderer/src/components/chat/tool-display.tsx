import { PanelRight, Square, TriangleAlert, Users } from 'lucide-preact';
import { useContext, useMemo, useState } from 'preact/hooks';
import { stateOf } from '@/agent';
import { settings } from '@/state';
import { modelLabel } from '../../../../shared/model-ref';
import { isShellTool } from '@/tool-kinds';
import type { Block } from '../../../../shared/transcript';
import type { ChecksResult } from '../../../../shared/events';
import { openTab, layoutOf } from '@/tabs';
import { setPane } from '@/layout';
import { cn } from '@/lib/utils';
import type { ArtifactKind } from '../../../../shared/artifact-kinds';
import { featureArtifactType } from '@/contrib-host/artifact-types';
import { A2UILinkCard } from '../A2UILinkCard';
import { HtmlLinkCard } from '../HtmlLinkCard';
import { Collapse } from '../ui/motion';
import { useCanAnimate } from './enter';
import { useRememberedOpen } from './open-rows';
import { CardedShots } from './carded-shots';
import { FeatureToolView } from './FeatureToolView';
import { AddedConnectorCard } from './AddedConnectorCard';
import { copy } from '../../../../themes/active';
import { toolMeta, toolInput } from './tool-words';
import { toolMs } from '@/groups';
import { ElapsedTime, StepTime } from './ElapsedTime';
import { RowArrow } from './RowArrow';
import { StepSpinner } from './StepSpinner';
import { SLOW_STEP_SECONDS } from './step-time';
import { usePaneId, usePaneThreadId } from '@/pane-context';

/** Long output is cut: a shell's from the start (the end is what matters), anything else from the end. */
function clipOutput(output: string, isShell: boolean): string {
  if (output.length <= 2000) {
    return output;
  }

  return isShell ? copy.chat.output.earlierHidden + output.slice(-4000) : output.slice(0, 2000) + copy.chat.output.truncated;
}

/** What a computer tool saw, small; a click makes it larger. */
export function Screenshot({ src, label }: { src: string; label: string }) {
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

const HELPER_KINDS = ['builder', 'explorer', 'reviewer', 'researcher'] as const;

const helperKind = (type: unknown) => HELPER_KINDS.find((kind) => kind === type) ?? 'other';

/** A delegation's line, and the whole brief it was cut from. A brief can run to many lines: its first one names the task. */
function describeDelegation(args: Record<string, unknown>, isRunning: boolean) {
  const description = String(args.description ?? '');
  const words = copy.chat.subagent[helperKind(args.subagent_type)];

  return { description, line: copy.chat.subagent.line(isRunning ? words.doing : words.done, description.trim().split('\n')[0]) };
}

/** How the project's checks went after a delegated edit. */
function ChecksNote({ checks }: { checks?: ChecksResult }) {
  if (!checks) {
    return null;
  }

  return (
    <span class={cn('shrink-0', checks.state === 'failed' ? 'text-danger' : 'opacity-70')} title={checks.summary}>
      · {copy.chat.subagent.checks[checks.state]}
    </span>
  );
}

/** A delegation to a sub-agent: one line in the conversation. Clicking it opens what the sub-agent did, in the right pane. */
export function DelegationRow({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId?: string }) {
  const running = b.state === 'running' || b.state === 'waiting';
  const paneThreadId = usePaneThreadId();
  const paneId = usePaneId();
  const thread = threadId ?? paneThreadId;
  const canOpen = !threadId || threadId === paneThreadId;
  const open = () => {
    if (!thread) {
      return;
    }

    openTab(thread, { kind: 'trace', id: b.callId });
    setPane(thread, true);
  };

  const on = !!thread && layoutOf(thread, paneId).active === `trace:${b.callId}`;
  const sub = stateOf(thread).subs?.[b.callId];
  const model = sub?.model;
  const { description, line } = describeDelegation(b.args, running);
  const canAnimate = useCanAnimate(b.id);

  return (
    <div class={canAnimate ? 'enter' : ''}>
      <button
        class={cn(
          'activity-row group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left transition-colors hover:text-foreground',
          on ? 'text-foreground' : 'text-muted-foreground'
        )}
        title={description || undefined}
        disabled={!canOpen}
        onClick={open}
      >
        <span class="activity-icon shrink-0 opacity-70">
          <Users size={14} />
        </span>
        <span class="min-w-0 truncate">{line}</span>
        <ChecksNote checks={sub?.checks} />
        {/* Outside the cut-off part: the model is the last thing to lose when the task is long. */}
        <span class="min-w-16 max-w-40 truncate opacity-70">{model ? `· ${modelLabel(settings.value?.models ?? [], model)}` : ''}</span>
        <span class="flex-1" />
        <CallState state={b.state} />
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

interface ToolCardProps {
  b: Extract<Block, { kind: 'tool' }>;
  threadId?: string;
  /** Its row was on screen while the call was written, so it does not enter again. */
  isTakingOver?: boolean;
}

export function ToolCard({ b, threadId, isTakingOver }: ToolCardProps) {
  if (b.name === 'task') {
    return <DelegationRow b={b} threadId={threadId} />;
  }

  return <ToolRow b={b} threadId={threadId} isTakingOver={isTakingOver} />;
}

type ToolBlock = Extract<Block, { kind: 'tool' }>;

/** What went in and what came out, ready to show. */
function useToolBody(block: ToolBlock) {
  const input = useMemo(() => toolInput(block.name, block.args), [block.name, block.args]);
  const shell = isShellTool(block.name);
  // A command's end is what matters (the error, the summary), so a long output keeps its tail; anything else keeps its start.
  const output = useMemo(() => {
    if (!block.output) {
      return '';
    }

    let raw = clipOutput(block.output, shell);
    if (shell && input && raw.startsWith(`$ ${input}\n`)) {
      raw = raw.slice(input.length + 3);
    }

    return raw;
  }, [block.output, shell, input]);

  return { input, output, shell };
}

/** A link card of a kind whose feature draws it. */
function LinkCardOf({ kind, id, title }: { kind: ArtifactKind; id: number; title?: string }) {
  const LinkCard = featureArtifactType(kind)?.LinkCard;

  return LinkCard ? <LinkCard id={id} title={title} className="mt-1.5" /> : null;
}

/** A link to the flow, visual or mockup the call made. */
function ArtifactCards({ b }: { b: ToolBlock }) {
  const { flowCard, a2uiCard, htmlCard } = useMemo(
    () => ({
      flowCard: parseArtifactCard(b, FLOW_TOOLS),
      a2uiCard: parseArtifactCard(b, A2UI_TOOLS),
      htmlCard: parseArtifactCard(b, HTML_TOOLS)
    }),
    // oxlint-disable-next-line react/exhaustive-deps -- keyed on the fields the cards are parsed from, not on the block object
    [b.name, b.state, b.output, b.args.title]
  );

  return (
    <>
      {flowCard && <LinkCardOf kind="flow" id={flowCard.id} title={flowCard.title} />}
      {a2uiCard && <A2UILinkCard a2uiId={a2uiCard.id} title={a2uiCard.title} className="mt-1.5" />}
      {htmlCard && <HtmlLinkCard htmlId={htmlCard.id} title={htmlCard.title} className="mt-1.5" />}
    </>
  );
}

/** Marks a call that is not simply done, which is what a row without a mark is. */
function CallState({ state }: { state: ToolBlock['state'] }) {
  return (
    <>
      {state === 'error' && <TriangleAlert size={13} role="img" aria-label={copy.common.failed} class="shrink-0 text-danger" />}
      {state === 'stopped' && <Square size={11} role="img" aria-label={copy.common.stopped} class="shrink-0 opacity-60" />}
      {state === 'running' && <StepSpinner />}
      {state === 'waiting' && <span class="ring-attn size-2 rounded-full bg-warning" />}
    </>
  );
}

/** How long a slow call has run, or took. */
function CallTime({ b }: { b: ToolBlock }) {
  if (b.state === 'running' && !b.wait) {
    return <ElapsedTime startedAt={b.startedAt} from={SLOW_STEP_SECONDS} />;
  }

  const ms = toolMs(b) ?? 0;

  return ms >= SLOW_STEP_SECONDS * 1000 ? <StepTime ms={ms} /> : null;
}

function CallBody({ input, output, isShell }: { input: string; output: string; isShell: boolean }) {
  if (isShell) {
    return (
      <div class="ml-[11px] mt-1.5 select-text overflow-auto rounded-md border border-highlight/10 bg-terminal px-3.5 py-2.5 font-mono text-xs leading-5 text-terminal-foreground shadow-card">
        {input && (
          <pre class="whitespace-pre-wrap text-terminal-strong">
            <span class="select-none text-terminal-prompt">$ </span>
            {input}
          </pre>
        )}
        {output && <pre class="mt-1.5 whitespace-pre-wrap text-terminal-muted">{output}</pre>}
      </div>
    );
  }

  return (
    <div class="ml-[11px] mt-0.5 flex select-text flex-col gap-2 overflow-auto border-l pl-3 font-mono text-xs text-muted-foreground">
      {input && <pre class="whitespace-pre-wrap">{input}</pre>}
      {output && <pre class="whitespace-pre-wrap border-t border-dashed pt-2">{output}</pre>}
    </div>
  );
}

function ToolRow({ b, threadId, isTakingOver = false }: ToolCardProps) {
  const paneThreadId = usePaneThreadId();
  const running = b.state === 'running' || b.state === 'waiting';
  const meta = useMemo(() => toolMeta(b.name, b.args, running), [b.name, b.args, running]);
  const [open, toggleOpen] = useRememberedOpen(`tool:${b.callId}`);
  const { input, output, shell } = useToolBody(b);
  const hasBody = !!(input || output);
  const canAnimate = useCanAnimate(b.id);
  const [isEntering] = useState(canAnimate && !isTakingOver);
  const cardedShots = useContext(CardedShots);

  return (
    <div class={cn(isEntering && 'enter', b.sub && 'ml-5')}>
      <button
        class="activity-row group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-muted-foreground transition-colors hover:text-foreground"
        aria-expanded={hasBody ? open : undefined}
        onClick={() => hasBody && toggleOpen()}
      >
        <span class="activity-icon shrink-0 opacity-70">{meta.icon}</span>
        <span class="min-w-0 flex-1 truncate">{meta.label}</span>
        <CallTime b={b} />
        <CallState state={b.state} />
        {hasBody ? <RowArrow open={open} /> : <span class="w-3 shrink-0" />}
      </button>
      <ArtifactCards b={b} />
      <AddedConnectorCard b={b} />
      <FeatureToolView b={b} threadId={threadId ?? paneThreadId} />
      {b.image && !cardedShots.has(b.id) && <Screenshot src={b.image} label={meta.label} />}
      <Collapse open={open && hasBody} shouldUnmountClosed>
        <CallBody input={input} output={output} isShell={shell} />
      </Collapse>
    </div>
  );
}
