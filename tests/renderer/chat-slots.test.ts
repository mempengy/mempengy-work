// The transcript's rows with and without a feature in the chat's slots.
import './page-stub';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareRows } from '@mempengy/ui/components/chat/block-rows';
import { chatSlots, fillChatSlots } from '@mempengy/ui/chat-slots';
import { createRowMarker } from '@mempengy/features/huddle/window/rows';
import type { AgentEvent } from '@mempengy/shared/events';
import { huddleBlockOf } from '@mempengy/shared/features/huddle/common/blocks';
import { toFeatureEvent } from '@mempengy/shared/features/huddle/common/events';
import { foldItem, type SessionItem } from '@mempengy/shared/session';
import { emptyState } from '@mempengy/shared/transcript';

const said = (text: string): SessionItem => ({ kind: 'user', text });
const happened = (event: AgentEvent): SessionItem => ({ kind: 'event', event });
const wrote = (text: string) => happened({ type: 'token', ns: [], text });
const posted = (memberId: string) => happened(toFeatureEvent({ type: 'huddle_post', from: `agent:${memberId}`, name: memberId, text: 'a view', mentions: [] }));

const HUDDLE: SessionItem[] = [
  said('Price it'),
  happened(toFeatureEvent({ type: 'huddle_marker', at: 'start', huddleId: 'h', goal: 'Price it', ts: 1000 })),
  posted('critic'),
  posted('critic'),
  posted('cfo'),
  happened({ type: 'thought', ns: [], text: 'who is right?' }),
  wrote('Noted.'),
  said('[Huddle] CFO posted: a view'),
  happened(toFeatureEvent({ type: 'huddle_marker', at: 'end', huddleId: 'h', ts: 61_000 }))
];

const rowsOf = (items: SessionItem[], keepsLines = false) => {
  const { blocks } = items.reduce((state, item) => foldItem(state, item, 1), emptyState());

  return prepareRows(blocks, keepsLines).rows;
};

beforeEach(() => void delete chatSlots.transcript);

const fill = () => fillChatSlots({ transcript: { createMarker: createRowMarker, drawRow: () => undefined, TextFrame: () => null, UserText: () => null } });

test('with no feature every row is drawn and unmarked', () => {
  const rows = rowsOf(HUDDLE);
  assert.ok(rows.length >= HUDDLE.length - 1);
  assert.ok(rows.every((row) => Object.keys(row.marks).length === 0));
});

test('the huddle names an author once, hides the facilitator at work and counts what was said', () => {
  fill();
  const rows = rowsOf(HUDDLE);
  const posts = rows.filter((row) => row.it.kind === 'block' && huddleBlockOf(row.it.b)?.kind === 'huddle_post');
  assert.deepEqual(
    posts.map((row) => row.marks.isContinued),
    [false, true, false]
  );
  assert.equal(rows.filter((row) => row.marks.hidden).length, 2, 'the thought, and the line the floor already shows');
  assert.deepEqual(rows[rows.length - 1].marks.note, { posts: 4, experts: 2, ms: 60_000 });
});

test("in an expert's own transcript what the huddle told it stays", () => {
  fill();
  const line = [said('[Huddle] Goal: price it')];
  assert.equal(rowsOf(line)[0].marks.hidden, true);
  assert.equal(rowsOf(line, true)[0].marks.hidden, false);
});
