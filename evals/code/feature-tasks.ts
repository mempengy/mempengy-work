/** Tasks whose change spans several files: what planning on one model and editing on another is measured on. */
import { all, check, pkg, read, withHiddenTests, type EvalTask } from './checks';

/** Keeps the backslashes of the code inside it. */
const js = String.raw;

const testHead = js`const test = require('node:test')
const assert = require('node:assert/strict')
`;

const priorityTask: EvalTask = {
  id: 'field-through-layers',
  about: 'add one field to the model, its storage, the command line and the listing, keeping old data readable',
  files: {
    'package.json': pkg,
    'src/todo.js': js`function create(title) {
  return { title, done: false }
}
module.exports = { create }
`,
    'src/store.js': js`const save = (todos) => todos.map((t) => (t.done ? '1' : '0') + '|' + t.title).join('\n')
const load = (text) => text.split('\n').filter(Boolean).map((line) => ({ done: line[0] === '1', title: line.slice(2) }))
module.exports = { save, load }
`,
    'src/format.js': js`const format = (todos) => todos.map((t) => (t.done ? '[x] ' : '[ ] ') + t.title).join('\n')
module.exports = { format }
`,
    'src/cli.js': js`const { create } = require('./todo')
const { format } = require('./format')
function run(todos, [command, ...args]) {
  if (command === 'add') return [...todos, create(args.join(' '))]
  if (command === 'list') return format(todos)
  throw new Error('unknown command: ' + command)
}
module.exports = { run }
`,
    'test/cli.test.js':
      testHead +
      js`const { run } = require('../src/cli')
test('add and list', () => assert.equal(run(run([], ['add', 'Buy', 'milk']), ['list']), '[ ] Buy milk'))
`
  },
  prompt:
    'Give todos a priority: "low", "normal" or "high", "normal" when not given. "add --priority high Buy milk" sets it (the flag comes right after "add"), and any other value throws an Error. "list" shows high ones first, then normal, then low, keeping the order within each, and puts "! " before the title of a high one ("[ ] ! Buy milk"). The priority is saved and loaded by src/store.js, and lines saved before this change load as "normal".',
  solution: {
    'src/todo.js': js`const PRIORITIES = ['high', 'normal', 'low']
function create(title, priority = 'normal') {
  if (!PRIORITIES.includes(priority)) throw new Error('unknown priority: ' + priority)
  return { title, done: false, priority }
}
module.exports = { create, PRIORITIES }
`,
    'src/store.js': js`const save = (todos) => todos.map((t) => (t.done ? '1' : '0') + '|' + (t.priority === 'normal' ? '' : t.priority + '\t') + t.title).join('\n')
function parse(line) {
  const rest = line.slice(2)
  const tagged = /^(high|low)\t(.*)$/.exec(rest)
  return { done: line[0] === '1', title: tagged ? tagged[2] : rest, priority: tagged ? tagged[1] : 'normal' }
}
const load = (text) => text.split('\n').filter(Boolean).map(parse)
module.exports = { save, load }
`,
    'src/format.js': js`const { PRIORITIES } = require('./todo')
const format = (todos) =>
  [...todos]
    .sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority))
    .map((t) => (t.done ? '[x] ' : '[ ] ') + (t.priority === 'high' ? '! ' : '') + t.title)
    .join('\n')
module.exports = { format }
`,
    'src/cli.js': js`const { create } = require('./todo')
const { format } = require('./format')
function run(todos, [command, ...args]) {
  if (command === 'add') {
    const flagged = args[0] === '--priority'
    return [...todos, create(args.slice(flagged ? 2 : 0).join(' '), flagged ? args[1] : undefined)]
  }
  if (command === 'list') return format(todos)
  throw new Error('unknown command: ' + command)
}
module.exports = { run }
`
  },
  verify: (dir) =>
    withHiddenTests(
      dir,
      js`const { run } = require('../src/cli')
const { save, load } = require('../src/store')
const add = (todos, ...args) => run(todos, ['add', ...args])
test('order and marks', () => {
  let todos = add([], '--priority', 'low', 'c')
  todos = add(todos, 'b')
  todos = add(todos, '--priority', 'high', 'a')
  todos = add(todos, 'b2')
  assert.equal(run(todos, ['list']), '[ ] ! a\n[ ] b\n[ ] b2\n[ ] c')
})
test('a bad priority is refused', () => assert.throws(() => add([], '--priority', 'urgent', 'x'), Error))
test('saved and loaded', () => {
  const todos = add(add([], '--priority', 'high', 'a|b'), 'plain')
  assert.deepEqual(load(save(todos)).map((t) => [t.title, t.priority]), [['a|b', 'high'], ['plain', 'normal']])
})
test('old lines still load', () => assert.deepEqual(load('1|Buy milk'), [{ done: true, title: 'Buy milk', priority: 'normal' }]))
`
    )
};

