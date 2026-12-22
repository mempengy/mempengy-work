# Plan: "@" links to other artifacts in Docs

Typing `@` in a document opens a menu of the other artifacts in the chat. Picking one inserts a link that opens it in the pane.

## What exists today

- The marker `[[kind:id|Title]]` (`doc`, `flow`, `a2ui`, `html`, `office`) is already understood by chat (`shared/inline-artifact-links.ts`) and follows ids on import (`main/transfer/import.ts`).
- The editor only converts `flow`, `a2ui` and `html`, and only when the marker is a whole paragraph (`blocksIn` in `ArtifactEditor.tsx`). They render as preview cards.
- `[[doc:…]]` and `[[office:…]]` show as raw text inside a document, although the agent is told to link documents that way (the Huddle final report does). Step 1 fixes this on its own.
- Artifacts belong to one chat: `list` and `get` take a `threadId`.

## Decisions

| Question | Choice | Why |
| --- | --- | --- |
| Storage | The existing marker, inline in the Markdown | No schema change; chat, agent and import already read it |
| Scope | Artifacts in the same chat, excluding the open one | Everything is chat-scoped. Linking across chats needs new IPC and an opening story |
| Form | An inline chip: icon and title | Works mid-sentence, in lists and in tables |
| Visuals on an empty line | `flow`, `a2ui`, `html` become the existing preview card | This is what a reload would produce anyway |
| Title | Read live from the artifact list; the stored one is the fallback | Renames show at once |
| Trigger | `@` at the start of a line or after a space, not in code | Email addresses do not open the menu |

`@` in comments mentions huddle members. It is a separate text field, so the two do not collide. Mentioning members in the document body is not part of this.

## Behaviour

- Menu: the same surface as the other popovers, newest first, each row an icon, title and kind. Typing filters by title. Arrows, Enter and Escape work as in the `/` menu.
- No match: "No artifacts found". No other artifacts: "Nothing to link yet".
- After inserting, a space follows and the cursor is after it.
- Chip: click opens the tab. Backspace removes it in one press. A deleted target shows muted with "not found".

## Steps

1. **Render markers as chips.** Add an `artifactLink` inline content spec (`createReactInlineContentSpec`, props `id`, `kind`, `title`) in a new `components/DocArtifactLink.tsx`. In `blocksIn`, keep the whole-paragraph card rule first, then split other text with `splitArtifactMarkers`, including table cells and list items. Skip code and inline code. In `blocksOut`, turn chips back into marker text.
2. **Fix the text helpers.** `textOf` ignores custom inline content, so a line holding only a chip would count as empty, and `applyMarkdown` leaves empty lines alone or drops them. Make `textOf` return the marker for a chip.
3. **Add the menu.** A `SuggestionMenuController` with `triggerCharacter="@"` next to `DocSideMenu`, fed from `docList`. Add the trigger rule with `shouldOpen`.
4. **Update the linter** (`main/agent/office/doc-lint.ts`). Check `doc` and `office` targets too, and drop the "shows as plain text, put it on its own line" warning, which stops being true.
5. **Test and check in the preview.**

## Risks to test first

- **Escaping.** The serializer may write `a_b` as `a\_b`. The marker patterns reject a backslash in the title, so the link would turn into raw text after a save. Let the title part accept escapes and unescape them.
- **Tables.** The `|` inside a marker must survive as `\|` in a cell, or it splits the column.
- **Comments.** A quote that spans a chip has the title on screen and the marker in Markdown. Check that the comment still anchors.
- **Agent edits.** While the agent writes, an unchanged block with a chip must compare equal (`sig`) so it is not replaced.

## Tests

- Round trip Markdown → blocks → Markdown for: mid-sentence, list item, table cell, heading, two chips on one line, a title with `_` and `*`, a marker inside inline code, a chip alone on a line.
- Linter: missing and wrong-kind `doc` and `office` targets; no warning for an inline marker.
- Preview: keyboard and mouse selection, light and dark, narrow pane, menu near the bottom edge.

## Not included

- Linking artifacts from other chats.
- Backlinks ("linked from").
- Links to a heading inside a document.
- Downloaded Markdown keeps the raw markers, as it does today.
