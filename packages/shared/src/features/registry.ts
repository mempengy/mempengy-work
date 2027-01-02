/** Every feature's manifest. The core's tool tables and IPC contracts are derived from this list: add a feature's line here. */
import { channelOf, type FeatureManifest, type ContractRouting } from '../contrib';
import { a2ui } from './a2ui/shared';
import { browser } from './browser/shared';
import { web } from './web/shared';
import { visuals } from './visuals/shared';
import { memory } from './memory/shared';
import { html } from './html/shared';
import { flow } from './flow/shared';
import { office } from './office/shared';
import { git } from './git/shared';
import { computer } from './computer/shared';
import { huddle } from './huddle/shared';
import { codegraph } from './codegraph/shared';
import { lsp } from './lsp/shared';
import { meeting } from './meeting/shared';
import { worker } from './worker/shared';
import { scratchpad } from './scratchpad/shared';
import { codeReview } from './code-review/shared';
import { github } from './github/shared';
import { gitlab } from './gitlab/shared';
import { plainGit } from './plain-git/shared';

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
  codeReview,
  github,
  gitlab,
  plainGit
];

/** Every feature's window calls, derived automatically from `manifests`. */
export const contracts: ContractRouting[] = manifests.flatMap((manifest) => (manifest.ipc ? [manifest.ipc] : []));

// Derive routing from the same manifests that register the features.
export const scopedChannels = new Map<string, readonly number[]>();
export const modelChannels = new Set<string>();
export const desktopChannels = new Set<string>();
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

  for (const [method, placement] of Object.entries(ipc.placement)) {
    if (placement === 'desktop') {
      desktopChannels.add(channelOf(id, method));
    }
  }

  for (const [method, transform] of Object.entries(ipc.results ?? {})) {
    scopedResults.set(channelOf(id, method), transform);
  }

  for (const [name, transform] of Object.entries(ipc.events ?? {})) {
    scopedEvents.set(channelOf(id, name), transform);
  }
}
