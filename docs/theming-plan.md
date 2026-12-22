# Theming plan

**Goal:** colors, visual elements, every UI string and branding of the whole app come from one theme folder, `pengy-default`. Strings are grouped by language code, `en` first, so other languages can be added later.

**Not in scope:** loading a theme from files, a theme picker, more than one theme, translations, a language setting.

**Acceptance:** the app looks and reads exactly as it does today.

## Where it lives today

| Area | Current home |
|---|---|
| Color, font, radius, shadow tokens (light and dark) | `renderer/src/index.css`, already in good shape |
| The same colors, copied by hand | `renderer/index.html` (splash) |
| Other color literals | about 25 files: agent cursor, computer overlay, hat colors, penguin parts, Office toolbars, OAuth result pages |
| Fixed Tailwind palette classes (`text-white`, `bg-amber-500`, ...) | about 30 files |
| Mascot and illustrations | `MempengyMark`, `OnboardingArt`, `PengyPeek`, `WaitingPenguin`, `QueuePenguins`, `PenguinAvatar`, splash SVG |
| Name and persona | "Mempengy Work", "Mempengy Code", "Mempengy", "Pengy" written inline across renderer, main, prompts and build config |
| Other UI strings | inline across the 137 `.tsx` files (roughly 700 attributes and text nodes, a low count), plus main-process dialogs, notifications and errors; no string catalog |

## Target layout

```
src/themes/
  types.ts              the Theme contract
  active.ts             picks pengy-default and `en`; with the other active* files, the only files that name a theme or language
  active.css            imports the theme's tokens.css and motion.css
  active-visuals.ts     the theme's drawings, apart from active.ts so the main process gets no JSX
  active-html.ts        puts the theme's title, tab icon and loading screen into index.html at build time
  active-icon.ts        the app icon, for the main process
  pengy-default/
    theme.ts            names, persona, colors needed outside CSS (pure TS)
    tokens.css          light and dark variables, fonts, radius, shadows, syntax colors
    motion.css          mascot keyframes
    copy/
      en/               index.ts plus one file per area: app, browser, chat, common, dialogs, editor, huddle,
                        model, onboarding, pane, settings, sideChats, sidebar, system, usage (pure TS)
    visuals/            Mark, illustrations, avatar parts, splash (renderer only)
    assets/             icon.png, icon.svg, favicon.svg
```

`theme.ts` and `copy/` are imported by the main process, so they hold no JSX and no CSS imports. Everything except `visuals/` is plain data, so a later file loader can supply the same shape.

## Copy catalog

```ts
// copy/en/huddle.ts
export default {
  queue: { nextInLine: (name: string) => `Next in line: ${name} starts when the working expert finishes` },
  members: (n: number) => `${n} member${n === 1 ? '' : 's'}`,
}

// a call site
import { copy } from '../themes/active'
copy.huddle.queue.nextInLine(name)
```

- **Neutral keys.** A key names the place and purpose (`chat.empty.greetings`, `huddle.queue.nextInLine`), never the mascot, the brand or the wording. The values carry the theme's voice, so another theme can say something else under the same key.
- **Typed.** `Copy` is the type of the `en` catalog. A second language or theme that misses a key fails the typecheck.
- **Whole sentences.** Interpolation and plurals are functions. No joining of translated fragments, since word order differs between languages.
- **Dates and numbers** use the active language code with `Intl`. The repeated local `ago` and `plural` helpers become one shared pair.
- **No i18n library.** All access goes through `copy`, so it can become a signal when a language setting arrives.

### What counts as a UI string

In: anything a person reads in the app, including labels, placeholders, tooltips, `aria-label`s, toasts, empty states, dialogs, menus, notifications, sign-in result pages, the export README, and errors that reach the screen.

Out: text written for the model (system prompts, tool descriptions, tool errors), developer logs, and identifiers. Prompts stay in English and only take the app and persona names from the theme. The 413 `throw new ...Error` sites in main and shared are a mix, so each is sorted by who reads it. Where one message serves both, it moves to the catalog.

Text already saved in the database (titles, system notes) keeps the language it was written in.

## Never themed

These carry the Pengy name but are identifiers. Renaming them loses user data or breaks old chats.

