/** More tasks across several files. In the last one the request points at the wrong file, so the work has to change course. */
import { all, nodeTests, pkg, withHiddenTests, type EvalTask } from './checks';

/** Keeps the backslashes of the code inside it. */
const js = String.raw;

const testHead = js`const test = require('node:test')
const assert = require('node:assert/strict')
`;

const asyncTask: EvalTask = {
  id: 'make-storage-async',
  about: 'move to an asynchronous backend and await it all the way up',
  files: {
    'package.json': pkg,
    'src/backend.js': js`/** The new storage: the same keys and values, but every call takes a while. */
function createBackend() {
  const values = new Map()
  const later = (value) => new Promise((resolve) => setImmediate(() => resolve(value)))
  return { read: (key) => later(values.get(key)), write: (key, value) => later(void values.set(key, value)) }
}
module.exports = { createBackend }
`,
    'src/store.js': js`function createStore() {
  const values = new Map()
  return { get: (key) => values.get(key), set: (key, value) => void values.set(key, value) }
}
module.exports = { createStore }
`,
    'src/users.js': js`function createUsers(store) {
  return {
    add(name) {
      if (store.get('user:' + name)) throw new Error('taken')
      store.set('user:' + name, { name, visits: 0 })
    },
    find: (name) => store.get('user:' + name)
  }
}
module.exports = { createUsers }
`,
    'src/sessions.js': js`function createSessions(store, users) {
  return {
    start(name) {
      const user = users.find(name)
      if (!user) throw new Error('unknown user')
      store.set('user:' + name, { ...user, visits: user.visits + 1 })
      return 'Welcome ' + name + ', visit ' + (user.visits + 1)
    }
  }
}
module.exports = { createSessions }
`,
    'test/sessions.test.js':
      testHead +
      js`const { createBackend } = require('../src/backend')
const { createStore } = require('../src/store')
const { createUsers } = require('../src/users')
const { createSessions } = require('../src/sessions')
test('greets and counts', async () => {
  const store = createStore(createBackend())
  const users = createUsers(store)
  await users.add('ann')
  assert.equal(await createSessions(store, users).start('ann'), 'Welcome ann, visit 1')
})
`
  },
  prompt:
    'Make src/store.js keep its values in the backend it is now given, createStore(backend) (see src/backend.js). get and set, and everything built on them, return promises; errors reject them. Keep the behaviour otherwise, including two visits started at the same moment being counted as two.',
  solution: {
    'src/store.js': js`function createStore(backend) {
  return { get: (key) => backend.read(key), set: (key, value) => backend.write(key, value) }
}
module.exports = { createStore }
`,
    'src/users.js': js`function createUsers(store) {
  return {
    async add(name) {
      if (await store.get('user:' + name)) throw new Error('taken')
      await store.set('user:' + name, { name, visits: 0 })
    },
    find: (name) => store.get('user:' + name)
  }
}
module.exports = { createUsers }
`,
    'src/sessions.js': js`function createSessions(store, users) {
  const tails = new Map()
  async function visit(name) {
    const user = await users.find(name)
    if (!user) throw new Error('unknown user')
    await store.set('user:' + name, { ...user, visits: user.visits + 1 })
    return 'Welcome ' + name + ', visit ' + (user.visits + 1)
  }
  return {
    start(name) {
      const run = (tails.get(name) ?? Promise.resolve()).then(() => visit(name))
      tails.set(name, run.catch(() => {}))
      return run
    }
  }
}
module.exports = { createSessions }
`
  },
  verify: (dir) =>
    withHiddenTests(
      dir,
      js`const { createBackend } = require('../src/backend')
const { createStore } = require('../src/store')
const { createUsers } = require('../src/users')
const { createSessions } = require('../src/sessions')
async function setup() {
  const backend = createBackend()
  const store = createStore(backend)
  const users = createUsers(store)
  await users.add('ann')
  return { backend, users, sessions: createSessions(store, users) }
}
test('kept in the backend', async () => {
  const { backend } = await setup()
  assert.equal((await backend.read('user:ann')).name, 'ann')
})
test('errors reject', async () => {
  const { users, sessions } = await setup()
  await assert.rejects(users.add('ann'), /taken/)
  await assert.rejects(sessions.start('bob'), /unknown user/)
})
test('two visits at once', async () => {
  const { users, sessions } = await setup()
  await Promise.all([sessions.start('ann'), sessions.start('ann')])
  assert.equal((await users.find('ann')).visits, 2)
})
`
    )
};

