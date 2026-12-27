---
name: slide-deck-visual-design
description: Use whenever the user asks to make, redesign or improve a slide deck, presentation, pitch or slides, even if they do not mention design. Also use when they say a deck looks boring, plain, generic or text-heavy.
---

# Slide deck visual design

A layout with a title over three boxes says nothing about the idea in the boxes. A strong slide draws the idea, so that someone who reads no words still sees what is big, what is small, what comes first, or what is missing.

Read this before the office_create tool call, not after it.

## 0. Ask first, once

Before a new deck, find out what you cannot tell from the request and the files. Ask with the ask_user tool, up to four questions in one call. Drop every question already answered:

1. **Who is it for, and what should they do afterwards?** For example: decide or fund, learn it, follow progress, be persuaded at a talk.
2. **If they remember only one thing, what should it be?** An open question. The headlines and pictures build up to this answer.
3. **Will someone present it, or will it be read alone?**
4. **What do you have?** An open question: notes, numbers, pictures, brand colours or a template.

When some of these are already answered, use the free places for those below that apply:

| Question | Ask when | What the answer changes |
| --- | --- | --- |
| Do you have real figures, or should I use marked placeholders? | the deck needs numbers and none were given | whether pictures may be drawn to scale |
| Will you update this deck again? | status reports and reviews | if so, use charts and tables more than hand-drawn shapes |
| What will they doubt or push back on? | pitches and proposals | which slides need evidence |
| How long is your slot? | a talk | the number of slides |

Do not ask about length otherwise: take about 8 slides unless the request says. Do not ask about tone or mood: the style covers answer that.

Skip the questions when the user says to just make it, or for a change to an existing deck. Say what you assumed, including the one thing you took the deck to be saying.

The reading answer sets the density:

- **Speaker:** a headline and a picture, about 20 words a slide. Detail goes in speaker notes.
- **Read alone:** every slide stands by itself, with labels and a sentence or two of explanation. Still one idea a slide.

When content does not fit, add a slide. Do not shrink the text.

## 0b. Show styles, do not describe them

People cannot pick a style from adjectives. For a new deck of 5 slides or more with no template or brand to follow, show three covers and ask which one. Read [references/style-options.md](references/style-options.md) for how.

## 1. Find the point of each slide

Write one headline per slide as a full claim ("Finding the cause took three quarters of the outage"). Read the headlines in order. If they do not argue something, fix them before you design anything.

Then finish this sentence for each slide: "The reader should see that ___." That blank decides the picture.

## 2. Pick a visual idea for the deck

Choose one motif from the subject and use it again and again: a time axis for an incident, a field of plots for a farm marketplace, a narrowing path for a sales pipeline. A motif is what makes a deck look made for its subject. Decide also:

- **Theme and brand.** Use the style the user picked, or their brand or template.
- **One accent meaning.** The accent colour marks the thing the slide is about. Everything else is `panel`, `muted` or `text`.
- **Rhythm.** Loud slides (colour block, one huge number) between quiet, dense ones.

Read [references/presets.md](references/presets.md) for presets, motifs by subject and layout hints, and [references/fonts.md](references/fonts.md) for font pairs.

## 3. Draw the shape of the point

| The reader should see | Draw |
| --- | --- |
| how long each part took | one bar across the slide, split by real duration |
| how big a share is | 100 squares, the share filled |
| how much bigger one is | two shapes with true areas or lengths, nothing else |
| that one number matters | the number at 160pt or more, on a colour block |
| what changed | before and after, same positions, only the difference in accent |
| where something sits | a two-axis field with labelled dots, placed by value |
| what is missing | the full set drawn, the gap left empty and labelled |
| how a thing works | the thing itself as blocks, with the path through it |

Sizes and positions must follow the numbers. A shape that looks bigger than its value is a false claim. Never pass off an invented number as real: ask, draw without numbers, or, if the user accepts placeholders or asks for sample figures, mark them on the slide where they appear. A picture drawn to scale makes a number look true.

## Avoid the generic deck

These make a deck look like every other one:

- The clean theme with its blue and Calibri, chosen by default.
- Every slide a title over a row of equal boxes.
- Everything centred, at one size.
- An icon on each box that adds nothing to the words.
- Accent colour on many things, so that nothing stands out.

## 4. Build the deck

Use both ways of making a slide:

- **Layouts** (office_create) for slides where the layout already is the picture: charts, tables, diagrams, photos, agenda.
- **Composed slides** (pptx_edit) for the slides that carry the argument: usually the cover and a third of the rest, at least 3 in a deck of 8 or more.

Do the layouts first with the office_create tool. Then add the composed slides with the pptx_edit tool, in the order they appear: one call with `add_slide {index}` (the number the slide will have), then a second call that draws on it. Read [references/compositions.md](references/compositions.md) for the canvas, the limits and tested recipes before the first composed slide.

A deck of only bullets, cards and kpi layouts is not finished. A warning from office_create that the deck does not open or close with a title slide does not matter when you compose that slide afterwards.

If the user gave a template, keep to its colours and fonts, and keep clear of its logo and footer areas.

## 5. Look, then fix

Open the thumbnails with the office_preview tool, then each composed slide at full size. Ask:

- Cover the words: does the picture still say something?
- Does the eye land on the point first?
- Do three slides in a row look alike?
- Is any text under 14pt, clipped, or on a colour it cannot be read on?

Fix what fails, and look again. Shapes on a composed slide cannot be moved or removed: to change the layout, delete the slide and draw it again. Do not use pptx_replace_slide on it unless you mean to replace your composition with a layout.

## Improving a deck the user has

Read every slide first. Keep their facts, order, pictures and notes unless asked to change them. Check the density before you add anything, and split a crowded slide in two. Change the weakest slides first and say which you changed.
