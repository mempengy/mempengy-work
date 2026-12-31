/** Computer use: seeing and controlling other apps on the Mac, with the user's say-so. */
import { computerContract } from './common/rules';
import type { ContribTool, FeatureManifest } from '../../feature-api/contract';
import { COMPUTER_GUIDE } from './common/guide';

/** Looking again is normal, and an old look can be had again. */
const looking = (effect: ContribTool['effect']): ContribTool => ({ effect, limits: { repeat: 'free', rereadable: true } });
const acting: ContribTool = { effect: 'ui-act', limits: { repeat: 'free' } };

/** Every computer tool needs a model that can see, and all but the list of apps return a view of a window. */
const seeing = (tools: Record<string, ContribTool>): Record<string, ContribTool> =>
  Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [name, { ...tool, needsVision: true, ...(name === 'computer_list' ? {} : { shows: 'window' as const }) }])
  );

declare module '../../places' {
  interface FeatureHostCapabilities {
    computer: true;
  }
}

export const computer: FeatureManifest = {
  id: 'computer',
  ipc: computerContract,
  requiresWindow: true,
  clientBridge: true,
  environments: ['desktop', 'headless'],
  hostCapabilities: ['computer'],
  // It asks the user on cards of its own, guards every agent's shell, keeps its state in its own database and can stop a run.
  capabilities: ['agent-extension', 'full-hooks', 'runs'],
  tools: seeing({
    computer_request_access: { effect: 'ui-access', limits: { repeat: 'free' } },
    computer_list: looking('ui-read'),
    computer_look: looking('ui-read'),
    computer_zoom: looking('ui-read'),
    computer_open_app: acting,
    computer_click: acting,
    computer_drag: acting,
    computer_scroll: acting,
    computer_type: acting,
    computer_key: acting,
    computer_set_value: acting,
    computer_do: acting,
    computer_menu: acting
  }),
  toolGroups: {
    computer: {
      summary: 'other apps on this computer, to see and control their windows, for work with no file, command or browser route',
      tools: [
        'computer_list',
        'computer_open_app',
        'computer_look',
        'computer_zoom',
        'computer_click',
        'computer_drag',
        'computer_scroll',
        'computer_type',
        'computer_key',
        'computer_set_value',
        'computer_do',
        'computer_menu'
      ],
      loadedBy: ['computer_request_access'],
      guide: COMPUTER_GUIDE
    }
  }
};
