/** Every feature's manifest. The core's tool tables are built from this list: add a feature's line here. */
import { channelOf, type FeatureManifest, type ContractRouting } from '../contrib';
import { a2ui } from './a2ui/shared';
import { browser, browserContract } from './browser/shared';
import { web, webContract } from './web/shared';
import { visuals } from './visuals/shared';
import { memory, memoryContract } from './memory/shared';
import { html } from './html/shared';
import { flow } from './flow/shared';
import { office, officeContract } from './office/shared';
import { git } from './git/shared';
import { computer } from './computer/shared';
import { computerContract } from './computer/common/rules';
import { huddle } from './huddle/shared';
import { huddleContract } from './huddle/common/ipc';
import { codegraph, codegraphContract } from './codegraph/shared';
import { lsp } from './lsp/shared';
import { meeting } from './meeting/shared';
import { worker } from './worker/shared';
import { workerContract } from './worker/common/ipc';
import { scratchpad, scratchpadContract } from './scratchpad/shared';
import { codeReview, codeReviewContract } from './code-review/shared';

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

/** Every feature's window calls, whether or not its manifest needs them for routing. */
export const contracts: ContractRouting[] = [
  browserContract,
  codegraphContract,
  codeReviewContract,
  computerContract,
  huddleContract,
  memoryContract,
  officeContract,
  scratchpadContract,
  webContract,
  workerContract
];

// Derive routing from the same manifests that register the features.
export const scopedChannels = new Map<string, readonly number[]>();
export const modelChannels = new Set<string>();
export const scopedResults = new Map<string, NonNullable<ContractRouting['results']>[string]>();
export const scopedEvents = new Map<string, NonNullable<ContractRouting['events']>[string]>();
for (const { id, ipc } of manifests) {
  if (!ipc) {
    continue;
  }

  if (ipc.id !== id) {
    throw new Error(`IPC contract belongs to ${ipc.id}, expected ${id}`);
  }

  for (const [method, positions] of Object.entries(ipc.scoped ?? {})) {
    if (positions) {
      scopedChannels.set(channelOf(id, method), positions);
    }
  }

  for (const method of ipc.usesModel ?? []) {
    modelChannels.add(channelOf(id, method));
  }

  for (const [method, transform] of Object.entries(ipc.results ?? {})) {
    scopedResults.set(channelOf(id, method), transform);
  }

  for (const [name, transform] of Object.entries(ipc.events ?? {})) {
    scopedEvents.set(channelOf(id, name), transform);
  }
}
