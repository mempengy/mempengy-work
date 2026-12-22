import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { applyPendingClear, dataSizes, scheduleClear } from '../../src/main/data'

test('a scheduled clear empties chats and workspaces, and keeps settings, memory and the workspaces folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'clear-'))
  const dir = join(root, 'pengy')
  mkdirSync(join(dir, 'attachments'), { recursive: true })
  mkdirSync(`${dir}-workspaces/p1`, { recursive: true })
  writeFileSync(join(dir, 'pengy.db'), 'db')
  writeFileSync(join(dir, 'attachments', 'a.png'), 'x')
  writeFileSync(join(dir, 'settings.json'), '{}')
  writeFileSync(join(dir, 'memory.json'), '[]')
  writeFileSync(`${dir}-workspaces/p1/file.txt`, 'hello')
  assert.deepEqual(dataSizes(dir), { history: 3, workspaces: 5 })

  assert.equal(applyPendingClear(dir), false, 'does nothing without a request')
  assert.ok(existsSync(join(dir, 'pengy.db')))

  scheduleClear(dir)
  assert.equal(applyPendingClear(dir), true)
  assert.ok(!existsSync(join(dir, 'pengy.db')) && !existsSync(join(dir, 'attachments')) && !existsSync(`${dir}-workspaces/p1`))
  assert.ok(existsSync(`${dir}-workspaces`))
  assert.equal(readFileSync(join(dir, 'settings.json'), 'utf8'), '{}')
  assert.ok(existsSync(join(dir, 'memory.json')))
  assert.equal(applyPendingClear(dir), false, 'the request is used up')
})
