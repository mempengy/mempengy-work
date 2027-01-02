/** Every feature's window half. The core imports only this file: add a feature's line here. */
import type { RendererFeature } from '@mempengy/ui/contrib-host/types';
import { computerRenderer } from './computer/renderer';
import { a2uiRenderer } from './a2ui/renderer';
import { browserRenderer } from './browser/renderer';
import { webRenderer } from './web/renderer';
import { visualsRenderer } from './visuals/renderer';
import { memoryRenderer } from './memory/renderer';
import { htmlRenderer } from './html/renderer';
import { flowRenderer } from './flow/renderer';
import { officeRenderer } from './office/renderer';
import { huddleRenderer } from './huddle/renderer';
import { gitRenderer } from './git/renderer';
import { codegraphRenderer } from './codegraph/renderer';
import { lspRenderer } from './lsp/renderer';
import { meetingRenderer } from './meeting/renderer';
import { workerRenderer } from './worker/renderer';
import { scratchpadRenderer } from './scratchpad/renderer';
import { codeReviewRenderer } from './code-review/renderer';
import { githubRenderer } from './github/renderer';
import { gitlabRenderer } from './gitlab/renderer';
import { plainGitRenderer } from './plain-git/renderer';

export const rendererFeatures: RendererFeature[] = [
  scratchpadRenderer,
  meetingRenderer,
  codegraphRenderer,
  gitRenderer,
  lspRenderer,
  huddleRenderer,
  workerRenderer,
  computerRenderer,
  officeRenderer,
  flowRenderer,
  a2uiRenderer,
  htmlRenderer,
  browserRenderer,
  webRenderer,
  visualsRenderer,
  memoryRenderer,
  codeReviewRenderer,
  githubRenderer,
  gitlabRenderer,
  plainGitRenderer
];
