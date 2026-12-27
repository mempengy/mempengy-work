import { sendMessage } from './support/app-window';
import { expect, test } from './support/fixtures';
import { userSays } from './support/model-stub';

test('a refused request is shown, and the next message works', async ({ app, stub }) => {
  stub.on({ name: 'refused', match: userSays('First try'), reply: { status: 400 } });
  stub.on({ name: 'works', match: userSays('Second try'), reply: { text: 'That one worked.' } });
  const main = app.page.getByRole('main');

  await sendMessage(app.page, 'First try');
  await expect(main.getByText('400 Scripted failure')).toBeVisible();
  await sendMessage(app.page, 'Second try');
  await expect(main.getByText('That one worked.')).toBeVisible();
});

test('a passing server error is retried without the user doing anything', async ({ app, stub }) => {
  stub.on({ name: 'unavailable once', times: 1, match: userSays('Hello'), reply: { status: 503 } });
  stub.on({ name: 'recovered', match: userSays('Hello'), reply: { text: 'Back again.' } });
  const main = app.page.getByRole('main');

  await sendMessage(app.page, 'Hello');
  await expect(main.getByText('Back again.')).toBeVisible();
  await expect(main.getByText('Scripted failure')).toHaveCount(0);
});
