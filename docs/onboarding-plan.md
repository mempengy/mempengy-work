# Onboarding: "Welcome to Mempengy Work"

A three-step dialog on first launch. About 30 seconds, every step skippable.

Mockup: https://claude.ai/artifact/B92qGBCUJM8DnYiamd8Eos

## Steps and copy

| Step | Penguin | Heading | Body | Input | Actions |
|---|---|---|---|---|---|
| 1. Hello | waving | Welcome to Mempengy Work | I’m {persona}, your helpful penguin. I can research, write and build with you, right here on your Mac. | What should I call you? | Continue, Skip |
| 2. Model | thinking | Nice to meet you, {name} | I need a model to think with. Pick a provider and I’ll take it from there. | Provider tile (Anthropic, OpenAI, Google Gemini, OpenRouter, OpenCode Go, Other…) + API key | Connect, I’ll do this later |
| 3. Ready | cheering | The ice is broken, {name} | Pick somewhere to start, or just tell me what’s on your mind. | Three starter cards | Start working |

`{persona}` is the Persona name from Settings → Profile (`profile.personaName`), Pengy by default. The app is still called Mempengy Work. The penguin's accessible label uses the same name.

Without a name, headings drop ", {name}". Without a model, step 3's body reads: "Look around all you like. Connect a model when you’re ready and I’ll get to work."

Left out on purpose: persona, tone, theme, project folder and computer use. They have defaults, and they live in Settings or are asked for when needed.

## Behaviour

- Shows once. Finishing, or closing with Esc, marks it done. A click on the backdrop does nothing.
- Enter runs the primary action.
- The name saves on Continue through `api.profile.set({ userName })`, capped at `PROFILE_LIMITS.name`. The empty-chat greeting and the agent already use it.
- A starter card closes the dialog and fills the composer with that suggestion's text. Nothing is sent.
- Connect stays on step 2 while checking. A rejected key shows an inline error. A key that is saved while the model list fails to load still moves on.
- "Other…" opens a dialog with just the Providers section (the same component Settings uses). Closing it moves to step 3 only if a provider was added there.
- With secure storage unavailable, step 2 says so; only "Other…" (for Ollama) and "later" work.
- "I’ll do this later" relies on the existing `Setup` banner above the composer.
- Reduced motion shows still penguins. Dark mode uses theme tokens (the mockup shows light only).

## Showing it again

"Run setup again" sits in Settings → Profile (disabled while there are unsaved edits) and in ⌘K. Under the button: "Update your name or connect another model. Your chats and keys stay put." It sets `onboarded` to `false` and resets nothing else. With a model already connected, step 2 says "You’re all set" with Continue, and picking a tile offers to add another. A starter card never overwrites text already typed in a new chat.

## Implementation

0. **Default persona**: it is `Mempengy` in the code today; make it `Pengy`. Change `DEFAULT_PERSONA` (`src/shared/ipc.ts`), the hardcoded `'Mempengy'` comparison in `profileBlock` (use the constant), "You are Mempengy" in both prompts (`prompts.ts`), the fallback in `Comments.tsx` and `dev/fakeBackend.ts`. A saved `personaName` of `Mempengy` is migrated to `Pengy`.
1. **State** (`src/main/settings.ts`, `src/shared/ipc.ts`): add `onboarded: boolean` to `Stored` and `PublicSettings`, plus a `settings:finishOnboarding` channel. Set it in the constructor, before `normalize()` can save: `raw.onboarded ?? Object.keys(raw).length > 0`. Existing installs never see the dialog.
2. **Art**: `OnboardingArt.tsx` draws the logo (paths shared with `MempengyMark.tsx`) with `wave`, `think` and `cheer` poses: side-profile line drawing, round caps, orange beak and accents, no fills or blush. At illustration size the stroke is thinner (about 1.3 on the 32-unit grid, against 1.8 in the mark). `PengyPeek.tsx` stays as it is. Each step has its own scene behind the penguin, in thin muted lines so the penguin stays the focus: **Hello**, two icebergs, a sun and an ice floe; **Model**, a night sky with moon, aurora and an igloo; **Ready**, cracked ice with loose chunks, a flag and a leaping fish.
3. **Dialog**: new `src/renderer/src/components/Onboarding.tsx` using Radix `Root` and `DialogFrame`, and bumping `overlays` as `Modal` does. Mount it in `App.tsx` when `settings.value && !settings.value.onboarded`.
4. **Reuse**: `Providers`, `Modal` and `SUGGESTIONS` (exported from `Chat.tsx`). Connect calls the settings API directly so errors can show inline.
5. **Verify**: test the migration (no file, existing file, quit halfway). Then run the app with `"onboarded": false` and walk all three steps in light and dark.
