# Font presets

## Pick one

| Preset | Headline | Body | How to get it | Feels | Suits |
| --- | --- | --- | --- | --- | --- |
| Newsprint | Georgia | Arial | editorial theme, no brand font | considered, argued | persuasion, strategy, reviews |
| Journal | Georgia | Calibri | paper theme, no brand font | warm, written | research, nonprofit, retrospective |
| Friendly | Trebuchet MS | Calibri | forest theme, no brand font | open, informal | pitches, teaching |
| Plain | Calibri | Calibri | clean or midnight theme, no brand font | neutral | when a template or brand is absent and content is dense |
| Boardroom | Arial | Arial | brand font Arial | exact, sober | finance, board, operations |
| Signage | Arial Black | Arial | editorial theme, Arial Black on composed headlines only | loud | talks, launches, section breaks |
| Terminal | Courier New | Arial | brand font Arial, Courier New on composed labels | technical | engineering, incidents (labels and code only) |

A brand font replaces both the headline and the body font. To pair two fonts on layout slides, choose a theme that already has the pair. On composed slides, `style.fontFamily` sets the font of each text box.

## Fonts to leave out

The preview draws with substitute fonts. Century Gothic, Impact and Garamond come out unlike themselves, so the layout checks cannot be trusted. Use them only when the user's brand or template requires them, and tell them to check the deck in PowerPoint.

Verdana and Trebuchet MS are drawn approximately: leave spare width.

## Fonts that need installing

The preview draws these correctly, but the file does not carry them and they cannot be counted on in macOS or Windows. Use them only when the user asks, their brand uses them, or they accept that everyone who opens the deck must have them. Say so when you use one.

| Headline + body | Feels |
| --- | --- |
| DM Serif Display + DM Sans | editorial, elegant |
| Oswald + Source Sans 3 | tall and tight, posters and sport |
| Montserrat + Open Sans | wide, confident |
| Poppins + Poppins | round, friendly |
| Inter + Inter | clean screen interface |

A brand font replaces both fonts, so make a two-font pair with `style.fontFamily` on composed slides. DM Serif Display is for headlines only.

## Use

- One preset a deck. At most two families, plus Courier New for code.
- Headline 36 to 48pt, body 18 to 24pt, nothing under 14pt.
- Make hierarchy with size first, then weight, then colour. No italics or underline for emphasis in headlines.
- Capitals only for a few words.
- Arial Black is wide: allow about six words a line at 90pt.
