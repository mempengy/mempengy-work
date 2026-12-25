import { useEffect, useState } from 'preact/hooks';
import { PRESET_HATS, UNLIMITED_BUDGET, type Hat } from '../../common/hats';
import type { HuddleTeam } from '../../common/types';
import { sendThreadMessage } from '../../../../src/renderer/src/agent';
import { huddleOf } from '../state';
import { colorOf } from '../../../../src/renderer/src/actors/colors';
import { materializeDraftThread, notice, personaName, selectThread } from '../../../../src/renderer/src/state';
import { huddleSettingsNow } from '../settings';
import { ipcErrorMessage } from '@/lib/errors';
import { Button } from '../../../../src/renderer/src/components/ui/button';
import { Modal } from '../../../../src/renderer/src/components/ui/dialog';
import { Input } from '../../../../src/renderer/src/components/ui/input';
import { Checkbox } from '../../../../src/renderer/src/components/ui/checkbox';
import { MemberAvatar } from '../../../../src/renderer/src/actors/MemberAvatar';
import { copy } from '../../../../src/themes/active';
import { formatBudget } from '../token-labels';
import { huddleClient } from '../client';
import { huddleCopy } from '../../copy';

export interface HuddleDialogStart {
  goal?: string;
  hatIds?: string[];
  /** Opened from the new-chat page: the chat is created first, then the huddle starts with the goal as its first message. */
  draft?: boolean;
}

/** Sends what the dialog is for. False when the new chat could not be made, so the dialog stays open. */
async function sendHuddle({ current, draft, threadId, goal, adding, picked }: Submission): Promise<boolean> {
  if (current) {
    for (const id of adding) {
      await huddleClient.add(threadId!, id);
    }
  } else if (draft) {
    // The chat is made first; the huddle and its goal follow in that chat.
    const thread = await materializeDraftThread();
    if (!thread) {
      return false;
    }

    await huddleClient.start(thread.id, goal, picked);
    await selectThread(thread.id);
    await sendThreadMessage(thread.id, goal);
  } else {
    await huddleClient.start(threadId!, goal, picked);
  }

  return true;
}

interface Submission {
  current: boolean;
  draft: boolean;
  threadId: string | null;
  goal: string;
  adding: string[];
  picked: string[];
}

