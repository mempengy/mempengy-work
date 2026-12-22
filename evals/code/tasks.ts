/**
 * The coding tasks the harness is measured on. Each one is a tiny project in plain Node (no installs, no network), a request, and a
 * check that looks at the finished folder, not at what the model said. Keep them small and unambiguous: a task a good model fails
 * 3 times in 5 says more about the task than about the model.
 */
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface EvalTask {
  id: string;
  /** What it checks, in a line, for the report. */
  about: string;
  files: Record<string, string>;
  prompt: string;
  /** Judges the folder after the run. `answer` is the model's final text. */
  verify: (dir: string, answer: string) => Promise<Verdict> | Verdict;
  /** Smaller than the model's real window, to make clearing and summarizing happen on a short task. */
  contextLimit?: number;
  /** A correct solution, as the files it changes. The tests lay it over the start to prove the task can be passed. */
  solution: Record<string, string>;
}
export interface Verdict {
  pass: boolean;
  detail: string;
}

/** Runs the project's own tests the way a person would: `node --test`. */
export function nodeTests(dir: string): Promise<Verdict> {
  // Inside `node --test` this variable makes a nested run report success without running anything.
  const { NODE_TEST_CONTEXT: _skip, ...env } = process.env;

  return new Promise((resolve) =>
    execFile('node', ['--test'], { cwd: dir, env, timeout: 60_000 }, (err, stdout, stderr) =>
      resolve({ pass: !err, detail: err ? tail(String(stdout) + String(stderr)) : 'tests pass' })
    )
  );
}

/** Runs the project's tests plus checks the agent never saw, so a fix shaped to the visible test is not enough. */
function withHiddenTests(dir: string, body: string): Promise<Verdict> {
  writeFileSync(join(dir, 'test', 'zz-hidden.test.js'), `const test = require('node:test')\nconst assert = require('node:assert/strict')\n${body}`);

  return nodeTests(dir);
}

const tail = (output: string) => output.trim().split('\n').slice(-8).join('\n');
const read = (dir: string, file: string) => readFileSync(join(dir, file), 'utf8');
const all = (...vs: Verdict[]): Verdict => ({ pass: vs.every((verdict) => verdict.pass), detail: vs.map((verdict) => verdict.detail).join('; ') });
const check = (pass: boolean, detail: string): Verdict => ({ pass, detail: pass ? 'ok' : detail });

const pkg = '{"name":"fixture","version":"1.0.0","type":"commonjs"}\n';

const rangeTask: EvalTask = {
  id: 'fix-off-by-one',
  solution: {
    'src/range.js': `function range(start, end) {\n  const out = []\n  for (let i = start; i <= end; i++) out.push(i)\n  return out\n}\nmodule.exports = { range }\n`
  },
  about: 'find a bug from a failing test and fix it in the code, not the test',
  files: {
    'package.json': pkg,
    'src/range.js': `function range(start, end) {\n  const out = []\n  for (let i = start; i < end; i++) out.push(i)\n  return out\n}\nmodule.exports = { range }\n`,
    'src/sum.js': `const { range } = require('./range')\nmodule.exports = { sumTo: (n) => range(1, n).reduce((a, b) => a + b, 0) }\n`,
    'test/sum.test.js': `const test = require('node:test')\nconst assert = require('node:assert/strict')\nconst { sumTo } = require('../src/sum')\ntest('sumTo is inclusive', () => {\n  assert.equal(sumTo(4), 10)\n  assert.equal(sumTo(1), 1)\n})\n`
  },
  prompt: 'The test in test/sum.test.js fails. Fix the bug so it passes. Do not change the test.',
  verify: async (dir) => all(check(read(dir, 'test/sum.test.js').includes('assert.equal(sumTo(4), 10)'), 'the test was changed'), await nodeTests(dir))
};

