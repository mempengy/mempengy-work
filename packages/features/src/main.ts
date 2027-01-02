/** Every feature's main-process half. The core imports only this file: add a feature's line here. */
import type { MainFeature } from '@mempengy/core/contrib-host/types';
import { gitMain } from './git/main';
import { codegraphMain } from './codegraph/main';
import { computerMain } from './computer/main';
import { a2uiMain } from './a2ui/main';
import { browserMain } from './browser/main';
import { webMain } from './web/main';
import { visualsMain } from './visuals/main';
import { memoryMain } from './memory/main';
import { htmlMain } from './html/main';
import { flowMain } from './flow/main';
import { officeMain } from './office/main';
import { huddleMain } from './huddle/main';
import { lspMain } from './lsp/main';
import { meetingMain } from './meeting/main';
import { workerMain } from './worker/main';
import { scratchpadMain } from './scratchpad/main';
import { codeReviewMain } from './code-review/main';
import { githubMain } from './github/main';
import { gitlabMain } from './gitlab/main';
import { plainGitMain } from './plain-git/main';

export const mainFeatures: MainFeature[] = [
  scratchpadMain,
  meetingMain,
  codegraphMain,
  gitMain,
  lspMain,
  huddleMain,
  workerMain,
  computerMain,
  officeMain,
  flowMain,
  a2uiMain,
  htmlMain,
  browserMain,
  webMain,
  visualsMain,
  memoryMain,
  codeReviewMain,
  githubMain,
  gitlabMain,
  plainGitMain
];
