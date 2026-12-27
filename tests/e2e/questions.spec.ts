import { reloadAndReopenChat, sendMessage } from './support/app-window';
import { expect, test } from './support/fixtures';
import { toolReturned, userSays } from './support/model-stub';

test('the agent asks, the user answers by choice and in their own words after a reload, and the run goes on', async ({ app, stub }) => {
  const questions = [
    {
      header: 'Colour',
      question: 'Which colour?',
      options: [
        { label: 'Red', description: 'Warm' },
        { label: 'Blue', description: 'Cool' }
      ]
    },
    { header: 'Name', question: 'What name?', options: [] }
  ];
  stub.on({ name: 'ask', match: userSays('Pick a theme'), reply: { toolCalls: [{ name: 'ask_user', args: { questions } }] } });
  stub.on({ name: 'finish', match: toolReturned('The user answered'), reply: { text: 'Theme noted.' } });
  const main = app.page.getByRole('main');
  const panel = main.getByRole('group', { name: /^Question from/ });

  await sendMessage(app.page, 'Pick a theme');
  await expect(panel.getByText('Which colour?')).toBeVisible();

  await reloadAndReopenChat(app.page);
  await panel.getByRole('radio', { name: /^Blue/ }).click();
  await panel.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(panel.getByText('What name?')).toBeVisible();
  await panel.getByRole('textbox').fill('Harbour');
  await panel.getByRole('button', { name: 'Send answers' }).click();

  await expect(main.getByText('Theme noted.')).toBeVisible();
  const answers = stub.requests.find(toolReturned('The user answered'))?.lastText;
  expect(answers).toContain('Which colour? → Blue');
  expect(answers).toContain('What name? → (own words) Harbour');
});
