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
npm run test:e2e                  # builds, then runs headless
npm run test:e2e:headed           # the same, with windows on screen, one test at a time
```

On Linux the Electron windows need a display. Without one, run `xvfb-run -a npm run test:e2e`.

Both commands pass arguments to Playwright: `npm run test:e2e -- --project=web huddle`. When the app is already built,
`npx playwright test -c tests/e2e/playwright.config.ts --ui` skips the build.

A failed test keeps a trace, a screenshot and the model requests in `test-results/`. Open a trace with
`npx playwright show-trace <path to trace.zip>`.

## Write a spec

Import `test` from `support/fixtures`. It gives the spec `app.page`, a window already connected to the stub, and `stub`.

```ts
stub.on({ name: 'greeting', match: (request) => request.lastText === 'Say hello', reply: { text: 'Hello.' } });
```

- The first rule that matches answers. `times` limits how often a rule applies, and `hold` delays a reply until a promise
  resolves, so a spec can look at a run that is still going.
- A request no rule matches gets an error from the stub and fails the test.
- Match on what the request holds, never on the order requests arrive in: Huddle experts run at the same time.
- Find elements by role and accessible name. If one has no name, give it an `aria-label` in the app.

Helpers in `support/app-window.ts` set things up through the app's own channels or screens.

## What the harness replaces

- **The system browser.** Pairing hands its sign-in URL to a second Chromium instead (`support/cloud.ts`).
- **The keychain on Linux.** Electron has none without a desktop session, so secrets are kept unencrypted in the test's
  throwaway data folder (`support/desktop.ts`).
