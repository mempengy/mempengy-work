import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import type { Claim } from '../../src/renderer/src/chat-slots';
import { createClaimLockPlugin, findBlockedClaim, findLockedBlockIds, withoutClaimLock } from '../../src/renderer/src/components/doc-editor/claim-lock';

const testSchema = new Schema({
  nodes: {
    doc: { content: 'blockGroup' },
    blockGroup: { content: 'blockContainer+' },
    blockContainer: {
      attrs: { id: { default: '' } },
      content: '(heading | paragraph) blockGroup?'
    },
    heading: { content: 'text*' },
    paragraph: { content: 'text*' },
    text: {}
  }
});

function createDocState(
  blocks: { id: string; type: 'heading' | 'paragraph'; text: string }[],
  getClaims: () => readonly Claim[],
  onBlocked?: (claim: Claim) => void
) {
  const containers = blocks.map((block) =>
    testSchema.nodes.blockContainer.create({ id: block.id }, testSchema.nodes[block.type].create(null, block.text ? testSchema.text(block.text) : null))
  );
  const doc = testSchema.nodes.doc.create(null, testSchema.nodes.blockGroup.create(null, containers));

  return EditorState.create({ doc, plugins: [createClaimLockPlugin(getClaims, onBlocked)] });
}

function findTextPos(state: EditorState, needle: string): number {
  let found = -1;
  state.doc.descendants((node, pos) => {
    if (found >= 0) {
      return false;
    }

    if (!node.isText) {
      return true;
    }

    const index = (node.text ?? '').indexOf(needle);
    if (index >= 0) {
      found = pos + index;

      return false;
    }

    return true;
  });

  return found;
}

const SAMPLE_BLOCKS: { id: string; type: 'heading' | 'paragraph'; text: string }[] = [
  { id: 'b-intro-h', type: 'heading', text: 'Overview' },
  { id: 'b-intro-p', type: 'paragraph', text: 'First paragraph.' },
  { id: 'b-risk-h', type: 'heading', text: 'Liability risks' },
  { id: 'b-risk-p', type: 'paragraph', text: 'Locked body text.' },
  { id: 'b-next-h', type: 'heading', text: 'Next steps' },
  { id: 'b-next-p', type: 'paragraph', text: 'Unlocked tail text.' }
];

const HEADING_CLAIM: Claim = { artifactId: 1, part: 'heading:Liability risks', blockId: 'b-risk-h', actor: 'member:legal' };

describe('claim-lock ProseMirror plugin', () => {
  it('blocks user edits inside a claimed heading section and allows edits in unlocked sections', () => {
    const blocked: Claim[] = [];
    const state = createDocState(
      SAMPLE_BLOCKS,
      () => [HEADING_CLAIM],
      (claim) => blocked.push(claim)
    );

    assert.deepEqual([...findLockedBlockIds(state.doc, [HEADING_CLAIM])], ['b-risk-h', 'b-risk-p']);

    // Typing inside the locked heading is rejected.
    const lockedHeadingPos = findTextPos(state, 'Liability');
    const rejectedHeading = state.apply(state.tr.insertText('Edited ', lockedHeadingPos));
    assert.equal(rejectedHeading.doc.eq(state.doc), true);
    assert.equal(blocked.length, 1);
    assert.equal(blocked[0].part, HEADING_CLAIM.part);

    // Typing inside a paragraph under the locked heading is rejected.
    const lockedBodyPos = findTextPos(state, 'Locked body');
    const rejectedBody = state.apply(state.tr.insertText('Nope ', lockedBodyPos));
    assert.equal(rejectedBody.doc.eq(state.doc), true);
    assert.equal(blocked.length, 2);

    // Typing in an unlocked section before or after the locked section succeeds.
    const unlockedPos = findTextPos(state, 'First paragraph');
    const allowedBefore = state.apply(state.tr.insertText('Updated ', unlockedPos));
    assert.equal(allowedBefore.doc.textContent.includes('Updated First paragraph.'), true);

    const unlockedTailPos = findTextPos(state, 'Unlocked tail');
    const allowedAfter = state.apply(state.tr.insertText('More ', unlockedTailPos));
    assert.equal(allowedAfter.doc.textContent.includes('More Unlocked tail text.'), true);
  });

  it('rejects edits that delete across the boundary into a locked block', () => {
    const state = createDocState(SAMPLE_BLOCKS, () => [HEADING_CLAIM]);
    const beforePos = findTextPos(state, 'paragraph.');
    const insideLockedPos = findTextPos(state, 'Liability') + 3;
    const tr = state.tr.delete(beforePos, insideLockedPos);

    assert.equal(findBlockedClaim(tr, state, [HEADING_CLAIM])?.part, HEADING_CLAIM.part);
    assert.equal(state.apply(tr).doc.eq(state.doc), true);
  });

  it('locks only the targeted paragraph for block claims', () => {
    const blockClaim: Claim = { artifactId: 1, part: 'block:Locked body', actor: 'member:legal' };
    const state = createDocState(SAMPLE_BLOCKS, () => [blockClaim]);

    assert.deepEqual([...findLockedBlockIds(state.doc, [blockClaim])], ['b-risk-p']);

    const lockedPos = findTextPos(state, 'Locked body');
    assert.equal(state.apply(state.tr.insertText('X', lockedPos)).doc.eq(state.doc), true);

    const headingPos = findTextPos(state, 'Liability');
    assert.equal(state.apply(state.tr.insertText('X ', headingPos)).doc.textContent.includes('X Liability risks'), true);
  });

  it('locks the entire document for a page claim', () => {
    const pageClaim: Claim = { artifactId: 1, part: 'page', actor: 'member:legal' };
    const state = createDocState(SAMPLE_BLOCKS, () => [pageClaim]);
    const pos = findTextPos(state, 'First paragraph');

    assert.equal(state.apply(state.tr.insertText('X', pos)).doc.eq(state.doc), true);
  });

  it('allows programmatic agent syncs via withoutClaimLock and unlocks once released', () => {
    let activeClaims: Claim[] = [HEADING_CLAIM];
    const state = createDocState(SAMPLE_BLOCKS, () => activeClaims);
    const lockedPos = findTextPos(state, 'Locked body');

    // Programmatic update succeeds even while locked.
    const syncedState = withoutClaimLock(() => state.apply(state.tr.insertText('Agent: ', lockedPos)));
    assert.equal(syncedState.doc.textContent.includes('Agent: Locked body text.'), true);

    // Manual release unlocks user edits immediately.
    activeClaims = [];
    const unlockedPos = findTextPos(syncedState, 'Locked body');
    const userEditedState = syncedState.apply(syncedState.tr.insertText('User: ', unlockedPos));
    assert.equal(userEditedState.doc.textContent.includes('User: Locked body text.'), true);
  });
});
