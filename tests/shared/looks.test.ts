import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIELDS, FIELD_IDS, guessField, pickLook } from '../../src/themes/avatar-looks';
import { EYEWEAR_IDS, HEADWEAR_IDS, OUTFIT_IDS, PROP_IDS } from '../../src/themes/avatar-ids';

test('every part a field lists exists', () => {
  for (const field of FIELD_IDS) {
    const { headwear, eyewear, outfit, prop } = FIELDS[field];
    assert.ok(
      headwear.every((id) => HEADWEAR_IDS.includes(id) && id !== 'glasses'),
      field
    );
    assert.ok(
      eyewear.every((id) => EYEWEAR_IDS.includes(id)),
      field
    );
    assert.ok(
      outfit.every((id) => OUTFIT_IDS.includes(id)),
      field
    );
    assert.ok(
      prop.every((id) => PROP_IDS.includes(id)),
      field
    );
  }
});

test('the field is read from the words of a job', () => {
  const jobs = {
    'Tax Accountant': 'finance',
    'Civil Engineer': 'building',
    'Python Backend Engineer': 'engineering',
    'Security Reviewer': 'security',
    'Data Privacy Lawyer': 'law',
    'Product Designer': 'design',
    'Creative Director': 'leadership',
    'Cookie Consent Specialist': 'general',
    'Pastry Chef': 'cooking',
    'Akuntan Pajak': 'general'
  };
  for (const [job, field] of Object.entries(jobs)) {
    assert.equal(guessField(job), field, job);
  }

  assert.equal(guessField('Ada', 'Checks contracts'), 'law');
});

test('the same input gives the same look, and experts of one field differ', () => {
  assert.deepEqual(pickLook('finance', 'Tax Accountant'), pickLook('finance', 'Tax Accountant'));
  const taken: ReturnType<typeof pickLook>[] = [];
  for (const name of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) {
    taken.push(pickLook('cooking', name, taken));
  }

  assert.equal(new Set(taken.map((look) => JSON.stringify(look))).size, taken.length);
});
