import { useEffect, useState } from 'preact/hooks';
import { DEFAULT_BUDGET_TOKENS, MAX_MEMBERS, PRESET_HATS, type Hat } from '../../../../shared/huddle/hats';
import type { HuddleTeam } from '../../../../shared/ipc';
import { api } from '../../api';
import { sendThreadMessage } from '../../agent';
import { huddle } from '../state';
import { colorOf } from '../hat-colors';
import { materializeDraftThread, notice, personaName, selectThread, settings } from '../../state';
import { ipcErrorMessage } from '@/lib/errors';
import { Button } from '../../components/ui/button';
import { Modal } from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Checkbox } from '../../components/ui/checkbox';
import { MemberAvatar } from './MemberAvatar';
import { copy } from '../../../../themes/active';

const budgetLabel = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`);

export interface HuddleDialogStart {
  goal?: string;
  hatIds?: string[];
  /** Opened from the new-chat page: the chat is created first, then the huddle starts with the goal as its first message. */
  draft?: boolean;
}

/**
 * Starts a huddle in a chat, or adds experts to the running one. Each card is one expert; the footer says what it will cost.
 * `start` is set when the approval card asks to change the hats (the dialog opens with those ticked and the goal filled in), or
 * when the new-chat page opens it (`draft`). A saved team fills the picks in one click; the picks can be saved as a new team.
 */
export function HuddleDialog({ open, threadId, start, onClose }: { open: boolean; threadId: string | null; start?: HuddleDialogStart; onClose: () => void }) {
  const [hats, setHats] = useState<Hat[]>(PRESET_HATS);
  const [teams, setTeams] = useState<HuddleTeam[]>([]);
  const [goal, setGoal] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [teamName, setTeamName] = useState('');
  const [busy, setBusy] = useState(false);
  const draft = !!start?.draft;
  const current = !draft && huddle.value && huddle.value.status !== 'ended' ? huddle.value : null;
  const present = new Set((current?.members ?? []).filter((m) => m.status !== 'removed').map((m) => m.hatId));

  // A reply that is not a list leaves the dialog as it was, so a missing channel cannot break the render.
  const loadTeams = () =>
    void api.teams.list().then(
      (list) => setTeams(Array.isArray(list) ? list : []),
      () => setTeams([])
    );
  useEffect(() => {
    if (!open) {
      return;
    }

    setGoal(start?.goal ?? '');
    setPicked(start?.hatIds ?? []);
    setTeamName('');
    void api.hats.list(threadId ?? undefined).then(
      (list) => setHats(Array.isArray(list) && list.length ? list : PRESET_HATS),
      () => setHats(PRESET_HATS)
    );
    loadTeams();
    // Only when the dialog opens: the parent's changing props must not reset what the user is ticking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const adding = picked.filter((id) => !present.has(id));
  const total = current ? present.size + adding.length : picked.length;
  const cost = total + 1;
  const canStart = current ? adding.length > 0 : picked.length > 0 && goal.trim().length > 0 && (draft || !!threadId);

  const saveTeam = async () => {
    if (!teamName.trim() || !picked.length) {
      return;
    }

    try {
      const t = await api.teams.save({ name: teamName.trim(), hatIds: picked });
      setTeamName('');
      loadTeams();
      notice.value = copy.huddle.dialog.savedTeam(t.name);
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  const removeTeam = async (id: string) => {
    try {
      await api.teams.remove(id);
      loadTeams();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  const submit = async () => {
    if (!canStart || busy) {
      return;
    }

    setBusy(true);
    try {
      if (current) {
        for (const id of adding) {
          await api.huddle.add(threadId!, id);
        }
      } else if (draft) {
        // The chat is made first; the huddle and its goal follow in that chat.
        const t = await materializeDraftThread();
        if (!t) {
          return;
        }

        await api.huddle.start(t.id, goal.trim(), picked);
        await selectThread(t.id);
        await sendThreadMessage(t.id, goal.trim());
      } else {
        await api.huddle.start(threadId!, goal.trim(), picked);
      }

      onClose();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={current ? copy.chat.huddle.addTo : copy.chat.huddle.start}
      description={copy.huddle.dialog.intro(personaName())}
    >
      {!current && (
        <label class="mt-3 block text-sm">
          <span class="mb-1 block text-muted-foreground">{copy.huddle.dialog.goal}</span>
          <Input value={goal} placeholder={copy.huddle.dialog.goalHint} onInput={(e) => setGoal((e.currentTarget as HTMLInputElement).value)} />
        </label>
      )}
      {!current && teams.length > 0 && (
        <div class="mt-3">
          <div class="mb-1 text-xs text-muted-foreground">{copy.huddle.dialog.teams}</div>
          <div class="flex flex-wrap gap-1.5">
            {teams.map((t) => (
              <span key={t.id} class="inline-flex items-center rounded-full border text-xs">
                <button type="button" class="px-2.5 py-1 hover:bg-accent/60" onClick={() => setPicked(t.hatIds)}>
                  {t.name}
                </button>
                <button
                  type="button"
                  aria-label={copy.huddle.dialog.deleteTeam(t.name)}
                  class="px-1.5 py-1 text-muted-foreground hover:text-foreground"
                  onClick={() => void removeTeam(t.id)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      <div class="mt-3 grid grid-cols-2 gap-2">
        {hats.map((h) => {
          const already = present.has(h.id);
          const on = already || picked.includes(h.id);

          return (
            <button
              key={h.id}
              type="button"
              disabled={already || (!on && total >= MAX_MEMBERS)}
              onClick={() => toggle(h.id)}
              aria-pressed={on}
              class="flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors hover:bg-accent/60 disabled:opacity-60"
              style={on ? { borderColor: colorOf(h.color) } : undefined}
            >
              <MemberAvatar initials={h.initials} color={colorOf(h.color)} size={28} avatar={h.avatar} />
              <span class="min-w-0 flex-1">
                <span class="block text-sm font-medium">
                  {h.name}
                  {already && <span class="ml-1 text-xs text-muted-foreground">{copy.huddle.dialog.inHuddle}</span>}
                </span>
                <span class="block truncate text-xs text-muted-foreground">{h.short}</span>
              </span>
              <Checkbox checked={on} disabled tabIndex={-1} aria-hidden />
            </button>
          );
        })}
      </div>
      {!current && picked.length > 0 && (
        <form
          class="mt-3 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();

            return void saveTeam();
          }}
        >
          <Input
            class="h-8 text-sm"
            value={teamName}
            placeholder={copy.huddle.dialog.saveAs}
            onInput={(e) => setTeamName((e.currentTarget as HTMLInputElement).value)}
          />
          <Button variant="ghost" size="sm" type="submit" disabled={!teamName.trim()}>
            {copy.huddle.dialog.saveTeam}
          </Button>
        </form>
      )}
      <div class="mt-4 flex items-center gap-2">
        <span class="mr-auto text-xs text-muted-foreground">
          {copy.huddle.dialog.summary(
            total,
            cost,
            settings.value?.huddleBudget === 0
              ? copy.huddle.dialog.noLimit
              : copy.huddle.dialog.stopsAt(budgetLabel(settings.value?.huddleBudget ?? DEFAULT_BUDGET_TOKENS))
          )}
        </span>
        <Button variant="ghost" onClick={onClose}>
          {copy.common.cancel}
        </Button>
        <Button disabled={!canStart || busy} onClick={() => void submit()}>
          {current ? copy.chat.huddle.addTo : copy.chat.huddle.start}
        </Button>
      </div>
    </Modal>
  );
}
