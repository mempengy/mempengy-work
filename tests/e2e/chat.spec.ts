import { sendMessage } from './support/app-window';
import { expect, test } from './support/fixtures';

test('a chat sends a message to the model, shows the streamed reply and keeps it over a reload', async ({ app, stub }) => {
  stub.on({ name: 'greeting', match: (request) => request.lastText === 'Say hello', reply: { text: 'Hello from the scripted model.' } });

  await sendMessage(app.page, 'Say hello');
  await expect(app.page.getByRole('main').getByText('Hello from the scripted model.')).toBeVisible();

  await app.page.reload();
  await app.page.getByRole('button', { name: 'Test chat' }).first().click();
  await expect(app.page.getByRole('main').getByText('Hello from the scripted model.')).toBeVisible();
});