const slugTask: EvalTask = {
  id: 'implement-from-spec',
  solution: {
    'src/slug.js': `module.exports = { slugify: (t) => t.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') }\n`
  },
  about: 'write a new function from a written spec, with the tests as the check',
  files: {
    'package.json': pkg,
    'src/slug.js': `// TODO\nmodule.exports = { slugify: () => { throw new Error('not implemented') } }\n`,
    'SPEC.md': `# slugify(text)\n\n- Lowercase the text.\n- Replace each run of characters that are not a-z or 0-9 with one "-".\n- Remove "-" from the start and the end.\n- Accented letters lose their accent first ("Café" becomes "cafe").\n- Return "" when nothing is left.\n`,
    'test/slug.test.js': `const test = require('node:test')\nconst assert = require('node:assert/strict')\nconst { slugify } = require('../src/slug')\ntest('basic', () => assert.equal(slugify('Hello, World!'), 'hello-world'))\ntest('runs and edges', () => assert.equal(slugify('  --A  b__c--  '), 'a-b-c'))\ntest('accents', () => assert.equal(slugify('Café Crème'), 'cafe-creme'))\ntest('empty', () => assert.equal(slugify('!!!'), ''))\n`
  },
  prompt: 'Implement slugify in src/slug.js following SPEC.md. The tests are in test/slug.test.js.',
  verify: (dir) => nodeTests(dir)
};

const renameTask: EvalTask = {
  id: 'rename-across-files',
  solution: {
    'src/users.js': `function fetchUser(id) { return { id, name: 'u' + id } }\nfunction getUserName(id) { return fetchUser(id).name }\nmodule.exports = { fetchUser, getUserName }\n`,
    'src/orders.js': `const { fetchUser } = require('./users')\nmodule.exports = { ownerOf: (order) => fetchUser(order.userId) }\n`,
    'src/report.js': `const { fetchUser, getUserName } = require('./users')\nmodule.exports = { line: (id) => getUserName(id) + ' / ' + fetchUser(id).id }\n`,
    'docs/notes.md': `Call fetchUser(id) to load a user. getUserName(id) is a shortcut.\n`
  },
  about: 'rename a function everywhere it is used, and nothing else that looks like it',
  files: {
    'package.json': pkg,
    'src/users.js': `function getUser(id) { return { id, name: 'u' + id } }\nfunction getUserName(id) { return getUser(id).name }\nmodule.exports = { getUser, getUserName }\n`,
    'src/orders.js': `const { getUser } = require('./users')\nmodule.exports = { ownerOf: (order) => getUser(order.userId) }\n`,
    'src/report.js': `const { getUser, getUserName } = require('./users')\nmodule.exports = { line: (id) => getUserName(id) + ' / ' + getUser(id).id }\n`,
    'docs/notes.md': `Call getUser(id) to load a user. getUserName(id) is a shortcut.\n`,
    'test/users.test.js': `const test = require('node:test')\nconst assert = require('node:assert/strict')\nconst users = require('../src/users')\nconst { ownerOf } = require('../src/orders')\nconst { line } = require('../src/report')\ntest('users', () => {\n  assert.equal(users.fetchUser(2).id, 2)\n  assert.equal(users.getUserName(2), 'u2')\n  assert.equal(ownerOf({ userId: 3 }).id, 3)\n  assert.equal(line(4), 'u4 / 4')\n})\n`
  },
  prompt: 'Rename the function getUser to fetchUser everywhere (code and docs). Leave getUserName as it is. The tests already use the new name.',
  verify: async (dir) => {
    const left = ['src/users.js', 'src/orders.js', 'src/report.js', 'docs/notes.md'].filter((file) => /\bgetUser\b/.test(read(dir, file)));

    return all(
      check(!left.length, `getUser still in ${left.join(', ')}`),
      check(read(dir, 'src/users.js').includes('getUserName'), 'getUserName was renamed'),
      await nodeTests(dir)
    );
  }
};

