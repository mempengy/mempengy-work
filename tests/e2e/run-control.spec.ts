/** What the user can do while a reply is still arriving: stop it, or line up the next message. */
import { composer, sendMessage } from './support/app-window';
import { expect, test } from './support/fixtures';
import { userSays } from './support/model-stub';

/** A promise that stays pending until `release` is called. */
function gate() {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));

  return { held, release };
}

test('stopping a run keeps the partial reply, and the chat carries on', async ({ app, stub }) => {
  stub.on({ name: 'long', match: userSays('Tell a long story'), reply: { text: 'Once upon a time there lived', hold: gate().held } });
  stub.on({ name: 'next', match: userSays('Never mind'), reply: { text: 'Dropped it.' } });
  const main = app.page.getByRole('main');

  await sendMessage(app.page, 'Tell a long story');
  // The window holds back the newest word while more may be coming.
  await expect(main.getByText(/^Once upon a time/)).toBeVisible();
  await main.getByRole('button', { name: 'Stop', exact: true }).click();

  await expect(main.getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
  await expect(main.getByText(/^Once upon a time/)).toBeVisible();
  await sendMessage(app.page, 'Never mind');
  await expect(main.getByText('Dropped it.')).toBeVisible();
});

test('messages sent during a run queue up, can be removed, and go out in order', async ({ app, stub }) => {
  const first = gate();
  stub.on({ name: 'first', match: userSays('One'), reply: { text: 'Working on the first one now', hold: first.held } });
  stub.on({ name: 'second', match: userSays('Two'), reply: { text: 'Answer to two.' } });
  const main = app.page.getByRole('main');

  await sendMessage(app.page, 'One');
  await expect(main.getByText(/^Working on the first/)).toBeVisible();
  await sendMessage(app.page, 'Two');
  await sendMessage(app.page, 'Three');
  await expect(main.getByText('Queued · 2')).toBeVisible();
  await expect(composer(app.page)).toHaveValue('');

  await main.getByRole('button', { name: 'Remove from queue' }).last().click();
  await expect(main.getByText('Queued · 1')).toBeVisible();
  expect(stub.requests.filter(userSays('Two'))).toHaveLength(0);

  first.release();
  await expect(main.getByText('Answer to two.')).toBeVisible();
  expect(stub.requests.filter(userSays('Three'))).toHaveLength(0);
});