- `APP_ID` (`com.mempengy.work`), data folders, `pengy.db`
- `localStorage` and `sessionStorage` keys (`pengy.*`), the browser partition
- Export format `pengy-export`
- `.pengy/` project folders, `pengy/` worker branches, `$PENGY_SKILLS`
- The `[Mempengy] ` prefix on system notes: it is saved in checkpoints and matched by `summaries.ts` and `checkpointer.ts`
- `pengy-summary`, `pengy-artifact-link`, `window.pengy`, the `pengy-frame:` scheme
- The `Pengy <source>` color scheme name written into decks and read back
- CSS class names such as `.pengy-editor`

Also out: Office deck themes, which style the user's documents, not the app.

## Phases

Each phase builds, passes tests and can be committed alone.

**0. Baseline.** Commit the current uncommitted work, which touches `index.css` and several components this plan edits. Take light and dark screenshots of the main screens with the fake backend.

**1. Scaffold and tokens.** Create the folder and contract. Move the variables, fonts and syntax colors into `tokens.css`. `index.css` keeps layout and component rules only.

**2. Color cleanup.** Add semantic tokens for what is hardcoded (on-primary, overlay scrim, highlight, agent cursor, hat palette). Replace literals and palette classes. Main-process surfaces read `theme.ts`. Office document canvases stay white on purpose. Left as literals: the mascot's fills (they move with it in phase 3) and the swatches the Office editors offer for document content, which the phase 6 allowlist covers.

**3. Visuals.** Move the mascot and illustrations into `visuals/` behind named slots (`Mark`, `Splash`, `Peek`, `Waiting`, `Queue`, `OnboardingArt`, `Avatar`). Call sites import slots, not penguins. Avatar ids are stored on hats, so the contract fixes the id list.

**4. Branding.** App name, short name, mode names, default persona, window title, menu name, OAuth client name, sign-in pages, export README and prompts read from the theme. A small Vite `transformIndexHtml` plugin fills in the splash, title and favicon, which removes the hand-copied colors. `electron-builder.yml` and `brand-electron.sh` point at the theme's icon; a test checks that `productName` matches the theme.

**5. Copy.** The largest phase, one commit per area, with `en` values copied verbatim:

- 5a. Catalog, types, plural and date helpers
- 5b. Chat and sidebar
- 5c. Settings and onboarding
- 5d. Editors: documents, Office, flows, HTML, comments
- 5e. Huddle, browser, right pane, dialogs and shared `ui/` components
- 5f. Main process: dialogs, notifications, user-facing errors, sign-in pages, export

**6. Guardrails.** Tests that fail when, outside `src/themes`:

- a color literal, palette class or brand name appears, apart from an allowlist for the identifiers above
- a `.tsx` file has literal text in JSX or in `title`, `placeholder`, `aria-label`, `label` or `description`

The string check starts as a per-file baseline that may only go down, like `no-any-baseline.json`, and is added in 5a so each later commit lowers it. Add a short `src/themes/README.md` with the key naming rules.

## Verification

At the start, typecheck and build pass, and 13 of 687 tests already fail (helper models, migrations, the `any` baseline, four scripts). Until those are fixed, "passes" means no new failures.

`npm run typecheck`, `npm test` and `npm run build` after every phase; screenshots compared with the baseline after phases 1 to 5 (`npx electron scripts/capture-ui.cjs <out> .theming-baseline`, with the renderer running); one packaged `--dir` build after phase 4.

## Decisions

Settled: every UI string is themed, grouped by language code, with neutral keys.

To confirm:

1. **Visuals as components or as SVG and CSS?** Recommended: components now. File loading will later need SVG and CSS, so this part gets converted then.
2. **Icons.** Recommended: keep Lucide, not themed. Swapping the icon set means routing 87 files through a registry.

## Known gap for later

Settings save the persona name even when it is the default, so a second theme with another default persona would still show "Pengy". Fix when theme switching arrives: store an empty name to mean "theme default".

## Existing inconsistency

Import and export messages say "Pengy" where the rest of the app says "Mempengy". The plan keeps the wording as it is; unifying it is a small edit in the catalog.

**Keychain.** Electron names the macOS Keychain entry that locks saved credentials after `app.setName`, which is now the theme's `appName`. A build with another name would not open the keys an earlier build saved. Decide before shipping a second theme: keep the name given to `setName` fixed, or ask users to enter their keys again.

**Phase 5 as built.** Dates and numbers still follow the system locale, as before; using the catalog's language code would change what people with another system locale see. Text for the model stays in English where it was, and so does the little of it that also shows on screen (tool errors, the reply sent when a Huddle proposal is changed or declined). Still written in code: file names, URLs, example keys, unit abbreviations (KB, MB, M, k), provider and product names, and the text `[Mempengy]` notes carry.