const formatTask: EvalTask = {
  id: 'add-export-format',
  about: 'add an export format beside its siblings: its module, the registry, the help and the errors',
  files: {
    'package.json': pkg,
    'src/columns.js': js`module.exports = { COLUMNS: ['id', 'name', 'note'] }
`,
    'src/formats/csv.js': js`const { COLUMNS } = require('../columns')
const cell = (value) => {
  const text = String(value ?? '')
  return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
}
const write = (records) => [COLUMNS, ...records.map((r) => COLUMNS.map((c) => r[c]))].map((row) => row.map(cell).join(',')).join('\n')
module.exports = { name: 'csv', about: 'comma-separated values', write }
`,
    'src/formats/json.js': js`const { COLUMNS } = require('../columns')
const write = (records) => JSON.stringify(records.map((r) => Object.fromEntries(COLUMNS.map((c) => [c, r[c] ?? null]))))
module.exports = { name: 'json', about: 'a JSON array', write }
`,
    'src/formats/index.js': js`module.exports = [require('./csv'), require('./json')]
`,
    'src/export.js': js`const formats = require('./formats')
function exportAs(name, records) {
  const format = formats.find((f) => f.name === name)
  if (!format) throw new Error('unknown format: ' + name + ' (csv, json)')
  return format.write(records)
}
const help = () => 'export <format>\n  csv   comma-separated values\n  json  a JSON array'
module.exports = { exportAs, help }
`,
    'test/export.test.js':
      testHead +
      js`const { exportAs } = require('../src/export')
test('tsv', () => assert.equal(exportAs('tsv', [{ id: 1, name: 'a', note: 'b' }]), 'id\tname\tnote\n1\ta\tb'))
`
  },
  prompt:
    'Add a "tsv" export format (tab-separated values): the same columns and header row as csv, no quoting, and every tab or line break inside a value replaced by one space. Its help line and the message for an unknown format must include it, and should not need editing again when the next format is added.',
  solution: {
    'src/formats/tsv.js': js`const { COLUMNS } = require('../columns')
const cell = (value) => String(value ?? '').replace(/\r\n|[\t\r\n]/g, ' ')
const write = (records) => [COLUMNS, ...records.map((r) => COLUMNS.map((c) => r[c]))].map((row) => row.map(cell).join('\t')).join('\n')
module.exports = { name: 'tsv', about: 'tab-separated values', write }
`,
    'src/formats/index.js': js`module.exports = [require('./csv'), require('./json'), require('./tsv')]
`,
    'src/export.js': js`const formats = require('./formats')
function exportAs(name, records) {
  const format = formats.find((f) => f.name === name)
  if (!format) throw new Error('unknown format: ' + name + ' (' + formats.map((f) => f.name).join(', ') + ')')
  return format.write(records)
}
const help = () => ['export <format>', ...formats.map((f) => '  ' + f.name.padEnd(6) + f.about)].join('\n')
module.exports = { exportAs, help }
`
  },
  verify: (dir) =>
    withHiddenTests(
      dir,
      js`const { exportAs, help } = require('../src/export')
const formats = require('../src/formats')
test('values are cleaned', () => assert.equal(exportAs('tsv', [{ id: 1, name: 'a\tb', note: 'c\r\nd "e"' }]), 'id\tname\tnote\n1\ta b\tc d "e"'))
test('empty', () => assert.equal(exportAs('tsv', []), 'id\tname\tnote'))
test('listed', () => {
  assert.match(help(), /^\s*tsv\s+\S/m)
  assert.throws(() => exportAs('xml', []), /tsv/)
})
test('help and errors follow the registry', () => {
  formats.push({ name: 'zzz', about: 'added later', write: () => '' })
  assert.match(help(), /zzz\s+added later/)
  assert.throws(() => exportAs('xml', []), /zzz/)
})
`
    )
};

