import type { MainFeature } from '../../src/main/contrib-host/types';
import { REQUEST_ACCESS } from '../../src/shared/computer';
import { COMPUTER_NOTE } from './server/prompt';
import { shellGuard } from './server/shell-guard';
import { computer } from './shared';

/** A chat offered the computer tools is told so, and its shell commands that reach other apps are turned back towards them. */
export const computerMain: MainFeature = {
  manifest: computer,
  setup: () => ({
    agentExtension: {
      promptNoteInEveryMode: (toolNames) => (toolNames.has(REQUEST_ACCESS) ? `\n\n${COMPUTER_NOTE}` : ''),
      middleware: (toolNames) => (toolNames.has(REQUEST_ACCESS) ? [shellGuard()] : [])
    }
  })
};
