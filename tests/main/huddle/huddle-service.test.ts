import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ThreadStore } from '../../../src/main/db'
import { HuddleStore } from '../../../src/main/huddle/store'
import { HuddleService } from '../../../src/main/huddle/service'
import { HUDDLE_POST_LIMIT, PRESET_HATS } from '../../../src/shared/huddle/hats'

/** Records what the service starts and stops. A thread is busy only when a test says so. */
class FakeRuns {
  starts: [string, string][] = []
  stops: string[] = []
  busy = new Set<string>()
  start(threadId: string, text: string) {
    this.starts.push([threadId, text])
  }
  stop(threadId: string) {
    this.stops.push(threadId)
  }
  isBusy(threadId: string) {
    return this.busy.has(threadId)
  }
}

function setup() {
  const threads = new ThreadStore(':memory:')
  const parent = threads.create(null, 'm', 'Chat')
  const runs = new FakeRuns()
  const summary = { text: 'Decided: ship.' }
  const spent = { n: 0 }
  const events: { threadId: string; ev: { type: string; [k: string]: unknown } }[] = []
  const huddles = new HuddleStore(threads.db)
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: () => [] },
    comments: { add: () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: () => undefined, list: () => [] },
    runs,
    usage: () => spent.n,
    personaName: () => 'Pengy',
    summaryOf: () => summary.text,
    emit: (threadId, ev) => events.push({ threadId, ev })
  })
  const hat = (id: string) => PRESET_HATS.find((h) => h.id === id)!.id
  /** The member thread for a hat, by name. */
  const memberOf = (name: string) => huddles.memberByName(huddles.active(parent.id)!.id, name)!.threadId
  return { threads, parent, runs, huddles, service, hat, memberOf, summary, events, spent }
}