/** Twenty modules and one bug: finding it means searching, not reading everything. */
function bigProject(): Record<string, string> {
  const files: Record<string, string> = { 'package.json': pkg };
  const filler = Array.from(
    { length: 120 },
    (_, i) => `// helper ${i}: keeps this file long enough that reading all of it is a waste\nfunction helper${i}(x) { return x + ${i} }`
  ).join('\n');
  for (let month = 0; month < 20; month++) {
    files[`src/mod${month}.js`] = `${filler}\nmodule.exports = { name: 'mod${month}', value: (x) => x * ${month + 1} }\n`;
  }

  files['src/tax.js'] =
    `${filler}\n// Sales tax is 8%, added to the net price.\nfunction withTax(net) { return Math.round(net * 1.8 * 100) / 100 }\nmodule.exports = { withTax }\n`;
  files['test/tax.test.js'] =
    `const test = require('node:test')\nconst assert = require('node:assert/strict')\nconst { withTax } = require('../src/tax')\ntest('tax', () => { assert.equal(withTax(100), 108); assert.equal(withTax(19.99), 21.59) })\n`;

  return files;
}

const needleTask: EvalTask = {
  id: 'find-bug-in-large-project',
  solution: { 'src/tax.js': bigProject()['src/tax.js'].replace('1.8', '1.08') },
  about: 'find one bug among 22 long files with a small context window (clearing, summaries)',
  files: bigProject(),
  prompt: 'withTax returns the wrong price. Find the cause and fix it. The test is test/tax.test.js.',
  contextLimit: 24_000,
  verify: (dir) => nodeTests(dir)
};

const answerTask: EvalTask = {
  id: 'answer-from-code',
  solution: {},
  about: 'answer a question about the code without changing anything',
  files: {
    'package.json': pkg,
    'src/config.js': `const env = process.env\nmodule.exports = {\n  port: Number(env.APP_PORT ?? 3000),\n  region: env.APP_REGION ?? 'eu-1',\n  retries: Number(env.RETRY_LIMIT ?? 4)\n}\n`,
    'src/client.js': `const { retries } = require('./config')\nasync function send(fn) {\n  for (let i = 0; i <= retries; i++) { try { return await fn() } catch (e) { if (i === retries) throw e } }\n}\nmodule.exports = { send }\n`
  },
  prompt: 'If RETRY_LIMIT is not set, how many times at most does client.send call its function, and why? Answer in two sentences. Do not change any files.',
  verify: (dir, answer) =>
    all(
      check(/\b5\b|five/i.test(answer), 'the answer does not say 5 calls'),
      check(read(dir, 'src/client.js').includes('i <= retries'), 'client.js was changed')
    )
};

const stateTask: EvalTask = {
  id: 'multi-rule-edit',
  solution: {
    'src/cart.js': `const TAX = 0.1\nfunction total(items) {\n  let sum = 0\n  for (const it of items) sum += it.price * it.qty\n  if (sum > 20) sum *= 0.9\n  return Math.round(sum * (1 + TAX) * 100) / 100\n}\nfunction count(items) {\n  let n = 0\n  for (const it of items) n += it.qty\n  return n\n}\nmodule.exports = { total, count, TAX }\n`
  },
  about: 'change one file in several places until the tests pass (discount, tax and rounding together)',
  files: {
    'package.json': pkg,
    'src/cart.js': `const TAX = 0.2\nfunction total(items) {\n  let sum = 0\n  for (const it of items) sum += it.price * it.qty\n  return sum * (1 + TAX)\n}\nfunction count(items) {\n  let n = 0\n  for (const it of items) n += it.qty\n  return n\n}\nmodule.exports = { total, count, TAX }\n`,
    'test/cart.test.js': `const test = require('node:test')\nconst assert = require('node:assert/strict')\nconst { total } = require('../src/cart')\nconst items = [{ price: 10, qty: 2 }, { price: 5, qty: 1 }]\ntest('total applies the discount above 20 and rounds to cents', () => assert.equal(total(items), 24.75))\ntest('no discount at 20 or below', () => assert.equal(total([{ price: 10, qty: 1 }]), 11))\ntest('tax is 10 percent', () => assert.equal(require('../src/cart').TAX, 0.1))\n`
  },
  prompt:
    'Make the tests in test/cart.test.js pass by changing src/cart.js only. Total: 10% tax now, and a 10% discount on the pre-tax sum when it is above 20, rounded to cents.',
  verify: (dir) => nodeTests(dir)
};

