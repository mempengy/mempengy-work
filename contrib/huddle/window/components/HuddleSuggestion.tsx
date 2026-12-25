import { PRESET_HATS, type Hat } from '../../common/hats';
import type { ApprovalSlotProps } from '../../../../src/renderer/src/chat-slots';
import { huddleHeading } from '../title';
import { MemberAvatar } from '../../../../src/renderer/src/actors/MemberAvatar';
import { colorOf } from '../../../../src/renderer/src/actors/colors';
import { ChevronDown } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { type Decision } from '../../../../src/shared/events';
import { decideThread } from '@/agent';
import { cn } from '@/lib/utils';
import { Button } from '../../../../src/renderer/src/components/ui/button';
import { Checkbox } from '../../../../src/renderer/src/components/ui/checkbox';
import { Input } from '../../../../src/renderer/src/components/ui/input';
import { Collapse } from '../../../../src/renderer/src/components/ui/motion';
import { personaName } from '../../../../src/renderer/src/state';
import { copy } from '../../../../src/themes/active';
import { usePaneThreadId } from '@/pane-context';
import { huddleClient } from '../client';
import { huddleCopy } from '../../copy';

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
  return picked.includes(id) ? picked.filter((other) => other !== id) : [...picked, id];
}

function ProposalHeader({ args, adding }: { args: Record<string, unknown>; adding: boolean }) {
  const [open, setOpen] = useState(false);
  const goal = typeof args.goal === 'string' ? args.goal : '';
  const { title, long: rest } = huddleHeading(goal, typeof args.title === 'string' ? args.title : undefined);

  return (
    <div class={cn('px-6 pt-5', !adding && 'pb-1')}>
      <div class="flex items-center gap-2 text-xs tracking-wide text-muted-foreground">
        <span>{huddleCopy.chatDialog.proposes(personaName(), adding)}</span>
        <span class="ml-auto flex items-center gap-1.5">
          <span class="size-1.5 animate-pulse rounded-full bg-primary" />
          {copy.chat.status.waitingForYou}
        </span>
      </div>
      {!adding && (
        <>
          <div role="heading" aria-level={3} class="mt-3 font-serif text-[21px] font-normal leading-snug tracking-normal">
            {title || huddleCopy.chatDialog.start}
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
                {open ? huddleCopy.chatDialog.hideBrief : huddleCopy.chatDialog.showBrief}
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}

interface HatListProps {
  hats: Hat[];
  picked: string[];
  isEditing: boolean;
  adding: boolean;
  firstTake: string[] | null;
  onToggle: (id: string) => void;
}

function HatList({ hats, picked, isEditing, adding, firstTake, onToggle }: HatListProps) {
  return (
    <div class="px-6 pt-2">
      {!adding && <div class="pb-1 pt-2 text-xs tracking-wide text-muted-foreground">{isEditing ? huddleCopy.chatDialog.pick : huddleCopy.chatDialog.who}</div>}
      <ul class="divide-y">
        {hats.map((hat) => (
          <li key={hat.id} class="flex items-start gap-3 py-2.5">
            {isEditing && (
              <Checkbox class="mt-2" aria-label={huddleCopy.chatDialog.include(hat.name)} checked={picked.includes(hat.id)} onChange={() => onToggle(hat.id)} />
            )}
            <MemberAvatar initials={hat.initials} color={colorOf(hat.color)} size={30} avatar={hat.avatar} />
            <div class="min-w-0 flex-1">
              <div class="text-sm font-medium">
                {hat.name}
                {firstTake && !firstTake.includes(hat.id) && (
                  <span class="ml-1.5 text-xs font-normal text-muted-foreground">{huddleCopy.chatDialog.onCall}</span>
                )}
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
        <div class="text-[13px] font-medium">{huddleCopy.chatDialog.cost(cost)}</div>
        <div class="mt-0.5 text-xs text-muted-foreground">{huddleCopy.chatDialog.nothingStarts}</div>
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
          message: `The user did not approve this ${adding ? 'addition' : huddleCopy.chatDialog.session} as proposed and asks for a change: ${text}\nRevise the proposal accordingly and propose it again (hatch or look up experts if needed). Do not start anything without the user's approval.`
        }
      ]);
    }
  };

  return (
    <div class="mx-6 mt-3 flex items-center gap-2">
      <Input
        value={note}
        placeholder={huddleCopy.chatDialog.tellPlaceholder(persona)}
        aria-label={huddleCopy.chatDialog.tell(persona)}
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

interface AddActionsProps {
  hatId: string;
  hatName: string | undefined;
  cost: number;
  onAdd: () => void;
  send: (decisions: Decision[]) => void;
}

/** Yes or no to one more expert. Saying no leaves the running Huddle as it is. */
function AddActions({ hatId, hatName, cost, onAdd, send }: AddActionsProps) {
  const decline = () =>
    send([
      {
        type: 'reject',
        message: `The user declined adding the expert ${hatName ?? hatId} (id ${hatId}). The Huddle session goes on with its current members. Do not propose this expert again unless the user asks.`
      }
    ]);

  return (
    <div class="flex flex-wrap items-center justify-end gap-1.5 px-6 pb-5 pt-4">
      <span class="mr-auto text-xs text-muted-foreground">{huddleCopy.chatDialog.cost(cost)}</span>
      <Button variant="ghost" size="sm" onClick={decline}>
        {huddleCopy.chatDialog.dontAdd}
      </Button>
      <Button size="sm" disabled={!hatName} onClick={onAdd}>
        {huddleCopy.chatDialog.add(hatName)}
      </Button>
    </div>
  );
}

interface StartActionsProps {
  isEditing: boolean;
  picked: string[];
  onToggleEditing: () => void;
  onStart: () => void;
  send: (decisions: Decision[]) => void;
}

function StartActions({ isEditing, picked, onToggleEditing, onStart, send }: StartActionsProps) {
  return (
    <div class="flex items-center gap-1.5 px-6 pb-5 pt-4">
      <Button
        variant="ghost"
        size="sm"
        class="-ml-2 text-muted-foreground"
        onClick={() => send([{ type: 'reject', message: `The user wants to continue without a huddle.` }])}
      >
        {huddleCopy.chatDialog.solo(personaName())}
      </Button>
      <span class="flex-1" />
      <Button variant="outline" size="sm" onClick={onToggleEditing}>
        {isEditing ? copy.common.done : huddleCopy.chatDialog.editHats}
      </Button>
      <Button size="sm" disabled={picked.length === 0} onClick={onStart}>
        {huddleCopy.chatDialog.startLower}
      </Button>
    </div>
  );
}

/** The experts to choose from: the presets, plus those hatched for this chat. */
function useKnownHats(chatId: string | undefined) {
  const [known, setKnown] = useState<Hat[]>(PRESET_HATS);
  useEffect(() => {
    void huddleClient.listHats(chatId).then(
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
  // The main chat's card has no thread id of its own: it is the chat of its pane.
  const paneThreadId = usePaneThreadId();
  const known = useKnownHats(threadId ?? paneThreadId ?? undefined);
  // Edit hats: tick and untick experts right on the card; Start then goes ahead with the chosen ones.
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<string[]>(hatIds);
  const toggle = (id: string) => setPicked((current) => toggleMember(current, id));
  const changed = picked.length !== hatIds.length || picked.some((id) => !hatIds.includes(id));
  const shown = editing ? known : picked.map((id) => known.find((hat) => hat.id === id)).filter((hat): hat is Hat => !!hat);
  const firstTake = Array.isArray(call.args.first_take) && call.args.first_take.length ? (call.args.first_take as string[]) : null;
  const send = (decisions: Decision[]) => void decideThread(threadId ?? paneThreadId, decisions);
  const adding = call.name !== 'huddle_start';
  const cost = Math.max(picked.length, 1) + 1;
  const start = () =>
    send([
      changed
        ? { type: 'edit', args: { ...call.args, hats: picked, first_take: firstTake ? firstTake.filter((id) => picked.includes(id)) : undefined } }
        : { type: 'approve' }
    ]);

  return (
    <div class="overflow-hidden rounded-2xl border bg-card">
      <ProposalHeader args={call.args} adding={adding} />
      <HatList hats={shown} picked={picked} isEditing={editing} adding={adding} firstTake={firstTake} onToggle={toggle} />
      {!adding && <CostMeter cost={cost} />}
      <ChangeRequest adding={adding} send={send} />
      {adding ? (
        <AddActions hatId={hatIds[0] ?? ''} hatName={shown[0]?.name} cost={cost} onAdd={start} send={send} />
      ) : (
        <StartActions isEditing={editing} picked={picked} onToggleEditing={() => setEditing(!editing)} onStart={start} send={send} />
      )}
    </div>
  );
}
