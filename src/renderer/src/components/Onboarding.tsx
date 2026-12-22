import * as D from '@radix-ui/react-dialog';
import { useEffect, useRef, useState } from 'preact/hooks';
import { PROFILE_LIMITS, type ProviderId, type PublicSettings } from '../../../shared/ipc';
import { api } from '@/api';
import { overlays } from '@/layout';
import { cn } from '@/lib/utils';
import { appMode, composerFocusTick, draftText, newThread, providerAuthStates, setDraftText, settings } from '@/state';
import { SUGGESTIONS } from './chat/EmptyChat';
import { OnboardingArt } from '../../../themes/active-visuals';
import type { OnboardingStep } from '../../../themes/visuals';
import { ProviderAuthPicker, Providers } from './settings/providers';
import { errText } from './settings/shared';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { DialogFrame, Modal } from './ui/dialog';
import { Input } from './ui/input';
import { copy } from '../../../themes/active';
import { formatModelRef } from '../../../shared/model-ref';

/** Offered up front; every other provider is behind "Other…". */
const FEATURED = ['anthropic', 'openai', 'google', 'openrouter', 'opencode-go'];
const STEPS: OnboardingStep[] = ['hello', 'model', 'ready'];
const PRIMARY = 'h-10 px-5';
const QUIET = 'h-10 px-3.5';

/** What is connected: each stored key and each usable model. */
const connections = (s: PublicSettings) => [...Object.keys(s.keys).filter((id) => s.keys[id]), ...s.models.map(formatModelRef)];