const currencyTask: EvalTask = {
  id: 'change-signature-callers',
  about: 'change what a shared function takes and follow it into every caller, including one that must now group',
  files: {
    'package.json': pkg,
    'src/money.js': js`const format = (cents) => '$' + (cents / 100).toFixed(2)
module.exports = { format }
`,
    'src/invoice.js': js`const { format } = require('./money')
const invoice = (order) => 'Invoice ' + order.id + ': ' + format(order.total)
module.exports = { invoice }
`,
    'src/email.js': js`const { format } = require('./money')
const receipt = (order) => 'Thanks! You paid ' + format(order.total) + '.'
module.exports = { receipt }
`,
    'src/report.js': js`const { format } = require('./money')
const revenue = (orders) => 'Revenue: ' + format(orders.reduce((sum, o) => sum + o.total, 0))
module.exports = { revenue }
`,
    'test/money.test.js':
      testHead +
      js`const { invoice } = require('../src/invoice')
test('euro invoice', () => assert.equal(invoice({ id: 7, total: 1250, currency: 'EUR' }), 'Invoice 7: €12.50'))
`
  },
  prompt:
    'Orders now have a "currency": "USD", "EUR" or "JPY". Make format take it as its second argument: "$12.50", "€12.50", and for JPY, whose total is already in whole yen, "¥1250". Any other currency throws an Error. Invoices and receipts use the order\'s currency. The revenue line must never add different currencies together: list one total per currency, in the order each first appears, as "Revenue: $3.00, €2.00", and "Revenue: none" without orders.',
  solution: {
    'src/money.js': js`const FORMATS = { USD: (n) => '$' + (n / 100).toFixed(2), EUR: (n) => '€' + (n / 100).toFixed(2), JPY: (n) => '¥' + n }
function format(total, currency) {
  if (!Object.hasOwn(FORMATS, currency)) throw new Error('unknown currency: ' + currency)
  return FORMATS[currency](total)
}
module.exports = { format }
`,
    'src/invoice.js': js`const { format } = require('./money')
const invoice = (order) => 'Invoice ' + order.id + ': ' + format(order.total, order.currency)
module.exports = { invoice }
`,
    'src/email.js': js`const { format } = require('./money')
const receipt = (order) => 'Thanks! You paid ' + format(order.total, order.currency) + '.'
module.exports = { receipt }
`,
    'src/report.js': js`const { format } = require('./money')
function revenue(orders) {
  const totals = new Map()
  for (const o of orders) totals.set(o.currency, (totals.get(o.currency) ?? 0) + o.total)
  return 'Revenue: ' + ([...totals].map(([currency, total]) => format(total, currency)).join(', ') || 'none')
}
module.exports = { revenue }
`
  },
  verify: (dir) =>
    withHiddenTests(
      dir,
      js`const { format } = require('../src/money')
const { receipt } = require('../src/email')
const { revenue } = require('../src/report')
test('formats', () => {
  assert.equal(format(1250, 'USD'), '$12.50')
  assert.equal(format(1250, 'JPY'), '¥1250')
  assert.throws(() => format(1, 'GBP'), Error)
})
test('receipt', () => assert.equal(receipt({ total: 500, currency: 'JPY' }), 'Thanks! You paid ¥500.'))
test('revenue', () => {
  const orders = [{ total: 100, currency: 'USD' }, { total: 200, currency: 'EUR' }, { total: 200, currency: 'USD' }]
  assert.equal(revenue(orders), 'Revenue: $3.00, €2.00')
  assert.equal(revenue([]), 'Revenue: none')
})
`
    )
};