/** The saved teams, and saving and deleting one. */
function useTeams() {
  const [teams, setTeams] = useState<HuddleTeam[]>([]);
  // A reply that is not a list leaves the dialog as it was, so a missing channel cannot break the render.
  const loadTeams = () =>
    void huddleClient.listTeams().then(
      (list) => setTeams(Array.isArray(list) ? list : []),
      () => setTeams([])
    );
  const saveTeam = async (name: string, hatIds: string[], onSaved: () => void) => {
    if (!name.trim() || !hatIds.length) {
      return;
    }

    try {
      const team = await huddleClient.saveTeam({ name: name.trim(), hatIds });
      onSaved();
      loadTeams();
      notice.value = huddleCopy.dialog.savedTeam(team.name);
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  const removeTeam = async (id: string) => {
    try {
      await huddleClient.removeTeam(id);
      loadTeams();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  return { teams, loadTeams, saveTeam, removeTeam };
}

/** The huddle that experts would be added to, with the ones already in it. None when the dialog starts a new one. */
function runningHuddle(draft: boolean, threadId: string | null) {
  const huddle = huddleOf(threadId);
  const current = !draft && huddle && huddle.status !== 'ended' ? huddle : null;
  const present = new Set((current?.members ?? []).filter((member) => member.status !== 'removed').map((member) => member.hatId));

  return { current, present };
}

/** A new huddle needs experts, a goal and a chat to run in. */
const hasStartInput = (picked: string[], goal: string, hasChat: boolean) => picked.length > 0 && goal.trim().length > 0 && hasChat;

/** What the user has typed and ticked, reset each time the dialog opens. */
function useDialogForm(open: boolean, threadId: string | null, start: HuddleDialogStart | undefined) {
  const [hats, setHats] = useState<Hat[]>(PRESET_HATS);
  const { teams, loadTeams, saveTeam, removeTeam } = useTeams();
  const [goal, setGoal] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [teamName, setTeamName] = useState('');
  useEffect(() => {
    if (!open) {
      return;
    }

    setGoal(start?.goal ?? '');
    setPicked(start?.hatIds ?? []);
    setTeamName('');
    void huddleClient.listHats(threadId ?? undefined).then(
      (list) => setHats(Array.isArray(list) && list.length ? list : PRESET_HATS),
      () => setHats(PRESET_HATS)
    );
    loadTeams();
    // Only when the dialog opens: the parent's changing props must not reset what the user is ticking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return {
    hats,
    teams,
    goal,
    setGoal,
    picked,
    setPicked,
    teamName,
    setTeamName,
    saveTeam: () => saveTeam(teamName, picked, () => setTeamName('')),
    removeTeam
  };
}

/** What the footer says: how many experts, what it costs and where the budget stops it. */
function costLine(total: number): string {
  const budget = huddleSettingsNow().budget;
  const limit = budget === UNLIMITED_BUDGET ? huddleCopy.dialog.noLimit : huddleCopy.dialog.stopsAt(formatBudget(budget));

  return huddleCopy.dialog.summary(total, total + 1, limit);
}

/**
 * Starts a huddle in a chat, or adds experts to the running one. Each card is one expert; the footer says what it will cost.
 * `start` is set when the approval card asks to change the hats (the dialog opens with those ticked and the goal filled in), or
 * when the new-chat page opens it (`draft`). A saved team fills the picks in one click; the picks can be saved as a new team.
 */
export function HuddleDialog({ open, threadId, start, onClose }: { open: boolean; threadId: string | null; start?: HuddleDialogStart; onClose: () => void }) {
  const { hats, teams, goal, setGoal, picked, setPicked, teamName, setTeamName, saveTeam, removeTeam } = useDialogForm(open, threadId, start);
  const [busy, setBusy] = useState(false);
  const draft = !!start?.draft;
  const { current, present } = runningHuddle(draft, threadId);

  const toggle = (id: string) => setPicked((ids) => (ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]));
  const adding = picked.filter((id) => !present.has(id));
  const total = current ? present.size + adding.length : picked.length;
  const canStart = current ? adding.length > 0 : hasStartInput(picked, goal, draft || !!threadId);

  const submit = async () => {
    if (!canStart || busy) {
      return;
    }

    setBusy(true);
    try {
      if (await sendHuddle({ current: !!current, draft, threadId, goal: goal.trim(), adding, picked })) {
        onClose();
      }
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(isOpen) => !isOpen && onClose()}
      title={current ? huddleCopy.chatDialog.addTo : huddleCopy.chatDialog.start}
      description={huddleCopy.dialog.intro(personaName())}
    >
      {!current && <GoalField goal={goal} onGoal={setGoal} />}
      {!current && teams.length > 0 && <TeamList teams={teams} onPick={setPicked} onRemove={(id) => void removeTeam(id)} />}
      <div class="mt-3 grid grid-cols-2 gap-2">
        {hats.map((hat) => (
          <HatOption key={hat.id} hat={hat} isPresent={present.has(hat.id)} isPicked={picked.includes(hat.id)} onToggle={() => toggle(hat.id)} />
        ))}
      </div>
      {!current && picked.length > 0 && <SaveTeamForm name={teamName} onName={setTeamName} onSave={() => void saveTeam()} />}
      <div class="mt-4 flex items-center gap-2">
        <span class="mr-auto text-xs text-muted-foreground">{costLine(total)}</span>
        <Button variant="ghost" onClick={onClose}>
          {copy.common.cancel}
        </Button>
        <Button disabled={!canStart || busy} onClick={() => void submit()}>
          {current ? huddleCopy.chatDialog.addTo : huddleCopy.chatDialog.start}
        </Button>
      </div>
    </Modal>
  );
}

function GoalField({ goal, onGoal }: { goal: string; onGoal: (goal: string) => void }) {
  return (
    <label class="mt-3 block text-sm">
      <span class="mb-1 block text-muted-foreground">{huddleCopy.dialog.goal}</span>
      <Input value={goal} placeholder={huddleCopy.dialog.goalHint} onInput={(e) => onGoal((e.currentTarget as HTMLInputElement).value)} />
    </label>
  );
}

function TeamList({ teams, onPick, onRemove }: { teams: HuddleTeam[]; onPick: (hatIds: string[]) => void; onRemove: (id: string) => void }) {
  return (
    <div class="mt-3">
      <div class="mb-1 text-xs text-muted-foreground">{huddleCopy.dialog.teams}</div>
      <div class="flex flex-wrap gap-1.5">
        {teams.map((team) => (
          <span key={team.id} class="inline-flex items-center rounded-full border text-xs">
            <button type="button" class="px-2.5 py-1 hover:bg-accent/60" onClick={() => onPick(team.hatIds)}>
              {team.name}
            </button>
            <button
              type="button"
              aria-label={huddleCopy.dialog.deleteTeam(team.name)}
              class="px-1.5 py-1 text-muted-foreground hover:text-foreground"
              onClick={() => onRemove(team.id)}
            >
              ×
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}

/** One expert's card. One already in the huddle shows ticked and cannot be unticked. */
function HatOption({ hat, isPresent, isPicked, onToggle }: { hat: Hat; isPresent: boolean; isPicked: boolean; onToggle: () => void }) {
  const on = isPresent || isPicked;

  return (
    <button
      type="button"
      disabled={isPresent}
      onClick={onToggle}
      aria-pressed={on}
      class="flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors hover:bg-accent/60 disabled:opacity-60"
      style={on ? { borderColor: colorOf(hat.color) } : undefined}
    >
      <MemberAvatar initials={hat.initials} color={colorOf(hat.color)} size={28} avatar={hat.avatar} />
      <span class="min-w-0 flex-1">
        <span class="block text-sm font-medium">
          {hat.name}
          {isPresent && <span class="ml-1 text-xs text-muted-foreground">{huddleCopy.dialog.inHuddle}</span>}
        </span>
        <span class="block truncate text-xs text-muted-foreground">{hat.short}</span>
      </span>
      <Checkbox checked={on} disabled tabIndex={-1} aria-hidden />
    </button>
  );
}

function SaveTeamForm({ name, onName, onSave }: { name: string; onName: (name: string) => void; onSave: () => void }) {
  return (
    <form
      class="mt-3 flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();

        return onSave();
      }}
    >
      <Input class="h-8 text-sm" value={name} placeholder={huddleCopy.dialog.saveAs} onInput={(e) => onName((e.currentTarget as HTMLInputElement).value)} />
      <Button variant="ghost" size="sm" type="submit" disabled={!name.trim()}>
        {huddleCopy.dialog.saveTeam}
      </Button>
    </form>
  );
}
