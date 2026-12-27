# End-to-end tests

Each spec runs three times, once per way of connecting:

| Project         | What it drives                                                     |
| --------------- | ------------------------------------------------------------------ |
| `web`           | The Website in Chromium, against `apps/server`                     |
| `desktop-local` | The Electron app, working on this computer                         |
| `desktop-cloud` | The Electron app, paired with `apps/server` and working on a cloud |

No real model is called. `support/model-stub.ts` is an OpenAI-compatible server that the app uses as a custom provider,
and each spec scripts what it answers.

## Run

```bash
npx playwright install chromium   # once
npm run test:e2e                  # builds, then runs; the Website is headless
npm run test:e2e:headed           # the same, with windows on screen, one test at a time
```

Electron has no headless mode, so the Desktop tests open windows. On Linux they need a display. Without one, run `xvfb-run -a npm run test:e2e`.

Both commands pass arguments to Playwright: `npm run test:e2e -- --project=web huddle`. When the app is already built,
`npx playwright test -c tests/e2e/playwright.config.ts --ui` skips the build.

A failed test keeps a trace, a screenshot and the model requests in `test-results/`. Open a trace with
`npx playwright show-trace <path to trace.zip>`.

## Write a spec

Import `test` from `support/fixtures`. It gives the spec `app.page`, a window already connected to the stub, and `stub`.

```ts
stub.on({ name: 'greeting', match: (request) => request.lastText === 'Say hello', reply: { text: 'Hello.' } });
```

- The first rule that matches answers. `times` limits how often a rule applies, and `userSays` and `toolReturned` cover
  the two usual matches.
- `hold` streams the reply's text and then waits for a promise before finishing, so a spec can look at a run that is
  still going.
- A request no rule matches gets an error from the stub and fails the test.
- Match on what the request holds, never on the order requests arrive in: Huddle experts run at the same time.
- Find elements by role and accessible name. If one has no name, give it an `aria-label` in the app.

Helpers in `support/app-window.ts` set things up through the app's own channels or screens.

## What is covered

| Spec           | Behaviour                                                                         |
| -------------- | --------------------------------------------------------------------------------- |
| `chat`         | Send, stream the reply, reload and find it again                                  |
| `approvals`    | A file write waits for the user; allowing writes it, refusing with a note doesn't |
| `questions`    | The agent asks; the user answers by choice and free text after a reload           |
| `run-control`  | Stop a run; queue messages, remove one, send the rest in order                    |
| `model-errors` | A refused request is shown; a passing server error is retried                     |
| `code-mode`    | Edit a file in a chosen folder (Desktop local, the only mode that can add one)    |
| `huddle`       | Two experts question each other and report to the chat                            |

Command execution has no spec yet: on Linux the command sandbox has no engine, so a sandboxed command fails.

## What the harness replaces

- **The folder dialog.** `code-mode` answers it with a folder it made.
- **The system browser.** Pairing hands its sign-in URL to a second Chromium instead (`support/cloud.ts`).
- **The keychain on Linux.** Electron has none without a desktop session, so secrets are kept unencrypted in the test's
  throwaway data folder (`support/desktop.ts`).