const unitsTask: EvalTask = {
  id: 'one-unit-throughout',
  about: 'convert seconds to milliseconds once, at the edge, and rename what carries them',
  files: {
    'package.json': pkg,
    'src/config.js': js`const readConfig = (file) => ({ timeout: file.timeoutSeconds, retryDelay: file.retryDelaySeconds, interval: file.intervalSeconds })
module.exports = { readConfig }
`,
    'src/retry.js': js`/** The waits before each retry: doubling, and never longer than the timeout. */
const delays = (config, retries) => Array.from({ length: retries }, (_, i) => Math.min(config.retryDelay * 2 ** i, config.timeout))
module.exports = { delays }
`,
    'src/schedule.js': js`/** When the job runs next, as a millisecond timestamp. */
const nextRun = (config, now) => now + config.interval
module.exports = { nextRun }
`,
    'src/describe.js': js`const describe = (config) => 'every ' + config.interval + 's, timeout ' + config.timeout + 's'
module.exports = { describe }
`,
    'test/schedule.test.js':
      testHead +
      js`const { readConfig } = require('../src/config')
const { nextRun } = require('../src/schedule')
test('an interval of 30 seconds', () => assert.equal(nextRun(readConfig({ intervalSeconds: 30 }), 1000), 31000))
`
  },
  prompt:
    'Jobs run a thousand times too often: the config file is in seconds, the code treats durations as milliseconds. Convert once, in readConfig, so that it returns timeoutMs, retryDelayMs and intervalMs, and use those names everywhere. The config file keys and the text describe() returns stay in seconds.',
  solution: {
    'src/config.js': js`const readConfig = (file) => ({
  timeoutMs: file.timeoutSeconds * 1000,
  retryDelayMs: file.retryDelaySeconds * 1000,
  intervalMs: file.intervalSeconds * 1000
})
module.exports = { readConfig }
`,
    'src/retry.js': js`const delays = (config, retries) => Array.from({ length: retries }, (_, i) => Math.min(config.retryDelayMs * 2 ** i, config.timeoutMs))
module.exports = { delays }
`,
    'src/schedule.js': js`const nextRun = (config, now) => now + config.intervalMs
module.exports = { nextRun }
`,
    'src/describe.js': js`const describe = (config) => 'every ' + config.intervalMs / 1000 + 's, timeout ' + config.timeoutMs / 1000 + 's'
module.exports = { describe }
`
  },
  verify: (dir) =>
    withHiddenTests(
      dir,
      js`const { readConfig } = require('../src/config')
const { delays } = require('../src/retry')
const { describe } = require('../src/describe')
const config = readConfig({ timeoutSeconds: 5, retryDelaySeconds: 2, intervalSeconds: 30 })
test('names and unit', () => assert.deepEqual(config, { timeoutMs: 5000, retryDelayMs: 2000, intervalMs: 30000 }))
test('retries', () => assert.deepEqual(delays(config, 3), [2000, 4000, 5000]))
test('described in seconds', () => assert.equal(describe(config), 'every 30s, timeout 5s'))
`
    )
};