/** The first-launch dialog: a name, a model, a first thing to do. Every step can be skipped. */
export function Onboarding() {
  const s = settings.value!;
  const persona = s.profile.personaName;
  const [step, setStep] = useState<OnboardingStep>('hello');
  const [name, setName] = useState(s.profile.userName);
  // With a model already connected (a replay), nothing is preselected: the step is only for adding another.
  const [provider, setProvider] = useState<ProviderId | null>(s.models.length > 0 || !s.encryptionAvailable ? null : 'anthropic');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [others, setOthers] = useState(false);

  // The native browser view would otherwise paint over the dialog.
  useEffect(() => {
    overlays.value++;

    return () => void overlays.value--;
  }, []);

  // autoFocus only works on page load, and the composer may have focus by the time the dialog opens.
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (step !== 'hello' || others) {
      return;
    }

    const raf = requestAnimationFrame(() => nameInput.current?.focus());

    return () => cancelAnimationFrame(raf);
  }, [step, others]);

  const user = s.profile.userName;
  const hasModel = s.models.length > 0;
  const featured = s.providers.filter((p) => FEATURED.includes(p.id));
  const chosen = featured.find((p) => p.id === provider);
  const chosenAuthState = chosen ? providerAuthStates.value[chosen.id] : undefined;

  useEffect(() => {
    if (step === 'model' && chosenAuthState?.status === 'authorized') {
      setStep('ready');
    }
  }, [step, chosenAuthState?.status]);

  const run = async (work: () => Promise<void>) => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const finish = () =>
    run(async () => {
      settings.value = await api.settings.finishOnboarding();
      composerFocusTick.value++;
    });

  const saveName = () =>
    run(async () => {
      if (name.trim() !== s.profile.userName) {
        settings.value = await api.profile.set({ userName: name });
      }

      setStep('model');
    });

  // Onboarding steps aside while the full provider list is up, and moves on only if something was added there.
  const before = useRef(new Set<string>());
  const openOthers = () => {
    before.current = new Set(connections(s));
    setError('');
    setOthers(true);
  };

  const closeOthers = () => {
    setOthers(false);
    if (connections(settings.value!).some((c) => !before.current.has(c))) {
      setStep('ready');
    }
  };

  const start = async (text: string) => {
    await finish();
    await newThread();
    // Never over something already typed there.
    if (!draftText.value.trim()) {
      setDraftText(text);
    }

    composerFocusTick.value++;
  };

  const pick = (id: ProviderId) => {
    setProvider(id);
    setError('');
  };

  const submit = (e: Event) => {
    e.preventDefault();
    if (step === 'hello') {
      void saveName();
    } else if (step === 'model' && !chosen) {
      setStep('ready');
    } else if (step === 'ready') {
      void finish();
    }
  };

  const heading = step === 'hello' ? copy.onboarding.welcome : step === 'model' ? copy.onboarding.nice(user) : copy.onboarding.ready(user);
  const body =
    step === 'hello'
      ? copy.onboarding.intro(persona)
      : step === 'model'
        ? hasModel
          ? copy.onboarding.haveModel
          : copy.onboarding.needModel
        : hasModel
          ? copy.onboarding.start
          : copy.onboarding.lookAround;

  return (
    <>
      <Modal open={others} onOpenChange={(open) => !open && closeOthers()} title={copy.onboarding.providers} description={copy.onboarding.providersHint}>
        <Providers />
      </Modal>
      <D.Root open={!others} onOpenChange={(open) => !open && void finish()}>
        <DialogFrame class="w-[520px]" onInteractOutside={(e) => e.preventDefault()}>
          <form class="flex min-h-0 flex-col overflow-y-auto" onSubmit={submit}>
            <OnboardingArt step={step} name={persona} />
            <div class="px-8 py-6">
              <D.Title style={{ fontFamily: 'var(--font-brand)' }} class="text-center text-[26px] font-medium leading-tight">
                {heading}
              </D.Title>
              <D.Description class="mx-auto mt-2 max-w-sm text-center text-sm leading-relaxed text-muted-foreground">{body}</D.Description>

              {step === 'hello' && (
                <label class="mt-5 grid gap-1.5">
                  <span class="text-[13px] font-semibold">{copy.onboarding.callYou}</span>
                  <Input
                    ref={nameInput}
                    class="h-11 text-sm"
                    maxLength={PROFILE_LIMITS.name}
                    placeholder={copy.onboarding.callYouExample}
                    value={name}
                    onInput={(e) => setName(e.currentTarget.value)}
                  />
                </label>
              )}

              {step === 'model' && (
                <>
                  {!s.encryptionAvailable && <p class="mt-4 text-center text-xs text-danger">{copy.onboarding.noStorage}</p>}
                  <div class="mt-5 grid grid-cols-3 gap-2">
                    {featured.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        aria-pressed={p.id === provider}
                        disabled={busy || !s.encryptionAvailable}
                        class={cn(
                          'press h-12 rounded-lg border text-[13px] font-semibold transition-colors disabled:opacity-40',
                          p.id === provider ? 'border-primary! bg-primary/[0.07]' : 'bg-card hover:bg-accent'
                        )}
                        onClick={() => pick(p.id)}
                      >
                        {p.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={busy}
                      class="press h-12 rounded-lg border bg-card text-[13px] font-semibold hover:bg-accent"
                      onClick={openOthers}
                    >
                      {copy.onboarding.other}
                    </button>
                  </div>
                  {chosen && (
                    <div class="mt-3 rounded-lg border bg-card p-3">
                      <ProviderAuthPicker provider={chosen} autoFocusKey onConnected={() => setStep('ready')} />
                    </div>
                  )}
                </>
              )}

              {step === 'ready' && (
                <div class="mt-5 grid gap-2">
                  {SUGGESTIONS[appMode.value].map((x) => (
                    <button
                      key={x.label}
                      type="button"
                      class="press grid gap-0.5 rounded-lg border bg-card px-3.5 py-3 text-left hover:bg-accent"
                      onClick={() => void start(x.text)}
                    >
                      <span class="text-sm font-semibold">{x.label}</span>
                      <span class="text-xs text-muted-foreground">{x.hint}</span>
                    </button>
                  ))}
                </div>
              )}

              {error && <Alert>{error}</Alert>}

              <div class="mt-6 flex items-center justify-between">
                <div role="img" aria-label={copy.onboarding.step(STEPS.indexOf(step) + 1, STEPS.length)} class="flex gap-1.5">
                  {STEPS.map((x) => (
                    <span key={x} class={cn('h-1.5 rounded-full', x === step ? 'w-5 bg-primary' : 'w-1.5 bg-foreground/15')} />
                  ))}
                </div>
                <div class="flex gap-1">
                  {step === 'hello' && (
                    <>
                      <Button type="button" variant="ghost" class={QUIET} disabled={busy} onClick={() => setStep('model')}>
                        {copy.common.skip}
                      </Button>
                      <Button type="submit" class={PRIMARY} disabled={busy}>
                        {copy.common.continue}
                      </Button>
                    </>
                  )}
                  {step === 'model' && (
                    <>
                      {!(hasModel && !chosen) && (
                        <Button
                          type="button"
                          variant="ghost"
                          class={QUIET}
                          disabled={busy}
                          onClick={() => {
                            setError('');

                            return setStep('ready');
                          }}
                        >
                          {hasModel ? copy.common.skip : copy.onboarding.later}
                        </Button>
                      )}
                      {!chosen && (
                        <Button type="submit" class={PRIMARY} disabled={busy || !hasModel}>
                          {busy ? copy.common.checking : copy.common.continue}
                        </Button>
                      )}
                    </>
                  )}
                  {step === 'ready' && (
                    <Button type="submit" class={PRIMARY} disabled={busy}>
                      {copy.onboarding.finish}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </form>
        </DialogFrame>
      </D.Root>
    </>
  );
}
