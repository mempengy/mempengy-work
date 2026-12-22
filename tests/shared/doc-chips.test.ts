import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHIP, chip, chipsToMarkers, mapContent, markersToChips, type Inline } from '../../src/shared/doc-chips';
import { artifactMarker, escapeMarkerPipes } from '../../src/shared/inline-artifact-links';

const text = (value: string, styles: Record<string, unknown> = {}): Inline => ({ type: 'text', text: value, styles });

test('markers in running text become chips, and go back to the same markers', () => {
  const content = [text('see [[doc:1|Margin review]] and [[office:2]] here')];
  const chips = markersToChips(content);
  assert.deepEqual(chips, [text('see '), chip('doc', 1, 'Margin review'), text(' and '), chip('office', 2, ''), text(' here')]);
  assert.equal(
    chipsToMarkers(chips)
      .map((marker) => marker.text)
      .join(''),
    'see [[doc:1|Margin review]] and [[office:2]] here'
  );
});

test('a title the parser split into styled pieces is still one chip, and the styles around it stay', () => {
  const content = [text('a ', { bold: true }), text('[[doc:1|x '), text('y', { italic: true }), text(']] z', { bold: true })];
  assert.deepEqual(markersToChips(content), [text('a ', { bold: true }), chip('doc', 1, 'x y'), text(' z', { bold: true })]);
});

test('a marker quoted as code, and other inline content, are left alone', () => {
  const content = [text('[[doc:1|q]]', { code: true }), { type: 'link', content: [text('[[doc:2]]')] }, text('[[doc:0]] [[nope:3]]')];
  assert.deepEqual(markersToChips(content), content);
});

test('table cells are converted in both directions', () => {
  const table = { type: 'tableContent', rows: [{ cells: [{ type: 'tableCell', content: [text('[[flow:3|Map]]')] }, [text('plain')]] }] };
  const out = mapContent(table, markersToChips) as typeof table;
  assert.deepEqual(out.rows[0].cells, [{ type: 'tableCell', content: [chip('flow', 3, 'Map')] }, [text('plain')]]);
  assert.equal(out.rows[0].cells.length, 2);
  assert.equal((out.rows[0].cells[0] as { content: Inline[] }).content[0].type, CHIP);
  assert.deepEqual(mapContent(out, chipsToMarkers), table);
  assert.equal(mapContent(undefined, markersToChips), undefined);
});

test('a marker drops the characters that would break it', () => {
  assert.equal(artifactMarker('doc', 4, 'a [b] | c'), '[[doc:4|a  b    c]]');
});

test('only the pipe inside a marker on a table row is escaped', () => {
  assert.equal(escapeMarkerPipes('| [[doc:1|T]] | [[flow:2\\|U]] |\n\n[[doc:1|T]]'), '| [[doc:1\\|T]] | [[flow:2\\|U]] |\n\n[[doc:1|T]]');
  assert.equal(escapeMarkerPipes('| a | [[doc:1]] | b |'), '| a | [[doc:1]] | b |');
});
