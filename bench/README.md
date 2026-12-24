# Benchmarks

These measure the paths that decide whether the app feels smooth, without starting Electron, so they run anywhere in a few seconds.

```sh
npm run bench          # print the numbers beside the baseline
npm run bench:check    # the same, and fail if one is clearly worse
npm run bench:record   # save the current numbers as the new baseline (bench/baseline.json)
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

## What is not measured here

Frame rate while streaming, start-up time and the transcript's scrolling need the real window. Measure those by hand with the DevTools performance panel until an Electron end-to-end suite exists, and describe the result in the pull request.
