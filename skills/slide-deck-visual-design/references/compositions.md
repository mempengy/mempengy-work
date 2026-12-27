# Composed slides

## Canvas

Decks made by office_create are 960 × 540 points. Keep a 64pt margin. A template may differ: the office_outline tool gives the size.

Start every composed slide with a rect `0, 0, 960, 540` in color bg. An added slide does not take the theme's background, so on a dark theme the text would be unreadable without it. With a template, leave this out and check the slide.

`add_slide` must be in its own call. Shapes in the same call cannot refer to the new slide by number.

## What pptx_edit can draw

- `add_shape {slide, name, rect, geometry, fill}`: geometry is rect, roundRect, ellipse, triangle, diamond, rightArrow or chevron. For a line, draw a rect 2pt thick (the `line` geometry shows nothing). A shape without `fill` is invisible.
- `add_text_box {slide, name, rect, text, style}`: one paragraph only. For several lines, add several boxes. Style: `role` (heading, body, muted), `fontSizePt`, `color`, `bold`, `italic`.
- `add_image_file {slide, name, rect, path}`.
- To centre or right-align text, use `set_paragraphs` on the returned `shapeId` in a second call, with `alignment` ctr or r. Give the size, colour (as a hex value) and font again in its runs.
- Shapes cannot be moved, resized or removed. Work out the positions before you draw.
- Colours: use bg, panel, text, muted, accent, accent2 so the slide follows the theme.
- There are no gradients, rotation or transparency. Do not plan around them.
- One call takes at most 32 edits. Send a grid row by row or in groups of 32.
- Shapes are drawn in the order added: backgrounds first, text last.

## Type

| Use | Size |
| --- | --- |
| Hero number | 160–220 |
| Headline | 36–48 |
| Label inside a picture | 18–26 |
| Source or footnote | 14–16 |

Give each text box more height than one line needs: a 48pt line needs about 64pt.

## Recipes

Coordinates are `x, y, width, height`.

### Number as cover

- Block: accent rect `0, 0, 360, 540`.
- Number: `32, 128, 320, 186`, 160pt, heading, color bg.
- Unit under it: `40, 320, 290, 40`, 24pt, color bg.
- Headline: `416, 160, 496, 226`, 44pt, heading.

### Time to scale

For each phase, `x = 64 + (start / total) * 832` and `width = (duration / total) * 832`. Bars at `y 254`, height 84. The phase that matters is accent, the rest panel or accent2. Label inside the widest bar in color bg; label narrow bars above or below. Headline: `64, 45, 832, 106`, 40pt.

### 100 squares

Square i (0 to 99): `533 + (i % 10) * 36, 93 + floor(i / 10) * 36, 29, 29`. The first N are accent, the rest panel. Headline on the left: `64, 93, 413, 214`. Say under it what one square stands for.

### Compare two sizes

Two ellipses whose diameters are `D` and `D * sqrt(small / large)`, so that area follows the value. Stand them on one baseline, number above each.

### Two-axis field

Axes as two 2pt rects. One ellipse of 16pt per item at its real position, a label beside it. Only the item the slide is about is accent.
