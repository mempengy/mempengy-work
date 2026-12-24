# Plan: block locking for multi-agent editing

Status: written on 2026-12-24. Phases 0 and 1 are committed. Phases 2, 3 and 4 are built, not yet committed. None of it has been tried with a real model. "What exists" below describes the code before phase 1.

## Goal

Several agents (Huddle experts, and later a swarm) edit one document without overwriting each other. The user can always edit, and can see and release what agents hold.

Not in scope: several human users, or a CRDT such as Yjs.

## What exists

| Area | Code | Today |
|---|---|---|
| Claims | `src/main/claims.ts`, table `artifact_claims` | A part string, an actor and an expiry 10 minutes away |
| Claim checks | `claimGuard`, `pageRule` in `agent/tools/artifact-session.ts` | Each tool passes its own check, or none |
| Claim tools | `artifact_claim`, `artifact_release` | The agent has to remember to call them |
| Release | `huddle/service.ts`, `service-ending.ts` | When a run ends with nothing queued, or the Huddle closes |
| Merge | `src/shared/block-merge.ts` | Splits Markdown into blocks, without identity |

Gaps confirmed with a temporary test (a second member's change went through):

- No claim on the section.
- A claim written `Pricing` instead of `heading:Pricing`.
- A claim on a heading that does not exist.
- The second of two headings with the same text.
- A rename while another member holds `page`.
- Releasing `heading:pricing` while holding `heading:Pricing` reports success and keeps the claim.

Found by reading the code:

- Excel and PowerPoint writes, and flow updates, check no claim.
- Writing does not renew a claim.
- A member that ends its run to wait for an answer loses its claims.
- A refused member is not queued or told when the part is free.

## Design

### What is locked

| Lock | Covers | Used for |
|---|---|---|
| Section | A heading block and everything under it, up to the next heading of the same or a higher level | The normal case |
| Block | One paragraph, list item, table or code block | A small fix inside someone else's quiet section |
| Page | The whole artifact | Rewrites, renames, and kinds with no parts |

Section and block locks name a block ID, not heading text. A section's extent is worked out at check time, so blocks added inside it are covered.

Two locks conflict when their extents overlap.

### Block IDs

Markdown stays the stored format. IDs are kept beside it, in a table of (artifact, block ID, position, text).

After every write, the user's saves included, the old blocks are matched with the new ones using `splitBlocks` and `diffBlocks`:

- An unchanged block keeps its ID.
- A block replaced one for one keeps its ID.
- A new block gets a new ID.
- A removed block's ID goes, and so does its lock.

A moved block reads as removed and added. Agents cannot move another's locked block, and if the user moves one, its lock is dropped and the holder is told on its next write.

### Where it is enforced

In `ArtifactStore`, for every write by an agent: `write`, `edit`, `rename`, `writeOffice`, and create with `replace`. Tools no longer pass their own guard. The store compares the text before and after, finds the blocks that changed, and refuses the write if another actor holds any of them. Check and write run in one synchronous step.

The user's `save`, `saveBytes` and `restore` are never refused.

The store cannot compare the parts of an Office file, a flow or a canvas. Office tools pass the slide or range they touch. Flows and canvases take a page lock.

### Lifecycle

| Event | Behaviour |
|---|---|
| Write to a free part during a Huddle | Locked automatically |
| Drafting several sections | `artifact_claim` with a list: all are locked, or none |
| Holder calls any tool on the artifact | Lease renewed to 10 minutes from then |
| Holder releases | Lock removed, next in the queue told |
| Holder's run ends | Released, unless it waits on a question or a reply |
| Holder is stopped or removed, or the Huddle ends | Released |
| App restarts | The lease runs out |
| User releases from the lock's label | Lock removed, holder told on its next write |

A holder that waits on an open question keeps its lock past the lease.

Outside a Huddle, no lock is required, but locks that exist are still honoured.

### Waiting

A refused claim or write puts the actor in a queue for that part. The result says who holds it, and to work elsewhere or end the turn.

On release, the first in the queue gets a message through the Huddle inbox, which wakes it. The part is held for that actor for a short time, so that another cannot take it first.

- A queued member is not finished: the Huddle must not end while it waits, unless the Huddle is stopped.
- If queuing would make a circle (A waits for B, B waits for A), nobody is queued. The result tells the actor to finish and release what it holds.

### The user

The user is never locked out.

In **Editing**, the block with the user's cursor is held for the user: an agent's write to it is refused with "the user is editing this block". The hold ends when the cursor leaves, after 60 seconds without typing, when the tab is hidden, or in Read only.

In **Read only**, the user holds nothing, so agents have the whole document. Read only limits only the user's own typing. It is not a permission on agents.

### What the user sees

The label that shows who is editing a section stays, and gains **Release**. A queued member shows as "Waiting for <name>" in the Huddle list.

### Swarm

Sub-agents of a chat write as the chat today. Each needs its own actor before locks can tell them apart.

## Phases

| Phase | Work | Done when |
|---|---|---|
| 0 (built) | Editing / Read only for documents | See below |
| 1 | Close the gaps in today's claims | Each case under "What exists" has a test that now refuses the write |
| 2 | Block IDs; locks by ID; store enforcement | Renaming a heading keeps its lock; two equal headings lock apart |
| 3 (built) | Queue, wake-up, Release control | A refused member finishes its work after the holder releases, with no polling |
| 4 (built) | Cursor hold for the user | An agent's write to the block being typed in is refused |

Phase 1 in detail:

1. Reject a claim whose part does not exist, and say what parts there are.
2. Match headings the same way in claim, release and check. Check every section with that heading.
3. Require or take a claim on any write during a Huddle.
4. Check `rename`, flow and Office writes.
5. Renew on the holder's tool calls.
6. Keep claims while a member waits on an answer.

As built:

- A write takes a claim for Huddle members only. The facilitator is refused by others' claims but takes none, since nothing would release them before the lease ran out.
- A write takes the sections whose own text it changed, never the title's. A flow patch takes the nodes it changed, a cell write its range, a slide edit its slides.
- `flow_update` now needs the `page` claim during a Huddle, as canvas and surface updates do. `flow_patch` does not.
- A slide is compared by its whole content, formatting included. Adding or removing a slide counts as changing every slide after it.
- A member waits while its question to the user is open, or while a colleague it asked can still answer. Members that wait only for each other do not count.
- With `directThreads` off, a question to a colleague goes through the facilitator and is not counted as waiting.
- Claims were checked by the tools. Phase 2 moved the check for text into the store.

Phase 2 as built:

- `artifact_blocks` holds the blocks of a document (headings, paragraphs, list items, tables, code). `shared/block-ids.ts` matches old blocks with new ones after every change, your saves included: an unchanged or edited block keeps its ID, a renamed heading keeps its ID, and a block moved word for word keeps its ID. This last one differs from the design above, where a moved block loses it.
- A document gets its IDs when they are first needed, and they are kept in step from then on. They are not exported with a chat.
- A block that is moved and edited in the same change is read as removed and added, so its lock is dropped.
- A section lock is `heading:<text>` (`#2` for the second of two equal headings; without a number, both). A paragraph lock is `block:<some of its words>`, which must match one block.
- While members work side by side, a write takes the sections it changed. If another holds a paragraph in such a section, it takes only the paragraphs it wrote. Text before the first section is taken by paragraph.
- The store checks agent writes and renames of documents, flows and canvases. Office files are still checked by their tools, and so is creating over an Office file.
- Claiming several parts in one `artifact_claim` call is not built. A holder is not told when your edit removes what it holds.

## Editing / Read only (built)

A switch in the document's header. Editing is the default. The choice is kept for each document in local storage (`pengy.readOnlyDocs`).

Read only turns off typing in the title and body, the formatting bar, the slash and side menus, checkboxes, and restoring a version. Comment, Quote and Side chat stay. Agents write as before. Renaming from the tab menu still works.

It covers documents only, not Excel, PowerPoint, flows or canvases.

## Open questions

1. **Does a waiting member keep its lock?** Proposed: yes, with the Release control as the way out.
2. **Is a lock required outside a Huddle?** Proposed: no.
3. **How does the editor name the cursor's block to the store?** The editor's block IDs are its own. Phase 4 needs a mapping, by position and text, and it needs a trial before it is relied on.

Phase 3 as built:

- `artifact_claim_waits` holds the line, first come first served. Only a member of a running Huddle is put in it: the facilitator and the user are refused as before.
- A refused claim or write joins the line. `artifact_release` on a part you wait for leaves it, and `huddle_done` is refused while a member is in line.
- The line moves when a part is released, when a member finishes or is removed, when a locked block is removed, and when the facilitator's run ends. A lease that only times out moves no line.
- The next in line is given the part for 2 minutes and gets a message that wakes it. If the block it waited for is gone, it is told that instead.
- A restart empties the line and tells those who were in it to claim again. Ending the Huddle empties it and gives nothing away.
- **Release** is on the label beside the locked text and on the chip above the page or toolbar. The holder's next write to that artifact is refused once, saying you released it. That notice is not kept across a restart.
- A section renamed while someone waits for it is given under its old name.

Phase 4 as built:

- The editor tells the store which top-level block the cursor is in, the title included (`artifacts:holdCursor`). A list item is held with what is nested under it.
- An agent's write or rename that changes or removes that block is refused, inside a Huddle or not. Moving it word for word, and changing any other block, are allowed. A heading holds its own line, not its section.
- The hold ends when the focus leaves the document, the page is hidden, the document is closed, Read only is chosen, or 60 seconds pass without a change of block or typing.
- A refused agent is not put in line: nothing tells it when the hold ends.
- The hold is not stored, and not shown to you. Office files, flows and canvases have none.
