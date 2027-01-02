import type { RendererFeature } from '@mempengy/feature-api/renderer';

import { computer } from '@mempengy/shared/features/computer/shared';
import { copy as computerCopy } from '@mempengy/shared/features/computer/copy';
import { answerComputerDemo, computerDemos, endComputerDemo } from './dev/demos';
import { MonitorSmartphone } from 'lucide-react';
import { ComputerUseSettings } from './window/ComputerUseSettings';
import { connectComputer } from './window/state';
import { appNameOf as appName, registerComputer } from './window/register';

export const computerRenderer: RendererFeature = {
  manifest: computer,
  cloudBridge: {
    capability: 'computer',
    label: computerCopy.cloudBridge.label,
    description: computerCopy.cloudBridge.description
  },
  start() {
    registerComputer();
    connectComputer();
  },
  settings: {
    group: 'system',
    label: computerCopy.settingsTab.label,
    blurb: computerCopy.settingsTab.blurb,
    icon: MonitorSmartphone,
    Component: ComputerUseSettings
  },
  toolWords: {
    computer_request_access: [computerCopy.computer_request_access.done, computerCopy.computer_request_access.doing],
    computer_list: [computerCopy.computer_list.done, computerCopy.computer_list.doing],
    computer_open_app: [computerCopy.computer_open_app.done, computerCopy.computer_open_app.doing, (arg) => appName(arg('app'))],
    computer_look: [computerCopy.computer_look.done, computerCopy.computer_look.doing, (arg) => appName(arg('app'))],
    computer_zoom: [computerCopy.computer_zoom.done, computerCopy.computer_zoom.doing, (arg) => appName(arg('app'))],
    computer_click: [computerCopy.computer_click.done, computerCopy.computer_click.doing, (arg) => appName(arg('app'))],
    computer_drag: [computerCopy.computer_drag.done, computerCopy.computer_drag.doing, (arg) => appName(arg('app'))],
    computer_scroll: [computerCopy.computer_scroll.done, computerCopy.computer_scroll.doing, (arg) => appName(arg('app'))],
    computer_type: [computerCopy.computer_type.done, computerCopy.computer_type.doing, (arg) => appName(arg('app'))],
    computer_key: [computerCopy.computer_key.done, computerCopy.computer_key.doing, (arg) => appName(arg('app'))],
    computer_set_value: [computerCopy.computer_set_value.done, computerCopy.computer_set_value.doing, (arg) => appName(arg('app'))],
    computer_do: [computerCopy.computer_do.done, computerCopy.computer_do.doing, (arg) => appName(arg('app'))],
    computer_menu: [computerCopy.computer_menu.done, computerCopy.computer_menu.doing, (arg) => appName(arg('app'))]
  },
  demos: computerDemos,
  onDemoEvent: endComputerDemo,
  answerDemo: answerComputerDemo,
  /** Stands in for the main process in a plain browser tab. */
  preview: {
    status: () => ({ supported: true, accessibility: true, screen: false }),
    session: () => null,
    showApp: () => undefined,
    openPermission: () => ({ supported: true, accessibility: true, screen: true }),
    mode: () => 'ask',
    setMode: (mode: string) => mode
  }
};
