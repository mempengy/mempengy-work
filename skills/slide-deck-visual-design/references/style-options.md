# Three style options

## Choose the three

Start from [presets.md](presets.md), and take the three from different rows.

- **Quiet:** restrained, the safe choice for this audience.
- **Loud:** one colour block or one very large number or word.
- **Made for the subject:** a cover that draws the subject itself.

They must differ in composition, not only in colour. A look the user named is one of the three.

Each look is a theme plus, if wanted, a brand (accent, accent2, font), so that the deck can be built the same way:

| theme | bg | text | muted | accent | accent2 | fonts |
| --- | --- | --- | --- | --- | --- | --- |
| clean | FFFFFF | 1B2430 | 6B7686 | 2F6FED | 12B5A4 | Calibri |
| midnight | 0F1722 | F2F5F9 | 9AA7B8 | 5AA9FF | FFB454 | Calibri |
| paper | FBF7F0 | 2B2620 | 7A7062 | B4491F | 3C7A6B | Georgia, Calibri |
| forest | FFFFFF | 17261F | 617067 | 1F6F50 | D98E04 | Trebuchet MS, Calibri |
| editorial | FFFFFF | 141414 | 66625E | C8102E | 33302E | Georgia, Arial |

Choose fonts from [fonts.md](fonts.md).

## Make the preview

1. With the office_create tool, make a deck named "<title> - style options" with one section slide.
2. With the pptx_edit tool, add three slides and delete the first, in one call. In the next calls, on each, draw a full-slide rect (0, 0, 960, 540) in that look's bg, then the cover. Write colours and fonts as values here, not as accent or heading, because each slide has its own look.
3. Use the real title and subtitle on every cover. No labels such as "Option A" or theme names on the slides.
4. Check the three with the office_preview tool.

## Ask

Ask with the ask_user tool: "Which style?" Name each option by its slide number and a few words. The user may also mix them in their own words.

Then make the real deck as a new file with that theme and brand, and carry the chosen cover's composition into the rest of the deck.