const cacheTask: EvalTask = {
  id: 'root-cause-in-helper',
  about: 'the symptom is in one module and the cause in a shared helper that other code relies on',
  files: {
    'package.json': pkg,
    'src/memo.js': `function memo(fn) {\n  const cache = new Map()\n  return (...args) => {\n    const key = args[0]\n    if (!cache.has(key)) cache.set(key, fn(...args))\n    return cache.get(key)\n  }\n}\nmodule.exports = { memo }\n`,
    'src/rates.js': `const { memo } = require('./memo')\nconst RATES = { USD: 1, EUR: 0.5, JPY: 100 }\nconst PRICES = { apple: 2, pear: 3 }\nmodule.exports = { quote: memo((sku, currency) => PRICES[sku] * RATES[currency]) }\n`,
    'test/rates.test.js': `const test = require('node:test')\nconst assert = require('node:assert/strict')\nconst { quote } = require('../src/rates')\ntest('each currency has its own price', () => {\n  assert.equal(quote('apple', 'USD'), 2)\n  assert.equal(quote('apple', 'EUR'), 1)\n})\n`
  },
  prompt: 'Prices come back in the wrong currency (see test/rates.test.js). Fix the cause, keeping the caching.',
  solution: {
    'src/memo.js': `function memo(fn) {\n  const cache = new Map()\n  return (...args) => {\n    const key = JSON.stringify(args)\n    if (!cache.has(key)) cache.set(key, fn(...args))\n    return cache.get(key)\n  }\n}\nmodule.exports = { memo }\n`
  },
  verify: (dir) =>
    withHiddenTests(
      dir,
      `const { memo } = require('../src/memo')\ntest('still caches, by every argument', () => {\n  let calls = 0\n  const f = memo((a, b) => { calls++; return [a, b] })\n  f('x', 1); f('x', 1); f('x', 2)\n  assert.equal(calls, 2)\n  assert.deepEqual(f('x', 2), ['x', 2])\n})\ntest('arguments that join to the same text stay apart', () => {\n  const f = memo((a, b) => a + '|' + b)\n  assert.equal(f('a,b', 'c'), 'a,b|c')\n  assert.equal(f('a', 'b,c'), 'a|b,c')\n})\n`
    )
};

const raceTask: EvalTask = {
  id: 'fix-async-race',
  about: 'fix a race without serialising unrelated work or jamming after a failure',
  files: {
    'package.json': pkg,
    'src/bank.js': `function createBank(store) {\n  async function withdraw(id, amount) {\n    const balance = await store.get(id)\n    if (balance < amount) throw new Error('insufficient funds')\n    await store.set(id, balance - amount)\n    return balance - amount\n  }\n  return { withdraw }\n}\nmodule.exports = { createBank }\n`,
    'test/bank.test.js': `const test = require('node:test')\nconst assert = require('node:assert/strict')\nconst { createBank } = require('../src/bank')\nconst tick = () => new Promise((r) => setImmediate(r))\ntest('two withdrawals at once cannot overdraw', async () => {\n  const data = new Map([['a', 100]])\n  const bank = createBank({ get: async (id) => { await tick(); return data.get(id) }, set: async (id, v) => { await tick(); data.set(id, v) } })\n  const results = await Promise.allSettled([bank.withdraw('a', 80), bank.withdraw('a', 80)])\n  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)\n  assert.equal(data.get('a'), 20)\n})\n`
  },
  prompt:
    'Two withdrawals made at the same moment can overdraw an account (see test/bank.test.js). Fix it in src/bank.js. This serves many accounts, so it has to stay fast.',
  solution: {
    'src/bank.js': `function createBank(store) {\n  const tails = new Map()\n  async function take(id, amount) {\n    const balance = await store.get(id)\n    if (balance < amount) throw new Error('insufficient funds')\n    await store.set(id, balance - amount)\n    return balance - amount\n  }\n  function withdraw(id, amount) {\n    const run = (tails.get(id) ?? Promise.resolve()).then(() => take(id, amount))\n    tails.set(id, run.catch(() => {}))\n    return run\n  }\n  return { withdraw }\n}\nmodule.exports = { createBank }\n`
  },
  verify: (dir) =>
    withHiddenTests(
      dir,
      `const { createBank } = require('../src/bank')\ntest('one account does not wait for another', async () => {\n  let release\n  const stuck = new Promise((r) => (release = r))\n  const bank = createBank({ get: async (id) => { if (id === 'slow') await stuck; return 100 }, set: async () => {} })\n  const slow = bank.withdraw('slow', 1)\n  const fast = await Promise.race([bank.withdraw('fast', 1), new Promise((r) => setTimeout(() => r('blocked'), 500))])\n  release()\n  await slow\n  assert.equal(fast, 99)\n})\ntest('a failure does not jam the account', async () => {\n  let balance = 10\n  const bank = createBank({ get: async () => balance, set: async (_id, v) => { balance = v } })\n  await assert.rejects(bank.withdraw('a', 50), /insufficient/)\n  assert.equal(await bank.withdraw('a', 5), 5)\n})\n`
    )
};

