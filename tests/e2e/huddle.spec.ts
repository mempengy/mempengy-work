/**
 * A two-expert huddle: one expert asks the other a question and posts what it learned. The experts run at the same time,
 * so every rule picks its request by who is asking and what the app sent, never by order of arrival.
 */
import { enableExperimentalFeature, sendMessage } from './support/app-window';
import { expect, test } from './support/fixtures';
import type { ModelRequest, ModelStub } from './support/model-stub';

const isExpert = (request: ModelRequest, name: string) => request.system.includes(`You are ${name}.`) || request.system.includes(`You are the ${name}.`);
const isFacilitator = (request: ModelRequest) => request.toolNames.includes('huddle_start');

function scriptHuddle(stub: ModelStub) {
  stub.on({
    name: 'facilitator proposes the huddle',
    times: 1,
    match: (request) => isFacilitator(request) && request.lastRole === 'user',
    reply: {
      toolCalls: [
        {
          name: 'huddle_start',
          args: { title: 'Price check', goal: 'Settle the price', hats: ['critic', 'legal'], first_take: ['critic', 'legal'] }
        }
      ]
    }
  });
  stub.on({ name: 'facilitator stays silent', match: isFacilitator, reply: { text: '[silent]' } });

  stub.on({
    name: 'Critic answers Legal',
    times: 1,
    match: (request) => isExpert(request, 'Critic') && /Legal asks you in thread \d+/.test(request.transcript),
    reply: (request) => ({
      toolCalls: [
        {
          name: 'huddle_reply',
          args: { thread_id: Number(request.transcript.match(/Legal asks you in thread (\d+)/)![1]), text: 'Small teams would leave.' }
        }
      ]
    })
  });
  stub.on({
    name: 'Critic gives a first take',
    times: 1,
    match: (request) => isExpert(request, 'Critic') && request.lastText.includes('Start with your first take'),
    reply: { toolCalls: [{ name: 'huddle_post', args: { text: 'The demand estimate has no source.' } }] }
  });
  stub.on({
    name: 'Legal asks Critic',
    times: 1,
    match: (request) => isExpert(request, 'Legal') && request.lastText.includes('Start with your first take'),
    reply: { toolCalls: [{ name: 'huddle_ask', args: { member: 'Critic', question: 'Who is hurt by a higher price?' } }] }
  });
  stub.on({
    name: 'Legal posts the answer',
    times: 1,
    match: (request) => isExpert(request, 'Legal') && request.transcript.includes('Small teams would leave.'),
    reply: { toolCalls: [{ name: 'huddle_post', args: { text: 'Keep the current price for small teams.' } }] }
  });
  stub.on({
    name: 'an expert ends its turn',
    match: (request) => isExpert(request, 'Critic') || isExpert(request, 'Legal'),
    reply: { text: '[silent]' }
  });
}

test('two experts question each other and report to the chat', async ({ app, stub }) => {
  scriptHuddle(stub);
  const main = app.page.getByRole('main').first();

  await enableExperimentalFeature(app.page, 'Huddle');
  await sendMessage(app.page, '/huddle');
  await expect(app.page.getByRole('button', { name: 'Huddle', exact: true })).toBeVisible();
  await sendMessage(app.page, 'Should we raise the price?');

  // Nothing starts before the user says so.
  await expect(main.getByText('Pengy proposes a Huddle session')).toBeVisible();
  expect(stub.requests.filter((request) => isExpert(request, 'Critic'))).toHaveLength(0);
  await main.getByRole('button', { name: 'Start huddle' }).click();

  await expect(main.getByText('The demand estimate has no source.')).toBeVisible();
  await expect(main.getByText('Keep the current price for small teams.')).toBeVisible();
  await expect(main.getByText('Everyone is idle')).toBeVisible();
  await expect(main.getByText('[silent]')).toHaveCount(0);

  // Legal's question reached Critic, and Critic's answer reached Legal.
  expect(stub.requests.map((request) => request.rule)).toEqual(expect.arrayContaining(['Critic answers Legal', 'Legal posts the answer']));
});
