import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { PRESET_HATS } from './common/hats';
import { DEFAULT_HUDDLE_SETTINGS, type HuddleSettings } from './common/settings';
import { huddle } from './shared';
import { huddleDemos } from './window/demos';
import { registerHuddle } from './window/register';
import { huddleTabs } from './window/tabs';

export const huddleRenderer: RendererFeature = {
  manifest: huddle,
  tabs: huddleTabs,
  demos: huddleDemos,
  start: registerHuddle,
  preview: {
    settings: () => DEFAULT_HUDDLE_SETTINGS,
    updateSettings: (patch: Partial<HuddleSettings>) => ({ ...DEFAULT_HUDDLE_SETTINGS, isEnabled: true, ...patch }),
    get: () => null,
    answer: () => undefined,
    focus: () => null,
    replying: () => [],
    listHats: () => PRESET_HATS,
    listTeams: () => [],
    names: () => ({ m1: 'Critic', m2: 'CFO' })
  }
};