test('an ask wakes an idle member with the question, formatted as a message from the asker', () => {
  const { parent, runs, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review the price', [hat('critic'), hat('legal')])
  const legal = memberOf('Legal')
  const critic = memberOf('Critic')
  service.onTurnEnd(critic)
  service.onTurnEnd(legal)
  runs.starts = []
  service.ask(critic, 'Legal', 'Is the clause binding?')
  assert.equal(runs.starts.length, 1)
  assert.equal(runs.starts[0][0], legal)
  assert.match(runs.starts[0][1], /^\[Huddle\] Critic asks you in thread \d+:\nIs the clause binding\?$/)
  assert.equal(huddles.member(legal)!.status, 'running')
})

test('a busy member gets the message through its inbox at its next step, not as a second run', () => {
  const { parent, runs, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review', [hat('critic'), hat('legal')])
  const legal = memberOf('Legal')
  const critic = memberOf('Critic')
  service.onTurnEnd(critic)
  service.onTurnEnd(legal)
  runs.starts = []
  runs.busy.add(legal)
  service.ask(critic, 'Legal', 'Check the term?')
  assert.equal(runs.starts.length, 0, 'no second run for a busy member')
  assert.equal(huddles.hasInbox(legal), true)
  const taken = service.inboxFor(legal)
  assert.equal(taken.length, 1)
  assert.match(taken[0], /asks you/)
  assert.equal(huddles.hasInbox(legal), false)
})

test('a fourth runnable member waits in queue and starts when a running one ends', () => {
  const { parent, runs, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review', [hat('critic'), hat('finance'), hat('legal'), hat('researcher')])
  const huddleId = huddles.active(parent.id)!.id
  const researcher = memberOf('Researcher')
  const critic = memberOf('Critic')
  assert.equal(huddles.members(huddleId).find((m) => m.threadId === researcher)!.status, 'queued')
  assert.ok(!runs.starts.some(([t]) => t === researcher))
  service.onTurnEnd(critic)
  assert.ok(runs.starts.some(([t]) => t === researcher), 'the queued member starts once one ends')
  assert.equal(huddles.members(huddleId).find((m) => m.threadId === researcher)!.status, 'running')
})

test('a thread stops taking replies at its limit, and the facilitator is told once it is full', () => {
  const { parent, runs, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review', [hat('critic'), hat('legal')])
  const legal = memberOf('Legal')
  const critic = memberOf('Critic')
  service.onTurnEnd(critic)
  service.onTurnEnd(legal)
  const root = service.ask(critic, 'Legal', 'q1')
  service.reply(legal, root.id, 'a1')
  service.reply(critic, root.id, 'a2')
  service.reply(legal, root.id, 'a3')
  assert.equal(huddles.threadLength(root.id), 4)
  assert.throws(() => service.reply(critic, root.id, 'a4'), /has reached its limit/)
  assert.equal(huddles.thread(root.id).length, 4)
  assert.ok(runs.starts.some(([t, text]) => t === parent.id && text.includes(`Thread ${root.id}`) && text.includes('is full')), 'the facilitator was sent the full-thread notice')
})

test('a question deeper than the limit is refused', () => {
  const { parent, service, hat, memberOf } = setup()
  service.start(parent.id, 'Review', [hat('critic'), hat('legal')])
  const legal = memberOf('Legal')
  const critic = memberOf('Critic')
  service.onTurnEnd(critic)
  service.onTurnEnd(legal)
  for (let i = 0; i < 6; i++) {
    const from = i % 2 === 0 ? critic : legal
    const to = i % 2 === 0 ? 'Legal' : 'Critic'
    service.ask(from, to, `step ${i + 1}`)
    service.inboxFor(i % 2 === 0 ? legal : critic) // the other member reads it and is now one step deeper
  }
  assert.throws(() => service.ask(critic, 'Legal', 'step 7'), /gone too deep/)
})

test('a member cannot ask itself, and an unknown name lists the members', () => {
  const { parent, service, hat, memberOf } = setup()
  service.start(parent.id, 'Review', [hat('critic'), hat('legal')])
  const critic = memberOf('Critic')
  assert.throws(() => service.ask(critic, 'Critic', 'hi'), /cannot ask yourself/)
  assert.throws(() => service.ask(critic, 'Nobody', 'hi'), /Members: Critic, Legal/)
})

test('a huddle cannot start twice in one chat, and each expert joins once', () => {
  const { parent, service, hat } = setup()
  service.start(parent.id, 'Review', [hat('critic')])
  assert.throws(() => service.start(parent.id, 'Again', [hat('legal')]), /already has a huddle/)
  assert.throws(() => service.addMember(parent.id, hat('critic')), /already in this huddle/)
})

test('ending waits for every member to report, then asks the facilitator for the summary and records it', () => {
  const { parent, runs, service, hat, memberOf, huddles, summary } = setup()
  service.start(parent.id, 'Review', [hat('critic'), hat('legal')])
  const huddleId = huddles.active(parent.id)!.id
  const critic = memberOf('Critic')
  const legal = memberOf('Legal')
  runs.starts = []
  service.end(huddleId, 'user')
  assert.equal(huddles.get(huddleId)!.status, 'ending')
  assert.ok(runs.starts.some(([t, text]) => t === critic && text.includes('Wrapping up')))
  assert.ok(!runs.starts.some(([, text]) => text.includes('Write the summary')), 'no summary before the members report')
  service.done(critic, 'Checked.')
  assert.ok(!runs.starts.some(([, text]) => text.includes('Write the summary')))
  service.done(legal, 'Checked too.')
  assert.ok(runs.starts.some(([t, text]) => t === parent.id && text.includes('Write the summary')), 'the summary is asked for')
  service.onTurnEnd(parent.id)
  assert.equal(huddles.get(huddleId)!.status, 'ended')
  assert.equal(huddles.get(huddleId)!.summary, summary.text)
})

test('stopping pauses the huddle, stops running members and writes no summary', () => {
  const { parent, runs, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review', [hat('critic'), hat('legal')])
  const huddleId = huddles.active(parent.id)!.id
  const critic = memberOf('Critic')
  const legal = memberOf('Legal')
  runs.starts = []
  service.stopAll(huddleId)
  assert.equal(huddles.get(huddleId)!.status, 'paused')
  assert.deepEqual(runs.stops.sort(), [critic, legal].sort())
  assert.ok(!runs.starts.some(([, text]) => text.includes('Write the summary')))
})

test('resuming a pause restarts the members that were stopped, and only them', () => {
  const { parent, runs, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review', [hat('critic'), hat('legal')])
  const huddleId = huddles.active(parent.id)!.id
  const critic = memberOf('Critic')
  service.stopAll(huddleId)
  runs.starts = []
  service.resume(huddleId)
  assert.equal(huddles.get(huddleId)!.status, 'running')
  assert.ok(runs.starts.some(([t, text]) => t === critic && text.includes('Resumed. Continue where you stopped.')))
  assert.equal(runs.starts.filter(([, text]) => text.includes('Resumed.')).length, 2)
})

test('removing the last member ends the huddle', () => {
  const { parent, service, hat, huddles, summary } = setup()
  service.start(parent.id, 'Review', [hat('critic')])
  const huddleId = huddles.active(parent.id)!.id
  service.remove(parent.id, 'Critic')
  assert.ok(huddles.get(huddleId)!.status === 'ending' || huddles.get(huddleId)!.status === 'ended')
  service.onTurnEnd(parent.id)
  assert.equal(huddles.get(huddleId)!.status, 'ended')
  assert.equal(huddles.get(huddleId)!.summary, summary.text)
})

test('the window hears the huddle state, the members\' messages, and what a member is doing', () => {
  const { parent, service, hat, memberOf, events } = setup()
  service.start(parent.id, 'Review', [hat('critic'), hat('legal')])
  const states = events.filter((e) => e.ev.type === 'huddle_state')
  assert.ok(states.length > 0)
  const last = states[states.length - 1].ev.huddle as unknown as { status: string; members: { name: string; initials: string }[] }
  assert.equal(last.status, 'running')
  assert.deepEqual(last.members.map((m) => [m.name, m.initials]), [['Critic', 'Cr'], ['Legal', 'L']])
  const critic = memberOf('Critic')
  const legal = memberOf('Legal')
  service.ask(critic, 'Legal', 'Is it binding?')
  const post = events.find((e) => e.ev.type === 'huddle_post')!
  assert.equal(post.threadId, parent.id)
  assert.equal(post.ev.name, 'Critic')
  assert.deepEqual(post.ev.mentions, ['Legal'])
  service.onEvent(legal, { type: 'tool_start', ns: [], call: { id: 'c1', name: 'huddle_ask', args: { member: 'Critic' } } } as never)
  const after = events.filter((e) => e.ev.type === 'huddle_state').pop()!.ev.huddle as unknown as { members: { name: string; doing: string }[] }
  assert.equal(after.members.find((m) => m.name === 'Legal')!.doing, 'waiting on Critic')
})

test('the window reads the huddle, its member names, and can speak to one member', () => {
  const { parent, service, hat, memberOf, runs } = setup()
  assert.equal(service.info(parent.id), null)
  service.start(parent.id, 'Review', [hat('critic')])
  const info = service.info(parent.id)!
  assert.equal(info.status, 'running')
  assert.deepEqual(info.members.map((m) => m.name), ['Critic'])
  const critic = memberOf('Critic')
  assert.deepEqual(service.memberNames(parent.id), { [critic]: 'Critic' })
  runs.starts = []
  service.tell(parent.id, 'Critic', 'Focus on the price.')
  assert.ok(runs.starts.some(([t, text]) => t === critic && text.includes('[Huddle] The user says to you:\nFocus on the price.')))
})

test('the facilitator-only setup sends a question to the facilitator, not the member', () => {
  const threads = new ThreadStore(':memory:')
  const parent = threads.create(null, 'm', 'Chat')
  const huddles = new HuddleStore(threads.db)
  const started: string[] = []
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: () => [] },
    comments: { add: () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: () => undefined, list: () => [] },
    runs: { start: (t) => void started.push(t), stop: () => undefined, isBusy: () => false },
    usage: () => 0,
    personaName: () => 'Pengy'
  }, { directThreads: false, blindRound: true, threadLimit: 4 })
  service.start(parent.id, 'Review', [PRESET_HATS.find((h) => h.id === 'critic')!.id, PRESET_HATS.find((h) => h.id === 'legal')!.id])
  const critic = huddles.memberByName(huddles.active(parent.id)!.id, 'Critic')!.threadId
  const legal = huddles.memberByName(huddles.active(parent.id)!.id, 'Legal')!.threadId
  started.length = 0
  service.ask(critic, 'Legal', 'Is it binding?')
  assert.ok(!started.includes(legal), 'Legal is not woken directly')
  assert.ok(started.includes(parent.id), 'the facilitator hears it')
  assert.ok(huddles.floor(huddles.active(parent.id)!.id).some((m) => m.body.includes('wants to ask Legal: Is it binding?')))
})

test('with the blind round off, a member joining later gets the floor so far in its brief', () => {
  const threads = new ThreadStore(':memory:')
  const parent = threads.create(null, 'm', 'Chat')
  const huddles = new HuddleStore(threads.db)
  const started: [string, string][] = []
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: () => [] },
    comments: { add: () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: () => undefined, list: () => [] },
    runs: { start: (t, text) => void started.push([t, text]), stop: () => undefined, isBusy: () => false },
    usage: () => 0,
    personaName: () => 'Pengy'
  }, { directThreads: true, blindRound: false, threadLimit: 4 })
  service.start(parent.id, 'Review', [PRESET_HATS.find((h) => h.id === 'critic')!.id])
  const critic = huddles.memberByName(huddles.active(parent.id)!.id, 'Critic')!.threadId
  service.post(critic, 'My first take.')
  service.addMember(parent.id, PRESET_HATS.find((h) => h.id === 'legal')!.id)
  const legal = huddles.memberByName(huddles.active(parent.id)!.id, 'Legal')!.threadId
  assert.ok(started.some(([t, text]) => t === legal && text.includes('So far:') && text.includes('My first take.')))
})

