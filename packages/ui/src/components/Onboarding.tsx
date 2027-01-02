import * as RadixDialog from '@radix-ui/react-dialog';
import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { PROFILE_LIMITS, type ProviderId, type PublicSettings } from '@mempengy/shared/ipc';
import { apiAtPlace, currentPlace } from '@/api';
import { places } from '@/state/library';
import { webSession } from '../transport/web-session';
import { overlays } from '@/layout';
import { cn } from '@/lib/utils';
import { appMode, composerFocusTick, draftText, newThread, providerAuthStates, setDraftText, settings } from '@/state';
import { SUGGESTIONS } from './chat/EmptyChat';
import { OnboardingArt } from '@mempengy/themes/active-visuals';
import type { OnboardingStep } from '@mempengy/themes/visuals';
import { ProviderAuthPicker } from './settings/provider-auth';
import { Providers } from './settings/providers';
import { errText } from './settings/shared';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { DialogFrame, Modal } from './ui/dialog';
import { Input } from './ui/input';
import { copy } from '@mempengy/themes/active';
import { formatModelRef } from '@mempengy/shared/model-ref';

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

const featuredProviders = () => settings.value!.providers.filter((provider) => FEATURED.includes(provider.id));

function HelloStep({ inputRef, name, onName }: { inputRef: RefObject<HTMLInputElement | null>; name: string; onName: (name: string) => void }) {
  return (
    <label className="mt-5 grid gap-1.5">
      <span className="text-[13px] font-semibold">{copy.onboarding.callYou}</span>
      <Input
        ref={inputRef}
        className="h-11 text-sm"
        maxLength={PROFILE_LIMITS.name}
        placeholder={copy.onboarding.callYouExample}
        value={name}
        onChange={(e) => onName(e.currentTarget.value)}
      />
    </label>
  );
}

interface ModelStepProps {
  provider: ProviderId | null;
  isBusy: boolean;
  onPick: (provider: ProviderId) => void;
  onOthers: () => void;
  onConnected: () => void;
}

function ModelStep({ provider, isBusy, onPick, onOthers, onConnected }: ModelStepProps) {
  const isStorable = settings.value!.encryptionAvailable;
  const featured = featuredProviders();
  const chosen = featured.find((entry) => entry.id === provider);

  return (
    <>
      {!isStorable && <p className="mt-4 text-center text-xs text-danger">{copy.onboarding.noStorage}</p>}
      <div className="mt-5 grid grid-cols-3 gap-2">
        {featured.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={entry.id === provider}
            disabled={isBusy || !isStorable}
            className={cn(
              'press h-12 rounded-lg border text-[13px] font-semibold transition-colors disabled:opacity-40',
              entry.id === provider ? 'border-primary! bg-primary/[0.07]' : 'bg-card hover:bg-accent'
            )}
            onClick={() => onPick(entry.id)}
          >
            {entry.label}
          </button>
        ))}
        <button type="button" disabled={isBusy} className="press h-12 rounded-lg border bg-card text-[13px] font-semibold hover:bg-accent" onClick={onOthers}>
          {copy.onboarding.other}
        </button>
      </div>
      {chosen && (
        <div className="mt-3 rounded-lg border bg-card p-3">
          <ProviderAuthPicker provider={chosen} autoFocusKey onConnected={onConnected} />
        </div>
      )}
    </>
  );
}

function ReadyStep({ onStart }: { onStart: (text: string) => void }) {
  return (
    <div className="mt-5 grid gap-2">
      {SUGGESTIONS[appMode.value].map((suggestion) => (
        <button
          key={suggestion.label}
          type="button"
          className="press grid gap-0.5 rounded-lg border bg-card px-3.5 py-3 text-left hover:bg-accent"
          onClick={() => onStart(suggestion.text)}
        >
          <span className="text-sm font-semibold">{suggestion.label}</span>
          <span className="text-xs text-muted-foreground">{suggestion.hint}</span>
        </button>
      ))}
    </div>
  );
}

