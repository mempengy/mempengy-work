# Benchmarks

These measure the paths that decide whether the app feels smooth, without starting Electron, so they run anywhere in a few seconds.

```sh
npm run bench          # print the numbers beside the baseline
npm run bench:check    # the same, and fail if one is clearly worse
npm run bench:record   # save the current numbers as the new baseline (tools/bench/baseline.json)
```

| Number                                           | What it covers                                                                                       | If it gets worse                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| stream: emit per token (µs)                      | The main process saving and sending one streamed token. Every window's IPC waits behind this thread. | Something slow was added to `SessionStore.emit`, `TranscriptStore.appendEvent` or a run hook. |
| stream: slowest single emit (µs)                 | The worst single stall in a streamed reply.                                                          | Work that runs in bursts: a save, a fold, a hook that scans.                                  |
| stream: deltas sent to a window                  | How many IPC messages one 2,000-token reply makes. Exact, not a timing.                              | Batching was lost. Fewer is better; record the lower number.                                  |
| window: fold tokens (ms)                         | A window folding the same deltas into the chat's state.                                              | `foldItem` or the transcript state got heavier.                                               |
| open: long chat from disk (ms)                   | Opening an old chat of 500 turns.                                                                    | The transcript store's read path or `fromItems`.                                              |
| memory: heap after chats opened and dropped (MB) | Memory held by session caches.                                                                       | A chat's state stays referenced after it is dropped.                                          |

The timings come from a shared machine, so `bench:check` allows a wide margin (twice the baseline plus a few milliseconds, three times for microsecond numbers). It catches a change that makes something several times slower, not a few percent. For a change in these areas, run `npm run bench` before and after on the same machine, and put both in the pull request.

Record a new baseline only when a number got better, or when you changed what a metric measures and say so in the pull request.

## Electron startup

Build once, then run five pairs for each history size on the same machine. The fourth argument adds a separate responsiveness probe in seconds.

```sh
npm run build
node tools/bench/startup.mjs 5 0 0 25
node tools/bench/startup.mjs 5 5000 100
```

Each run uses an isolated profile with onboarding complete and no provider credentials. The second command measures an empty history. The last command seeds 5,000 chats, each with 100 user messages and 100 assistant replies. Each turn includes a run start and end. A zero turn count retains the original one-message fixture. The harness creates and migrates the database outside the timer, then copies it for each pair. Set `PENGY_BENCH_FIXTURE` only to reuse a closed, synthetic benchmark database in place of seeding.

With zero turns the second launch reuses the first launch's profile. With long conversations the harness primes a browser and compile cache independently on an empty history, then copies that cache for each primed launch. This allows a comparison even when uncached startup stalls. Neither method clears the OS disk cache. Timed launches have a 10-second cutoff. A timeout records any available composer measurement and sets a nonzero exit status.

The optional probe requests the window ID every 50 ms after the backend and composer are ready. It reports the 95th percentile and maximum IPC round-trip time, then the same figures for the gap between responses, including the timer. It also checks for the skills copy and model refresh stamp. A probe has its own launch and is excluded from startup medians.

Compare median milliseconds since process creation separately for each profile and launch type. The window timestamp records when Electron shows the window. The composer timestamp records the first frame with the app enabled and the textarea focused. The ready timestamp records when main has finished setting up handlers and saving its compile cache. A user can type before an agent can run. The harness waits for both milestones before quitting.

## Other measurements

Measure frame rate while streaming and scrolling through a transcript with the DevTools performance panel, and describe the result in the pull request.
