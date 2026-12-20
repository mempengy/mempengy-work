import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Settings, type Cipher } from '../../src/main/settings'

const cipher: Cipher = { available: () => true, encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString() }
function settings() {
  const s = new Settings(mkdtempSync(join(tmpdir(), 'code-model-')), cipher)
  s.setKey('ollama', 'x')
  s.setProviderModels('ollama', [{ id: 'small', variants: ['low', 'high'] }, { id: 'big' }])
  s.update({ activeModel: 'ollama:small' })
  return s
}

test('Code chats use the chat model until they get their own', () => {
  const s = settings()
  assert.equal(s.modelFor('work'), 'ollama:small')
  assert.equal(s.modelFor('code'), 'ollama:small')
  s.update({ codeModel: 'ollama:big' })
  assert.equal(s.modelFor('code'), 'ollama:big')
  assert.equal(s.modelFor('work'), 'ollama:small')
  assert.equal(s.public().codeModel, 'ollama:big')
})

test('an unknown Code model is ignored, an empty one clears it, and one that disappears falls back', () => {
  const s = settings()
  s.update({ codeModel: 'ollama:nope' })
  assert.equal(s.modelFor('code'), 'ollama:small')
  s.update({ codeModel: 'ollama:big' })
  s.update({ codeModel: '' })
  assert.equal(s.modelFor('code'), 'ollama:small')
  s.update({ codeModel: 'ollama:big' })
  s.setProviderModels('ollama', [{ id: 'small' }])
  assert.equal(s.public().codeModel, '')
})

test('picking a model with a variant for Code leaves the chat model alone', () => {
  const s = settings()
  s.selectModelVariant('ollama:small', 'high', 'code')
  assert.equal(s.public().codeModel, 'ollama:small')
  s.selectModelVariant('ollama:big', '', 'code')
  assert.equal(s.modelFor('code'), 'ollama:big')
  assert.equal(s.modelFor('work'), 'ollama:small')
})
