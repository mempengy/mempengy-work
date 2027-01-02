import { Check } from 'lucide-react';
import { useEffect, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { DEFAULT_PERSONA, PROFILE_LIMITS } from '@mempengy/shared/ipc';
import { restartOnboarding, type settings } from '@/state';
import { useSettingsScope } from '../../state/settings-scope';
import { Button } from '../ui/button';
import { Alert } from '../ui/alert';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { errText } from './shared';
import { copy } from '@mempengy/themes/active';

const TONES = [copy.settings.profile.tones.warm, copy.settings.profile.tones.direct, copy.settings.profile.tones.playful, copy.settings.profile.tones.formal];

type Profile = NonNullable<typeof settings.value>['profile'];

interface ProfileFields {
  draft: Profile;
  setDraft: (draft: Profile) => void;
  set: (key: keyof Profile) => (e: FormEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onKeyDown: (e: ReactKeyboardEvent) => void;
}

function PersonaSection({ draft, setDraft, set, onKeyDown }: ProfileFields) {
  return (
    <section className="grid gap-4">
      <h4 className="text-[13px] font-medium">{copy.settings.profile.persona}</h4>
      <label className="grid gap-1.5">
        <span className="text-xs text-muted-foreground">{copy.common.name}</span>
        <Input
          aria-label={copy.settings.profile.personaName}
          maxLength={PROFILE_LIMITS.name}
          placeholder={DEFAULT_PERSONA}
          value={draft.personaName}
          onChange={set('personaName')}
          onKeyDown={onKeyDown}
        />
      </label>
      <label className="grid gap-1.5">
        <span className="text-xs text-muted-foreground">{copy.settings.profile.tone}</span>
        <Textarea
          className="h-20"
          aria-label={copy.settings.profile.tone}
          maxLength={PROFILE_LIMITS.tone}
          placeholder={copy.settings.profile.toneExample}
          value={draft.tone}
          onChange={set('tone')}
          onKeyDown={onKeyDown}
        />
        <div className="flex flex-wrap gap-1.5">
          {TONES.map((tone) => (
            <button
              key={tone}
              type="button"
              className="rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              onClick={() => setDraft({ ...draft, tone })}
            >
              {tone}
            </button>
          ))}
        </div>
      </label>
    </section>
  );
}

function AboutSection({ draft, set, onKeyDown, isDirty, isBusy }: ProfileFields & { isDirty: boolean; isBusy: boolean }) {
  const { placeId } = useSettingsScope();

  return (
    <section className="grid gap-4">
      <h4 className="text-[13px] font-medium">{copy.settings.profile.about}</h4>
      <label className="grid gap-1.5">
        <span className="text-xs text-muted-foreground">{copy.common.name}</span>
        <Input
          aria-label={copy.settings.profile.yourName}
          maxLength={PROFILE_LIMITS.name}
          placeholder={copy.settings.profile.callYou}
          value={draft.userName}
          onChange={set('userName')}
          onKeyDown={onKeyDown}
        />
      </label>
      {!placeId && (
        <>
          {/* Closing Settings would drop unsaved edits, so they are saved or discarded first. */}
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            disabled={isDirty || isBusy}
            title={isDirty ? copy.settings.profile.saveFirst : undefined}
            onClick={() => void restartOnboarding()}
          >
            {copy.settings.profile.setupAgain}
          </Button>
          <p className="-mt-2.5 text-xs text-muted-foreground">{copy.settings.profile.setupDetail}</p>
        </>
      )}
    </section>
  );
}

interface ProfileSaveRowProps {
  isFlashing: boolean;
  isDirty: boolean;
  isBusy: boolean;
  onSave: () => void;
  onDiscard: () => void;
}

function ProfileSaveRow({ isFlashing, isDirty, isBusy, onSave, onDiscard }: ProfileSaveRowProps) {
  return (
    <div className="flex h-7 items-center gap-2">
      {isFlashing ? (
        <span className="flex items-center gap-1 text-xs text-success">
          <Check size={13} className="pop" />
          {copy.common.saved}
        </span>
      ) : (
        <>
          <Button size="sm" disabled={!isDirty || isBusy} onClick={onSave}>
            {isBusy ? copy.common.saving : copy.common.save}
          </Button>
          {isDirty && (
            <Button size="sm" variant="ghost" onClick={onDiscard}>
              {copy.common.discard}
            </Button>
          )}
          {isDirty && <span className="text-xs text-muted-foreground">{copy.common.saveKeys}</span>}
        </>
      )}
    </div>
  );
}

export function ProfileTab() {
  const { api, settings, saveSettings } = useSettingsScope();
  const current = settings.value!;
  const [saved, setSaved] = useState(current.profile);
  const [draft, setDraft] = useState(current.profile);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  const [err, setErr] = useState('');
  const dirty = draft.personaName !== saved.personaName || draft.tone !== saved.tone || draft.userName !== saved.userName;
  // Changed in another window: shown here too, unless there is unsaved typing to keep.
  useEffect(() => {
    if (!dirty) {
      setSaved(current.profile);
      setDraft(current.profile);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- only a change from outside matters; typing here must not re-run it
  }, [current.profile]);
  const set = (key: keyof typeof draft) => (e: FormEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft({ ...draft, [key]: e.currentTarget.value });
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const result = await saveSettings(api.profile.set(draft));
      if (!result) {
        return;
      }

      setSaved(result.profile);
      setDraft(result.profile);
      setFlash(true);
      setTimeout(() => setFlash(false), 1600);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const submitKey = (e: ReactKeyboardEvent) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && (e.preventDefault(), void save());

  const fields = { draft, setDraft, set, onKeyDown: submitKey };

  return (
    <div className="grid gap-7">
      {err && <Alert>{err}</Alert>}
      <PersonaSection {...fields} />
      <AboutSection {...fields} isDirty={dirty} isBusy={busy} />
      <ProfileSaveRow isFlashing={flash} isDirty={dirty} isBusy={busy} onSave={save} onDiscard={() => setDraft(saved)} />
      <p className="text-xs text-muted-foreground">{copy.settings.profile.toneNote}</p>
    </div>
  );
}
