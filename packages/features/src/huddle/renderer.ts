import { Users } from 'lucide-react';
import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';
import { DEFAULT_HUDDLE_SETTINGS, type HuddleSettings } from '@mempengy/shared/features/huddle/common/settings';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';
import { huddle } from '@mempengy/shared/features/huddle/shared';
import { huddleDemos } from './window/demos';
import { HuddleSettingsPage, registerHuddle } from './window/register';
import { isHuddleEnabled, updateHuddleSettings } from './window/settings';
import { huddleTabs } from './window/tabs';
import { HUDDLE_TOOL_WORDS } from './window/tool-words';

export const huddleRenderer: RendererFeature = {
  manifest: huddle,
  tabs: huddleTabs,
  toolWords: HUDDLE_TOOL_WORDS,
  settings: {
    label: huddleCopy.settingsTab.label,
    blurb: huddleCopy.settingsTab.blurb,
    icon: Users,
    Component: HuddleSettingsPage
  },
  experimental: {
    icon: Users,
    title: huddleCopy.featureTitle,
    body: (name) => huddleCopy.featureDetail(name),
    enabled: isHuddleEnabled,
    setEnabled: (isEnabled, placeId) => void updateHuddleSettings({ isEnabled }, placeId)
  },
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
