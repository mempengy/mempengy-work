import * as RadixDialog from '@radix-ui/react-dialog';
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
const connections = (publicSettings: PublicSettings) => [
  ...Object.keys(publicSettings.keys).filter((id) => publicSettings.keys[id]),
  ...publicSettings.models.map(formatModelRef)
];

function stepHeading(step: OnboardingStep, user: string): string {
  if (step === 'hello') {
    return copy.onboarding.welcome;
  }

  return step === 'model' ? copy.onboarding.nice(user) : copy.onboarding.ready(user);
}

function stepBody(step: OnboardingStep, persona: string, hasModel: boolean): string {
  if (step === 'hello') {
    return copy.onboarding.intro(persona);
  }

  if (step === 'model') {
    return hasModel ? copy.onboarding.haveModel : copy.onboarding.needModel;
  }

  return hasModel ? copy.onboarding.start : copy.onboarding.lookAround;
}

/** The first-launch dialog: a name, a model, a first thing to do. Every step can be skipped. */
export function Onboarding() {
  const current = settings.value!;
  const persona = current.profile.personaName;
  const [step, setStep] = useState<OnboardingStep>('hello');
  const [name, setName] = useState(current.profile.userName);
  // With a model already connected (a replay), nothing is preselected: the step is only for adding another.
  const [provider, setProvider] = useState<ProviderId | null>(current.models.length > 0 || !current.encryptionAvailable ? null : 'anthropic');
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

  const user = current.profile.userName;
  const hasModel = current.models.length > 0;
  const featured = current.providers.filter((provider) => FEATURED.includes(provider.id));
  const chosen = featured.find((entry) => entry.id === provider);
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
      if (name.trim() !== current.profile.userName) {
        settings.value = await api.profile.set({ userName: name });
      }

      setStep('model');
    });

  // Onboarding steps aside while the full provider list is up, and moves on only if something was added there.
  const before = useRef(new Set<string>());
  const openOthers = () => {
    before.current = new Set(connections(current));
    setError('');
    setOthers(true);
  };

  const closeOthers = () => {
    setOthers(false);
    if (connections(settings.value!).some((connection) => !before.current.has(connection))) {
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

  const heading = stepHeading(step, user);
  const body = stepBody(step, persona, hasModel);

  return (
    <>
      <Modal open={others} onOpenChange={(open) => !open && closeOthers()} title={copy.onboarding.providers} description={copy.onboarding.providersHint}>
        <Providers />
      </Modal>
      <RadixDialog.Root open={!others} onOpenChange={(open) => !open && void finish()}>
        <DialogFrame class="w-[520px]" onInteractOutside={(e) => e.preventDefault()}>
          <form class="flex min-h-0 flex-col overflow-y-auto" onSubmit={submit}>
            <OnboardingArt step={step} name={persona} />
            <div class="px-8 py-6">
              <RadixDialog.Title style={{ fontFamily: 'var(--font-brand)' }} class="text-center text-[26px] font-medium leading-tight">
                {heading}
              </RadixDialog.Title>
              <RadixDialog.Description class="mx-auto mt-2 max-w-sm text-center text-sm leading-relaxed text-muted-foreground">{body}</RadixDialog.Description>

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
                  {!current.encryptionAvailable && <p class="mt-4 text-center text-xs text-danger">{copy.onboarding.noStorage}</p>}
                  <div class="mt-5 grid grid-cols-3 gap-2">
                    {featured.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        aria-pressed={entry.id === provider}
                        disabled={busy || !current.encryptionAvailable}
                        class={cn(
                          'press h-12 rounded-lg border text-[13px] font-semibold transition-colors disabled:opacity-40',
                          entry.id === provider ? 'border-primary! bg-primary/[0.07]' : 'bg-card hover:bg-accent'
                        )}
                        onClick={() => pick(entry.id)}
                      >
                        {entry.label}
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
                  {SUGGESTIONS[appMode.value].map((suggestion) => (
                    <button
                      key={suggestion.label}
                      type="button"
                      class="press grid gap-0.5 rounded-lg border bg-card px-3.5 py-3 text-left hover:bg-accent"
                      onClick={() => void start(suggestion.text)}
                    >
                      <span class="text-sm font-semibold">{suggestion.label}</span>
                      <span class="text-xs text-muted-foreground">{suggestion.hint}</span>
                    </button>
                  ))}
                </div>
              )}

              {error && <Alert>{error}</Alert>}

              <div class="mt-6 flex items-center justify-between">
                <div role="img" aria-label={copy.onboarding.step(STEPS.indexOf(step) + 1, STEPS.length)} class="flex gap-1.5">
                  {STEPS.map((onboardingStep) => (
                    <span key={onboardingStep} class={cn('h-1.5 rounded-full', onboardingStep === step ? 'w-5 bg-primary' : 'w-1.5 bg-foreground/15')} />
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
      </RadixDialog.Root>
    </>
  );
}