interface FooterProps {
  step: OnboardingStep;
  isBusy: boolean;
  hasModel: boolean;
  hasChosen: boolean;
  onSkipName: () => void;
  onSkipModel: () => void;
}

function StepButtons({ step, isBusy, hasModel, hasChosen, onSkipName, onSkipModel }: FooterProps) {
  if (step === 'ready') {
    return (
      <Button type="submit" className={PRIMARY} disabled={isBusy}>
        {copy.onboarding.finish}
      </Button>
    );
  }

  if (step === 'hello') {
    return (
      <>
        <Button type="button" variant="ghost" className={QUIET} disabled={isBusy} onClick={onSkipName}>
          {copy.common.skip}
        </Button>
        <Button type="submit" className={PRIMARY} disabled={isBusy}>
          {copy.common.continue}
        </Button>
      </>
    );
  }

  return (
    <>
      {!(hasModel && !hasChosen) && (
        <Button type="button" variant="ghost" className={QUIET} disabled={isBusy} onClick={onSkipModel}>
          {hasModel ? copy.common.skip : copy.onboarding.later}
        </Button>
      )}
      {!hasChosen && (
        <Button type="submit" className={PRIMARY} disabled={isBusy || !hasModel}>
          {isBusy ? copy.common.checking : copy.common.continue}
        </Button>
      )}
    </>
  );
}

/** The progress dots and the step's buttons. */
function Footer(props: FooterProps) {
  return (
    <div className="mt-6 flex items-center justify-between">
      <div role="img" aria-label={copy.onboarding.step(STEPS.indexOf(props.step) + 1, STEPS.length)} className="flex gap-1.5">
        {STEPS.map((onboardingStep) => (
          <span key={onboardingStep} className={cn('h-1.5 rounded-full', onboardingStep === props.step ? 'w-5 bg-primary' : 'w-1.5 bg-foreground/15')} />
        ))}
      </div>
      <div className="flex gap-1">
        <StepButtons {...props} />
      </div>
    </div>
  );
}

/** While the full provider list is up onboarding steps aside, and moves on only if something was added there. */
function useOtherProviders(onAdded: () => void, onOpen: () => void) {
  const [others, setOthers] = useState(false);
  const before = useRef(new Set<string>());
  const openOthers = () => {
    before.current = new Set(connections(settings.value!));
    onOpen();
    setOthers(true);
  };

  const closeOthers = () => {
    setOthers(false);
    if (connections(settings.value!).some((connection) => !before.current.has(connection))) {
      onAdded();
    }
  };

  return { others, openOthers, closeOthers };
}

/** What the dialog saves, one request at a time. */
function useOnboardingActions(name: string, onNamed: () => void) {
  const place = currentPlace.value;
  const api = apiAtPlace(place);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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
      const result = await api.settings.finishOnboarding();
      if (currentPlace.peek() === place) {
        settings.value = result;
        composerFocusTick.value++;
      }
    });

  const saveName = () =>
    run(async () => {
      if (name.trim() !== settings.value!.profile.userName) {
        const result = await api.profile.set({ userName: name });
        if (currentPlace.peek() !== place) {
          return;
        }

        settings.value = result;
      }

      onNamed();
    });

  const start = async (text: string) => {
    await finish();
    await newThread();
    // Never over something already typed there.
    if (!draftText.value.trim()) {
      setDraftText(text);
    }

    composerFocusTick.value++;
  };

  return { busy, error, setError, finish, saveName, start };
}

/** The part under the art: what this step says, then its controls. */
function StepPanel({ heading, body, children }: { heading: string; body: string; children: ReactNode }) {
  return (
    <div className="px-8 py-6">
      <RadixDialog.Title style={{ fontFamily: 'var(--font-brand)' }} className="text-center text-[26px] font-medium leading-tight">
        {heading}
      </RadixDialog.Title>
      <RadixDialog.Description className="mx-auto mt-2 max-w-sm text-center text-sm leading-relaxed text-muted-foreground">{body}</RadixDialog.Description>
      {children}
    </div>
  );
}