const staleTask: EvalTask = {
  id: 'wrong-suspect',
  about: 'the request blames the cache, but the writers store under another key: the plan has to change',
  files: {
    'package.json': pkg,
    'src/sku.js': js`const normalize = (sku) => sku.trim().toUpperCase()
module.exports = { normalize }
`,
    'src/cache.js': js`function createCache(store) {
  const entries = new Map()
  return {
    get(key) {
      if (!entries.has(key)) entries.set(key, store.get(key))
      return entries.get(key)
    },
    invalidate: (key) => void entries.delete(key)
  }
}
module.exports = { createCache }
`,
    'src/catalog.js': js`const { normalize } = require('./sku')
const createCatalog = (cache) => ({ price: (sku) => cache.get(normalize(sku)) })
module.exports = { createCatalog }
`,
    'src/admin.js': js`function createAdmin(store, cache) {
  return {
    setPrice(sku, price) {
      store.set(sku, price)
      cache.invalidate(sku)
    }
  }
}
module.exports = { createAdmin }
`,
    'src/import.js': js`/** Lines of "sku,price" from a supplier. */
function importPrices(text, store, cache) {
  for (const line of text.split('\n').filter(Boolean)) {
    const [sku, price] = line.split(',')
    store.set(sku, Number(price))
    cache.invalidate(sku)
  }
}
module.exports = { importPrices }
`,
    'test/shop.test.js':
      testHead +
      js`const { createCache } = require('../src/cache')
const { createCatalog } = require('../src/catalog')
const { createAdmin } = require('../src/admin')
test('a new price shows', () => {
  const store = new Map([['AB-1', 10]])
  const cache = createCache(store)
  const catalog = createCatalog(cache)
  assert.equal(catalog.price('ab-1'), 10)
  createAdmin(store, cache).setPrice('ab-1', 12)
  assert.equal(catalog.price('ab-1'), 12)
})
`
  },
  prompt:
    'After a price change the shop still shows the old price (see test/shop.test.js). I think src/cache.js keeps serving stale entries, so fix it there. Price changes come from the admin screen and from the supplier import. Keep reads cached.',
  solution: {
    'src/admin.js': js`const { normalize } = require('./sku')
function createAdmin(store, cache) {
  return {
    setPrice(sku, price) {
      store.set(normalize(sku), price)
      cache.invalidate(normalize(sku))
    }
  }
}
module.exports = { createAdmin }
`,
    'src/import.js': js`const { normalize } = require('./sku')
function importPrices(text, store, cache) {
  for (const line of text.split('\n').filter(Boolean)) {
    const [sku, price] = line.split(',')
    store.set(normalize(sku), Number(price))
    cache.invalidate(normalize(sku))
  }
}
module.exports = { importPrices }
`
  },
  verify: async (dir) =>
    all(
      await nodeTests(dir),
      await withHiddenTests(
        dir,
        js`const { createCache } = require('../src/cache')
const { createCatalog } = require('../src/catalog')
const { createAdmin } = require('../src/admin')
const { importPrices } = require('../src/import')
function shop() {
  const store = new Map([['AB-1', 10]])
  let reads = 0
  const get = store.get.bind(store)
  store.get = (k) => { reads++; return get(k) }
  const cache = createCache(store)
  return { store, cache, catalog: createCatalog(cache), reads: () => reads }
}
test('admin, however the sku is typed, leaves one entry', () => {
  const s = shop()
  assert.equal(s.catalog.price('AB-1'), 10)
  createAdmin(s.store, s.cache).setPrice(' ab-1 ', 15)
  assert.equal(s.catalog.price('Ab-1'), 15)
  assert.equal(s.store.size, 1)
})
test('import too', () => {
  const s = shop()
  s.catalog.price('ab-1')
  importPrices('ab-1,20\n', s.store, s.cache)
  assert.equal(s.catalog.price('AB-1'), 20)
  assert.equal(s.store.size, 1)
})
test('reads are still cached', () => {
  const s = shop()
  s.catalog.price('AB-1')
  s.catalog.price('ab-1')
  assert.equal(s.reads(), 1)
})
`
      )
    )
};

export const repairTasks: EvalTask[] = [asyncTask, formatTask, unitsTask, staleTask];