test('a message over the limit is refused with a pointer to documents', () => {
  const threads = new ThreadStore(':memory:')
  const parent = threads.create(null, 'm', 'Chat')
  const huddles = new HuddleStore(threads.db)
  const service = new HuddleService({
    huddles,
    threads,
    artifacts: { list: () => [] },
    comments: { add: () => ({ id: 1 }) as never, reply: () => ({}) as never, resolve: () => undefined, list: () => [] },
    runs: { start: () => undefined, stop: () => undefined, isBusy: () => false },
    usage: () => 0,
    personaName: () => 'Pengy'
  }, { directThreads: true, blindRound: false, threadLimit: 4 })
  service.start(parent.id, 'Review', [PRESET_HATS.find((h) => h.id === 'critic')!.id])
  const critic = huddles.memberByName(huddles.active(parent.id)!.id, 'Critic')!.threadId
  assert.throws(() => service.post(critic, 'x'.repeat(HUDDLE_POST_LIMIT + 1)), /document/)
  assert.ok(service.post(critic, 'See [[doc:3|Review]]: the main risk is the survey.').id)
})

test('while the huddle is ending, members cannot wake each other, and a finished run does not start again', () => {
  const { parent, runs, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review the price', [hat('critic'), hat('legal')])
  const critic = memberOf('Critic')
  const legal = memberOf('Legal')
  service.onTurnEnd(critic)
  service.onTurnEnd(legal)
  service.end(huddles.active(parent.id)!.id, 'user')
  runs.starts = []
  // Critic answers the wrap-up request while asking Legal something: Legal must not be woken for it.
  service.ask(critic, 'Legal', 'One more thing?')
  assert.equal(runs.starts.filter(([t]) => t === legal).length, 0)
  // Critic's run ends with nothing reported: it is finished, not restarted.
  service.onTurnEnd(critic)
  assert.equal(huddles.member(critic)!.status, 'done')
  assert.equal(runs.starts.filter(([t]) => t === critic).length, 0)
})

test('a huddle the last session left running is paused at start-up, and its working members are idle', () => {
  const { parent, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review the price', [hat('critic')])
  const critic = memberOf('Critic')
  assert.equal(huddles.member(critic)!.status, 'running')
  service.recover()
  assert.equal(huddles.active(parent.id)!.status, 'paused')
  assert.equal(huddles.member(critic)!.status, 'idle')
})

test('force stop stops every run, asks for no summary and ends the huddle at once', () => {
  const { parent, runs, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review the price', [hat('critic'), hat('legal')])
  const critic = memberOf('Critic')
  const legal = memberOf('Legal')
  runs.busy.add(critic).add(parent.id)
  runs.starts = []
  service.end(huddles.active(parent.id)!.id, 'user')
  const id = huddles.active(parent.id)!.id
  service.forceStop(id)
  assert.equal(huddles.get(id)!.status, 'ended')
  assert.ok(runs.stops.includes(critic) && runs.stops.includes(parent.id))
  assert.equal(huddles.member(legal)!.status, 'blocked')
  assert.ok(!runs.starts.some(([, text]) => /write the summary/i.test(text)), 'no summary is requested')
})

test('while the huddle is ending, the user can still speak to a member and it answers', () => {
  const { parent, runs, service, hat, memberOf, huddles } = setup()
  service.start(parent.id, 'Review the price', [hat('critic'), hat('legal')])
  const critic = memberOf('Critic')
  service.onTurnEnd(critic)
  service.end(huddles.active(parent.id)!.id, 'user')
  runs.starts = []
  service.tell(parent.id, 'Critic', 'What did you mean?')
  assert.ok(runs.starts.some(([t, text]) => t === critic && /What did you mean/.test(text)))
})

test('a model call is refused once the huddle has used its budget, even mid-run, and the huddle pauses', () => {
  const { parent, service, hat, memberOf, huddles, spent } = setup()
  const h = service.start(parent.id, 'Review', [hat('critic'), hat('legal')])
  const legal = memberOf('Legal')
  const critic = memberOf('Critic')
  assert.equal(service.overBudget(legal), false)
  spent.n = h.budgetTokens
  assert.equal(service.overBudget(legal), true, 'the call that finds the budget spent is refused')
  assert.equal(huddles.get(h.id)!.status, 'paused')
  assert.equal(service.overBudget(critic), true, 'a member still mid-step is refused too')
  assert.equal(service.overBudget(parent.id), true, 'and so is the facilitator')
  service.keepGoing(h.id)
  spent.n = 0
  assert.equal(service.overBudget(legal), false, 'after Keep going the calls run again')
})