/** The provider picked on the model step; signing in to it moves on. */
function useProviderChoice(step: OnboardingStep, onAuthorized: () => void) {
  const current = settings.value!;
  // With a model already connected (a replay), nothing is preselected: the step is only for adding another.
  const [provider, setProvider] = useState<ProviderId | null>(current.models.length > 0 || !current.encryptionAvailable ? null : 'anthropic');
  const chosen = featuredProviders().find((entry) => entry.id === provider);
  const chosenAuthState = chosen ? providerAuthStates.value[chosen.id] : undefined;

  useEffect(() => {
    if (step === 'model' && chosenAuthState?.status === 'authorized') {
      onAuthorized();
    }
    // oxlint-disable-next-line react/exhaustive-deps -- only a change of step or sign-in moves on
  }, [step, chosenAuthState?.status]);

  return { provider, setProvider, chosen };
}

/** autoFocus only works on page load, and the composer may have focus by the time the dialog opens. */
function useNameFocus(isShown: boolean) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!isShown) {
      return;
    }

    const raf = requestAnimationFrame(() => input.current?.focus());

    return () => cancelAnimationFrame(raf);
  }, [isShown]);

  return input;
}

/** The first-launch dialog: a name, a model, a first thing to do. Every step can be skipped. */
export function Onboarding() {
  const current = settings.value!;
  const persona = current.profile.personaName;
  const [step, setStep] = useState<OnboardingStep>('hello');
  const displayName = currentPlace.value ? places.value.find((place) => place.id === currentPlace.value)?.displayName : webSession.value?.displayName;
  const [name, setName] = useState(current.profile.userName || displayName?.slice(0, PROFILE_LIMITS.name) || '');
  const { provider, setProvider, chosen } = useProviderChoice(step, () => setStep('ready'));

  // The native view would otherwise paint over the dialog.
  useEffect(() => {
    overlays.value++;

    return () => void overlays.value--;
  }, []);

  const { others, openOthers, closeOthers } = useOtherProviders(
    () => setStep('ready'),
    () => setError('')
  );

  const nameInput = useNameFocus(step === 'hello' && !others);

  const user = current.profile.userName;
  const hasModel = current.models.length > 0;
  const { busy, error, setError, finish, saveName, start } = useOnboardingActions(name, () => setStep('model'));
  const pick = (id: ProviderId) => {
    setProvider(id);
    setError('');
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (step === 'hello') {
      void saveName();
    } else if (step === 'model' && !chosen) {
      setStep('ready');
    } else if (step === 'ready') {
      void finish();
    }
  };

  return (
    <>
      <Modal open={others} onOpenChange={(open) => !open && closeOthers()} title={copy.onboarding.providers} description={copy.onboarding.providersHint}>
        <Providers />
      </Modal>
      <RadixDialog.Root open={!others} onOpenChange={(open) => !open && void finish()}>
        <DialogFrame className="w-[520px]" onInteractOutside={(e) => e.preventDefault()}>
          <form className="flex min-h-0 flex-col overflow-y-auto" onSubmit={submit}>
            <OnboardingArt step={step} name={persona} />
            <StepPanel heading={stepHeading(step, user)} body={stepBody(step, persona, hasModel)}>
              {step === 'hello' && <HelloStep inputRef={nameInput} name={name} onName={setName} />}
              {step === 'model' && <ModelStep provider={provider} isBusy={busy} onPick={pick} onOthers={openOthers} onConnected={() => setStep('ready')} />}
              {step === 'ready' && <ReadyStep onStart={(text) => void start(text)} />}

              {error && <Alert>{error}</Alert>}

              <Footer
                step={step}
                isBusy={busy}
                hasModel={hasModel}
                hasChosen={!!chosen}
                onSkipName={() => setStep('model')}
                onSkipModel={() => {
                  setError('');
                  setStep('ready');
                }}
              />
            </StepPanel>
          </form>
        </DialogFrame>
      </RadixDialog.Root>
    </>
  );
}
