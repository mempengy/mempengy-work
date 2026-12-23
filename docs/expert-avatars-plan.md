# Penguin avatars for every expert

Status: built, 2026-12-23.

## Goal

Huddle members look like the line-art penguins of the start screen, and an expert Pengy hatches gets a fitting one by itself.
Nothing is drawn on the fly: a look is a choice of ready parts.

Before this, a hatched expert had no avatar, so it showed its initials.

## The look

A look has four slots, each of which may be `none`:

| Slot       | Parts | Status                                         |
| ---------- | ----- | ---------------------------------------------- |
| `headwear` | 12    | Exists, 4 drawn today besides glasses          |
| `eyewear`  | 4     | New. Glasses no longer take the place of a hat |
| `outfit`   | 14    | Exists, 5 drawn today                          |
| `prop`     | 23    | New. It says the most about the job            |

- The body is the logo's. Parts are ink lines with a paper fill, so a hat hides the head behind it. The beak is the only fixed colour.
- The member's colour fills the disc behind the penguin. Ink and paper follow the light or dark theme.
- Below 24 px the avatar shows the head only, with thicker lines, no prop and a rim in the member's colour.
- Saved ids keep working. A saved `headwear: 'glasses'` is drawn as eyewear.

## How an expert gets its look

1. **The model names the field.** `huddle_hatch` gets one optional argument, `field`: one of 26 ids such as `finance`, `science` or
   `cooking`. The model already knows the job, in any language, so this costs a few output tokens and no extra call.
2. **Code picks the parts.** Each field lists the parts that suit it, for each slot. From those combinations the code takes the one that shares
   least with the experts already in the chat, so two engineers do not look alike. A hash of the name settles ties.
3. **The parts are saved, not the field.** The look goes in the `avatar` JSON the row already has, so later changes to the lists never
   change an existing expert.

If the model leaves `field` out, or makes one up, English words in the name and short description choose it. On a tie the field of the
name's last word wins. If none match, the `general` field is used, so every expert gets a penguin.

Why not let the model pick the four parts itself: it needs every part id in the tool description, it cannot see what the parts look like
together, and it tends to pick the same ones again. Why not words alone: they fail on other languages and unusual titles.

## Where it is

| What                                   | File                                      |
| -------------------------------------- | ----------------------------------------- |
| Part ids, saved with experts           | `src/themes/avatar-ids.ts`                |
| Drawings                               | `src/themes/pengy-default/visuals/`       |
| Fields, word fallback and picking      | `src/shared/huddle/looks.ts`              |
| The `field` argument of `huddle_hatch` | `src/main/huddle/tools.ts`                |
| Looks for experts saved without one    | `src/main/huddle/hat-store.ts` (`lookOf`) |
| Editor pickers and "Suggest a look"    | `huddle/components/LookPicker.tsx`        |

No database migration was needed: `avatar` is JSON and the new slots are optional.

## Limits

- Under 24 px, experts without a hat or eyewear differ mostly by colour. The name is beside them in those places.
- There are 7 expert colours, so a chat with more experts repeats colours. The parts then tell them apart.
