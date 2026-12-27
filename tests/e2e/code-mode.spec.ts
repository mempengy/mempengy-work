/** A Code chat works in a folder on this computer. Only the Desktop, working locally, can add one. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sendMessage } from './support/app-window';
import { expect, test } from './support/fixtures';
import { toolReturned, userSays } from './support/model-stub';

test('the agent edits a file in the chosen folder, and the change is listed', async ({ app, stub }, testInfo) => {
  test.skip(app.mode !== 'desktop-local', 'A folder can only be added on the Desktop, working locally');
  const folder = testInfo.outputPath('shop');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'config.js'), 'export const port = 3000;\n');
  // The folder dialog belongs to the operating system, which no test can drive.
  await app.desktop!.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
  }, folder);

  stub.on({ name: 'read', match: userSays('Move to port 8080'), reply: { toolCalls: [{ name: 'read_file', args: { file_path: '/config.js' } }] } });
  stub.on({
    name: 'edit',
    match: toolReturned('port = 3000'),
    reply: { toolCalls: [{ name: 'edit_file', args: { file_path: '/config.js', old_string: '3000', new_string: '8080' } }] }
  });
  stub.on({ name: 'finish', match: (request) => request.lastRole === 'tool', reply: { text: 'The port is now 8080.' } });
  const main = app.page.getByRole('main');

  await app.page.getByRole('tab', { name: 'Code' }).click();
  await main.getByRole('button', { name: 'Choose a project folder' }).click();
  await app.page.getByRole('menuitem', { name: 'Add project folder…' }).click();
  await sendMessage(app.page, 'Move to port 8080');

  await expect(main.getByText('The port is now 8080.')).toBeVisible();
  expect(readFileSync(join(folder, 'config.js'), 'utf8')).toBe('export const port = 8080;\n');
  await expect(main.getByText('config.js').first()).toBeVisible();
});

test('a folder cannot be added for work that runs on a server', async ({ app }) => {
  test.skip(app.mode === 'desktop-local', 'The Desktop can add one when working locally');

  await app.page.getByRole('tab', { name: 'Code' }).click();
  await app.page.getByRole('main').getByRole('button', { name: 'Choose a project folder' }).click();
  await expect(app.page.getByRole('menu')).toBeVisible();
  await expect(app.page.getByRole('menuitem', { name: 'Add project folder…' })).toHaveCount(0);
});
