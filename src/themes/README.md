# Themes

A theme holds the app's colours, fonts, drawings, names, icons and every string a person reads. The app is built with one theme. There is no switching at run time and no loading a theme from a file.

## What is where

```
active.ts          theme and copy, for any code
active.css         tokens and motion, for the renderer's stylesheet
active-visuals.ts  drawings, for the renderer
active-icon.ts     app icon, for the main process
active-html.ts     title, tab icon and loading screen, for the build
types.ts           Theme and Copy
visuals.ts         the drawings a theme supplies
avatar-ids.ts      headwear and outfit ids, which are saved with experts

pengy-default/
  theme.ts         names, and colours that code needs as values
  tokens.css       every other colour, fonts, syntax colours
  assets/          icons
  visuals/         drawings, their motion, the loading screen
  copy/en/         strings, one file per area
```

Code outside this folder imports only the `active*` files. `theme.ts` and `copy/` are also imported by the main process, so they hold no JSX and no CSS.

## Adding a theme

1. Copy `pengy-default/` and change what you want.
2. Point the five `active*` files at the new folder.
3. In `electron-builder.yml`, set `productName` to the theme's `appName` and point the three `icon` lines at its icon.

`tests/renderer/splash.test.ts` and `tests/main/penguin.test.ts` read files of `pengy-default` directly. They check that theme's own drawings, so adjust them if the new theme replaces it.

Two things to settle before shipping a second theme:

- macOS names the Keychain entry that locks saved API keys after `appName`. A build with another name cannot open keys an earlier build saved.
- Settings save the assistant's name even when it is the default, so people who already ran the app keep the old one.

## Adding a language

Add `copy/<code>/` beside `en/`, type its catalog as `Copy` so that a missing key fails the typecheck, and export it from `active.ts`. There is no language setting yet. Dates and numbers follow the system locale, and `plural` follows English rules.

## Writing copy

- A key names the place and purpose (`chat.queue.resume`, `settings.data.backup.title`). It never names the mascot, the brand or the wording, so another theme can say something else under the same key.
- Some strings start with a space because they follow an icon. Keep the space. Where the same words are also used alone, the key with the space ends in `Inline` or the other carries a second name.
- Give a whole sentence one key. Where it has a value or a count in it, make it a function. Do not join translated pieces in a component.
- Names come from `theme.brand`, not typed into the string.
- Words only. A link or bold run inside a sentence takes a key for the text before it and one for the text after.

Strings for the model (prompts, tool descriptions, tool errors) are not copy and stay in English in the code.

## Never themed

Identifiers that saved data depends on keep their names, whatever the theme. The list is in [docs/theming-plan.md](../../docs/theming-plan.md).

## Tests

- `tests/theme-guardrails.test.ts` fails on a colour, a Tailwind palette class, a brand name or a theme folder's name outside this folder. Its allowlists say why each exception is there.
- `tests/copy.test.ts` fails when a component gains literal text. It reads `.tsx` files only, so a string in a `.ts` file needs a reviewer's eye.
- `tests/main/theme-brand.test.ts` keeps `electron-builder.yml` in step with the theme.
