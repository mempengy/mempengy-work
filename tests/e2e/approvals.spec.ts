/**
 * The user decides on what the agent asks to do. A file write stands for every approval: a command needs the sandbox, which a
 * Linux server does not have.
 */
import { choosePermissionMode, reloadAndReopenChat, sendMessage } from './support/app-window';
import { expect, test } from './support/fixtures';
import { toolReturned, userSays, type ModelStub } from './support/model-stub';

/** The model writes a file when asked, then reads it back, so the spec learns what is really there. */
function scriptWrite(stub: ModelStub) {
  stub.on({
    name: 'write the notes',
    match: userSays('Write the notes'),
    reply: { toolCalls: [{ name: 'write_file', args: { file_path: '/notes.txt', content: 'The launch is on Friday.\n' } }] }
  });
  stub.on({
    name: 'read the notes back',
    times: 1,
    match: (request) => request.lastRole === 'tool',
    reply: { toolCalls: [{ name: 'read_file', args: { file_path: '/notes.txt' } }] }
  });
  stub.on({ name: 'finish', match: (request) => request.lastRole === 'tool', reply: { text: 'Finished with the notes.' } });
}

const lastToolResult = (stub: ModelStub) => stub.requests.filter((request) => request.lastRole === 'tool').at(-1)?.lastText ?? '';

test('an approval waits for the user, survives a reload, and the file is written once allowed', async ({ app, stub }) => {
  scriptWrite(stub);
  const main = app.page.getByRole('main');

  await choosePermissionMode(app.page, 'Ask first');
  await sendMessage(app.page, 'Write the notes');
  await expect(main.getByText('Save “notes.txt”?')).toBeVisible();

  await reloadAndReopenChat(app.page);
  await expect(main.getByText('Save “notes.txt”?')).toBeVisible();
  expect(stub.requests.filter(toolReturned(''))).toHaveLength(0);

  await main.getByRole('button', { name: 'Save file' }).click();
  await expect(main.getByText('Finished with the notes.')).toBeVisible();
  expect(lastToolResult(stub)).toContain('The launch is on Friday.');
});

test('a refused write leaves no file, and the note reaches the model', async ({ app, stub }) => {
  scriptWrite(stub);
  const main = app.page.getByRole('main');

  await choosePermissionMode(app.page, 'Ask first');
  await sendMessage(app.page, 'Write the notes');
  await main.getByRole('textbox', { name: /^Tell .+ what to change$/ }).fill('Say Monday instead');
  await main.getByRole('button', { name: 'Send' }).first().click();

  await expect(main.getByText('Finished with the notes.')).toBeVisible();
  const results = stub.requests.filter(toolReturned('')).map((request) => request.lastText);
  expect(results[0]).toContain('Say Monday instead');
  expect(results[1]).not.toContain('The launch is on Friday.');
});
