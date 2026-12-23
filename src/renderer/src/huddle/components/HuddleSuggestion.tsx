import { MAX_MEMBERS, PRESET_HATS, type Hat } from '../../../../shared/huddle/hats';
import type { ApprovalSlotProps } from '../../chat-slots';
import { huddleHeading } from '../title';
import { MemberAvatar } from '../../actors/MemberAvatar';
import { colorOf } from '../../actors/colors';
import { ChevronDown } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { type Decision } from '../../../../shared/events';
import { decide, decideThread } from '@/agent';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import { Input } from '../../components/ui/input';
import { Collapse } from '../../components/ui/motion';
import { activeId, personaName } from '../../state';
import { copy } from '../../../../themes/active';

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

function proposedHatIds(call: { name: string; args: Record<string, unknown> }): string[] {
  if (call.name === 'huddle_start') {
    return Array.isArray(call.args.hats) ? (call.args.hats as string[]) : [];
  }

  return typeof call.args.hat === 'string' ? [call.args.hat] : [];
}

function toggleMember(picked: string[], id: string): string[] {
  if (picked.includes(id)) {
    return picked.filter((other) => other !== id);
  }

  return picked.length < MAX_MEMBERS ? [...picked, id] : picked;
}

function ProposalHeader({ args, adding }: { args: Record<string, unknown>; adding: boolean }) {
  const [open, setOpen] = useState(false);
  const goal = typeof args.goal === 'string' ? args.goal : '';
  const { title, long: rest } = huddleHeading(goal, typeof args.title === 'string' ? args.title : undefined);

  return (
    <div class="px-6 pb-1 pt-5">
      <div class="flex items-center gap-2 text-xs tracking-wide text-muted-foreground">
        <span>{copy.chat.huddle.proposes(personaName(), adding)}</span>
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
  );
}

interface HatListProps {
  hats: Hat[];
  picked: string[];
  isEditing: boolean;
  firstTake: string[] | null;
  onToggle: (id: string) => void;
}

function HatList({ hats, picked, isEditing, firstTake, onToggle }: HatListProps) {
  return (
    <div class="px-6 pt-2">
      <div class="pb-1 pt-2 text-xs tracking-wide text-muted-foreground">{isEditing ? copy.chat.huddle.pick(MAX_MEMBERS) : copy.chat.huddle.who}</div>
      <ul class="divide-y">
        {hats.map((hat) => (
          <li key={hat.id} class="flex items-start gap-3 py-2.5">
            {isEditing && (
              <Checkbox
                class="mt-2"
                aria-label={copy.chat.huddle.include(hat.name)}
                checked={picked.includes(hat.id)}
                disabled={!picked.includes(hat.id) && picked.length >= MAX_MEMBERS}
                onChange={() => onToggle(hat.id)}
              />
            )}
            <MemberAvatar initials={hat.initials} color={colorOf(hat.color)} size={30} avatar={hat.avatar} />
            <div class="min-w-0 flex-1">
              <div class="text-sm font-medium">
                {hat.name}
                {firstTake && !firstTake.includes(hat.id) && <span class="ml-1.5 text-xs font-normal text-muted-foreground">{copy.chat.huddle.onCall}</span>}
              </div>
              <div class="line-clamp-2 text-[13px] leading-snug text-muted-foreground" title={hat.short}>
                {hat.short}
              </div>
              {hat.hatched && <HatchedPrompt prompt={hat.prompt} />}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CostMeter({ cost }: { cost: number }) {
  return (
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
  );
}

/** A note back to the facilitator: the proposal is declined and it revises it. */
function ChangeRequest({ adding, send }: { adding: boolean; send: (decisions: Decision[]) => void }) {
  const persona = personaName();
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

  return (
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
  );
}

interface ProposalActionsProps {
  adding: boolean;
  isEditing: boolean;
  picked: string[];
  onToggleEditing: () => void;
  onStart: () => void;
  send: (decisions: Decision[]) => void;
}

function ProposalActions({ adding, isEditing, picked, onToggleEditing, onStart, send }: ProposalActionsProps) {
  return (
    <div class="flex items-center gap-1.5 px-6 pb-5 pt-4">
      <Button
        variant="ghost"
        size="sm"
        class="-ml-2 text-muted-foreground"
        onClick={() => send([{ type: 'reject', message: `The user wants to continue without a huddle.` }])}
      >
        {copy.chat.huddle.solo(personaName())}
      </Button>
      <span class="flex-1" />
      {!adding && (
        <Button variant="outline" size="sm" onClick={onToggleEditing}>
          {isEditing ? copy.common.done : copy.chat.huddle.editHats}
        </Button>
      )}
      <Button size="sm" disabled={picked.length === 0} onClick={onStart}>
        {adding ? copy.chat.huddle.addToLower : copy.chat.huddle.startLower}
      </Button>
    </div>
  );
}

/** The experts to choose from: the presets, plus those hatched for this chat. */
function useKnownHats(chatId: string | undefined) {
  const [known, setKnown] = useState<Hat[]>(PRESET_HATS);
  useEffect(() => {
    void api.hats.list(chatId).then(
      (hats) => Array.isArray(hats) && hats.length && setKnown(hats),
      () => undefined
    );
  }, [chatId]);

  return known;
}

/** A huddle the persona wants to start, or an expert it wants to add: it waits for the user's word. */
export function HuddleSuggestion({ threadId, call }: ApprovalSlotProps) {
  const hatIds = proposedHatIds(call);
  // Experts the facilitator hatched for this chat are not presets: they come from the chat.
  // The main chat's card has no thread id of its own: it is the open chat.
  const known = useKnownHats(threadId ?? activeId.value ?? undefined);
  // Edit hats: tick and untick experts right on the card; Start then goes ahead with the chosen ones.
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string[]>(hatIds);
  const toggle = (id: string) => setPicked((current) => toggleMember(current, id));
  const changed = picked.length !== hatIds.length || picked.some((id) => !hatIds.includes(id));
  const shown = editing ? known : picked.map((id) => known.find((hat) => hat.id === id)).filter((hat): hat is Hat => !!hat);
  const firstTake = Array.isArray(call.args.first_take) && call.args.first_take.length ? (call.args.first_take as string[]) : null;
  const send = (decisions: Decision[]) => void (threadId ? decideThread(threadId, decisions) : decide(decisions));
  const adding = call.name !== 'huddle_start';
  const start = () =>
    send([
      changed
        ? { type: 'edit', args: { ...call.args, hats: picked, first_take: firstTake ? firstTake.filter((id) => picked.includes(id)) : undefined } }
        : { type: 'approve' }
    ]);

  return (
    <div class="overflow-hidden rounded-2xl border bg-card">
      <ProposalHeader args={call.args} adding={adding} />
      <HatList hats={shown} picked={picked} isEditing={editing} firstTake={firstTake} onToggle={toggle} />
      <CostMeter cost={Math.max(picked.length, 1) + 1} />
      <ChangeRequest adding={adding} send={send} />
      <ProposalActions adding={adding} isEditing={editing} picked={picked} onToggleEditing={() => setEditing(!editing)} onStart={start} send={send} />
    </div>
  );
}
