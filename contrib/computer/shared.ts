/** Computer use: seeing and controlling other apps on the Mac, with the user's say-so. */
import type { ContribTool, FeatureManifest } from '../../src/shared/contrib';
import { COMPUTER_GUIDE } from './common/guide';

/** Looking again is normal, and an old look can be had again. */
const looking = (effect: ContribTool['effect']): ContribTool => ({ effect, limits: { repeat: 'free', rereadable: true } });
const acting: ContribTool = { effect: 'computer-act', limits: { repeat: 'free' } };

export const computer: FeatureManifest = {
  id: 'computer',
  // It asks the user on cards of its own, guards every agent's shell, keeps its state in its own database and can stop a run.
  capabilities: ['agent-extension', 'full-hooks', 'runs', 'core-stores'],
  tools: {
    computer_request_access: { effect: 'computer-access', limits: { repeat: 'free' } },
    computer_list: looking('screen-read'),
    computer_look: looking('screen-read'),
    computer_zoom: looking('screen-read'),
    computer_open_app: acting,
    computer_click: acting,
    computer_drag: acting,
    computer_scroll: acting,
    computer_type: acting,
    computer_key: acting,
    computer_set_value: acting,
    computer_do: acting,
    computer_menu: acting
  },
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