const HANDLERS = ['src/signup.js', 'src/invite.js', 'src/profile.js'];

const validationTask: EvalTask = {
  id: 'one-rule-for-three',
  about: 'replace three different checks with one shared one, and use it in all three places',
  files: {
    'package.json': pkg,
    'src/signup.js': js`function signup(users, email) {
  if (!email.includes('@')) throw new Error('bad email')
  users.push({ email })
}
module.exports = { signup }
`,
    'src/invite.js': js`function invite(invites, email) {
  if (!/.+@.+/.test(email)) throw new Error('bad email')
  invites.push(email.trim())
}
module.exports = { invite }
`,
    'src/profile.js': js`function changeEmail(user, email) {
  if (email === '') throw new Error('bad email')
  return { ...user, email: email.toLowerCase() }
}
module.exports = { changeEmail }
`,
    'test/signup.test.js':
      testHead +
      js`const { signup } = require('../src/signup')
test('stored trimmed and lower case', () => {
  const users = []
  signup(users, '  Ann@Example.COM ')
  assert.deepEqual(users, [{ email: 'ann@example.com' }])
})
`
  },
  prompt:
    'Signup, invite and change of email each check addresses their own way. Put one function, normalizeEmail(input), in src/validate.js and use it in all three. It trims and lower-cases, then requires exactly one "@", something before it, a domain after it with a dot that is neither first nor last, and no spaces. It returns the address, or throws the ValidationError class exported by the same file.',
  solution: {
    'src/validate.js': js`class ValidationError extends Error {}
function normalizeEmail(input) {
  const email = String(input).trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s.][^@\s]*\.[^@\s]*[^@\s.]$/.test(email)) throw new ValidationError('bad email')
  return email
}
module.exports = { normalizeEmail, ValidationError }
`,
    'src/signup.js': js`const { normalizeEmail } = require('./validate')
function signup(users, email) {
  users.push({ email: normalizeEmail(email) })
}
module.exports = { signup }
`,
    'src/invite.js': js`const { normalizeEmail } = require('./validate')
function invite(invites, email) {
  invites.push(normalizeEmail(email))
}
module.exports = { invite }
`,
    'src/profile.js': js`const { normalizeEmail } = require('./validate')
function changeEmail(user, email) {
  return { ...user, email: normalizeEmail(email) }
}
module.exports = { changeEmail }
`
  },
  verify: async (dir) => {
    const apart = HANDLERS.filter((file) => !/require\(['"]\.\/validate(\.js)?['"]\)/.test(read(dir, file)));

    return all(
      check(!apart.length, `not using src/validate.js: ${apart.join(', ')}`),
      await withHiddenTests(
        dir,
        js`const { normalizeEmail, ValidationError } = require('../src/validate')
const { invite } = require('../src/invite')
const { changeEmail } = require('../src/profile')
const { signup } = require('../src/signup')
test('rules', () => {
  assert.equal(normalizeEmail(' A@b.Co '), 'a@b.co')
  for (const bad of ['', 'a', '@b.co', 'a@', 'a@b', 'a@.co', 'a@b.', 'a@@b.co', 'a b@c.co']) assert.throws(() => normalizeEmail(bad), ValidationError, bad)
})
test('all three refuse the same', () => {
  assert.throws(() => signup([], 'a@b'), ValidationError)
  assert.throws(() => invite([], 'a@b'), ValidationError)
  assert.throws(() => changeEmail({}, 'a@b'), ValidationError)
})
test('all three store the same', () => {
  const invites = []
  invite(invites, ' X@Y.io ')
  assert.deepEqual(invites, ['x@y.io'])
  assert.equal(changeEmail({ id: 1 }, ' X@Y.io ').email, 'x@y.io')
})
`
      )
    );
  }
};

const cancelTask: EvalTask = {
  id: 'new-status-everywhere',
  about: 'add an order status and handle it in stock, messages and revenue, not only in the state machine',
  files: {
    'package.json': pkg,
    'src/orders.js': js`const NEXT = { placed: ['paid'], paid: ['shipped'], shipped: [] }
function move(order, status) {
  if (!NEXT[order.status].includes(status)) throw new Error('cannot go from ' + order.status + ' to ' + status)
  return { ...order, status }
}
module.exports = { move }
`,
    'src/inventory.js': js`function reserve(stock, order) {
  if ((stock[order.sku] ?? 0) < order.quantity) throw new Error('out of stock')
  stock[order.sku] -= order.quantity
}
module.exports = { reserve }
`,
    'src/notify.js': js`const MESSAGES = { paid: 'We got your payment.', shipped: 'Your order is on its way.' }
const message = (order) => MESSAGES[order.status]
module.exports = { message }
`,
    'src/report.js': js`const revenue = (orders) => orders.filter((o) => o.status !== 'placed').reduce((sum, o) => sum + o.total, 0)
module.exports = { revenue }
`,
    'src/service.js': js`const { move } = require('./orders')
const { message } = require('./notify')
function advance(order, status, send) {
  const next = move(order, status)
  send(message(next))
  return next
}
module.exports = { advance }
`,
    'test/orders.test.js':
      testHead +
      js`const { move } = require('../src/orders')
test('a paid order can be cancelled', () => assert.equal(move({ status: 'paid' }, 'cancelled').status, 'cancelled'))
`
  },
  prompt:
    'Customers can now cancel. An order that is "placed" or "paid" can move to "cancelled"; a shipped one cannot, and nothing follows "cancelled". Add cancel(order, stock, send) to src/service.js: it moves the order, puts its quantity back into stock[order.sku], sends "Your order was cancelled.", with " You will be refunded." added when it had been paid, and returns the new order. Cancelled orders do not count as revenue.',
  solution: {
    'src/orders.js': js`const NEXT = { placed: ['paid', 'cancelled'], paid: ['shipped', 'cancelled'], shipped: [], cancelled: [] }
function move(order, status) {
  if (!NEXT[order.status].includes(status)) throw new Error('cannot go from ' + order.status + ' to ' + status)
  return { ...order, status }
}
module.exports = { move }
`,
    'src/inventory.js': js`function reserve(stock, order) {
  if ((stock[order.sku] ?? 0) < order.quantity) throw new Error('out of stock')
  stock[order.sku] -= order.quantity
}
function release(stock, order) {
  stock[order.sku] = (stock[order.sku] ?? 0) + order.quantity
}
module.exports = { reserve, release }
`,
    'src/report.js': js`const revenue = (orders) => orders.filter((o) => o.status === 'paid' || o.status === 'shipped').reduce((sum, o) => sum + o.total, 0)
module.exports = { revenue }
`,
    'src/service.js': js`const { move } = require('./orders')
const { message } = require('./notify')
const { release } = require('./inventory')
function advance(order, status, send) {
  const next = move(order, status)
  send(message(next))
  return next
}
function cancel(order, stock, send) {
  const next = move(order, 'cancelled')
  release(stock, order)
  send('Your order was cancelled.' + (order.status === 'paid' ? ' You will be refunded.' : ''))
  return next
}
module.exports = { advance, cancel }
`
  },
  verify: (dir) =>
    withHiddenTests(
      dir,
      js`const { move } = require('../src/orders')
const { cancel } = require('../src/service')
const { revenue } = require('../src/report')
const order = (status) => ({ status, sku: 'a', quantity: 2, total: 10 })
test('where it is allowed', () => {
  assert.equal(move(order('placed'), 'cancelled').status, 'cancelled')
  assert.throws(() => move(order('shipped'), 'cancelled'))
  assert.throws(() => move(order('cancelled'), 'paid'))
})
test('stock and message', () => {
  const stock = { a: 1 }
  const sent = []
  assert.equal(cancel(order('paid'), stock, (m) => sent.push(m)).status, 'cancelled')
  cancel(order('placed'), stock, (m) => sent.push(m))
  assert.equal(stock.a, 5)
  assert.deepEqual(sent, ['Your order was cancelled. You will be refunded.', 'Your order was cancelled.'])
})
test('a refused cancel changes nothing', () => {
  const stock = { a: 1 }
  assert.throws(() => cancel(order('shipped'), stock, () => assert.fail('nothing to send')))
  assert.equal(stock.a, 1)
})
test('revenue', () => assert.equal(revenue([order('paid'), order('shipped'), order('cancelled'), order('placed')]), 20))
`
    )
};

export const featureTasks: EvalTask[] = [priorityTask, currencyTask, validationTask, cancelTask];