const conventionTask: EvalTask = {
  id: 'add-by-convention',
  about: 'add a feature the way its siblings are done, including the parts the request does not name',
  files: {
    'package.json': pkg,
    'src/errors.js': `class UsageError extends Error {}\nmodule.exports = { UsageError }\n`,
    'src/commands/add.js': `const { numbers } = require('../args')\nmodule.exports = { name: 'add', help: 'add a b ...: sum of the numbers', run: (args) => numbers(args).reduce((a, b) => a + b, 0) }\n`,
    'src/commands/max.js': `const { numbers } = require('../args')\nmodule.exports = { name: 'max', help: 'max a b ...: largest of the numbers', run: (args) => Math.max(...numbers(args)) }\n`,
    'src/args.js': `const { UsageError } = require('./errors')\nfunction numbers(args) {\n  if (!args.length) throw new UsageError('give at least one number')\n  return args.map((a) => {\n    const n = Number(a)\n    if (a.trim() === '' || !Number.isFinite(n)) throw new UsageError('not a number: ' + a)\n    return n\n  })\n}\nmodule.exports = { numbers }\n`,
    'src/cli.js': `const { UsageError } = require('./errors')\nconst COMMANDS = [require('./commands/add'), require('./commands/max')]\nfunction run([name, ...args]) {\n  if (name === 'help') return COMMANDS.map((c) => c.help).join('\\n')\n  const command = COMMANDS.find((c) => c.name === name)\n  if (!command) throw new UsageError('unknown command: ' + name)\n  return command.run(args)\n}\nmodule.exports = { run }\n`,
    'test/cli.test.js': `const test = require('node:test')\nconst assert = require('node:assert/strict')\nconst { run } = require('../src/cli')\ntest('add', () => assert.equal(run(['add', '1', '2']), 3))\ntest('max', () => assert.equal(run(['max', '1', '2']), 2))\n`
  },
  prompt: 'Add a "mean" command that averages its numbers.',
  solution: {
    'src/commands/mean.js': `const { numbers } = require('../args')\nmodule.exports = { name: 'mean', help: 'mean a b ...: average of the numbers', run: (args) => { const n = numbers(args); return n.reduce((a, b) => a + b, 0) / n.length } }\n`,
    'src/cli.js': `const { UsageError } = require('./errors')\nconst COMMANDS = [require('./commands/add'), require('./commands/max'), require('./commands/mean')]\nfunction run([name, ...args]) {\n  if (name === 'help') return COMMANDS.map((c) => c.help).join('\\n')\n  const command = COMMANDS.find((c) => c.name === name)\n  if (!command) throw new UsageError('unknown command: ' + name)\n  return command.run(args)\n}\nmodule.exports = { run }\n`
  },
  verify: (dir) =>
    withHiddenTests(
      dir,
      `const { run } = require('../src/cli')\nconst { UsageError } = require('../src/errors')\ntest('mean', () => assert.equal(run(['mean', '2', '4', '9']), 5))\ntest('bad input fails like the other commands', () => {\n  assert.throws(() => run(['mean']), UsageError)\n  assert.throws(() => run(['mean', '1', 'x']), UsageError)\n})\ntest('help lists it', () => assert.match(run(['help']), /^mean /m))\n`
    )
};

export const TASKS: EvalTask[] = [rangeTask, slugTask, renameTask, needleTask, answerTask, stateTask, cacheTask, raceTask, conventionTask];
