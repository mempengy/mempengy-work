/** Every feature's manifest. The core's tool tables are built from this list: add a feature's line here. */
import { channelOf, type FeatureManifest } from '../src/shared/contrib';
import { a2ui } from './a2ui/shared';
import { browser, browserContract } from './browser/shared';
import { web } from './web/shared';
import { visuals } from './visuals/shared';
import { memory } from './memory/shared';
import { html } from './html/shared';
import { flow } from './flow/shared';
import { office } from './office/shared';
import { git } from './git/shared';
import { computer } from './computer/shared';
import { huddleContract } from './huddle/common/ipc';
import { huddle } from './huddle/shared';
import { codegraph } from './codegraph/shared';
import { lsp } from './lsp/shared';
import { meeting } from './meeting/shared';
import { workerContract } from './worker/common/ipc';
import { worker } from './worker/shared';
import { scratchpad, scratchpadContract } from './scratchpad/shared';
import { codeReview } from './code-review/shared';

export const manifests: FeatureManifest[] = [
  scratchpad,
  meeting,
  codegraph,
  git,
  lsp,
  huddle,
  worker,
  computer,
  office,
  flow,
  a2ui,
  html,
  browser,
  web,
  visuals,
  memory,
  codeReview
];

/** Both sides of a remote call use the same ID positions, including when an argument is ordinary text. */
export const scopedChannels = new Map<string, readonly number[]>();
const scopedContracts = [
  // List each contract separately so it can be removed with its feature.
  browserContract,
  huddleContract,
  scratchpadContract,
  workerContract
];
for (const contract of scopedContracts) {
  for (const [method, positions] of Object.entries(contract.scoped ?? {})) {
    if (positions) {
      scopedChannels.set(channelOf(contract.id, method), positions);
    }
  }
}
