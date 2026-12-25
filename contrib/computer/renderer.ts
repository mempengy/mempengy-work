import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { copy } from '../../src/themes/active';
import { computer } from './shared';
import { MonitorSmartphone } from 'lucide-preact';
import { ComputerUseSettings } from './window/ComputerUseSettings';
import { connectComputer } from './window/state';
import { appNameOf as appName, registerComputer } from './window/register';

export const computerRenderer: RendererFeature = {
  manifest: computer,
  start() {
    registerComputer();
    connectComputer();
  },
  settings: {
    group: 'system',
    label: copy.settings.tabs.computer.label,
    blurb: copy.settings.tabs.computer.blurb,
    icon: MonitorSmartphone,
    Component: ComputerUseSettings
  },
  toolWords: {
    computer_request_access: [copy.chat.tools.computer_request_access.done, copy.chat.tools.computer_request_access.doing],
    computer_list: [copy.chat.tools.computer_list.done, copy.chat.tools.computer_list.doing],
    computer_open_app: [copy.chat.tools.computer_open_app.done, copy.chat.tools.computer_open_app.doing, (arg) => appName(arg('app'))],
    computer_look: [copy.chat.tools.computer_look.done, copy.chat.tools.computer_look.doing, (arg) => appName(arg('app'))],
    computer_zoom: [copy.chat.tools.computer_zoom.done, copy.chat.tools.computer_zoom.doing, (arg) => appName(arg('app'))],
    computer_click: [copy.chat.tools.computer_click.done, copy.chat.tools.computer_click.doing, (arg) => appName(arg('app'))],
    computer_drag: [copy.chat.tools.computer_drag.done, copy.chat.tools.computer_drag.doing, (arg) => appName(arg('app'))],
    computer_scroll: [copy.chat.tools.computer_scroll.done, copy.chat.tools.computer_scroll.doing, (arg) => appName(arg('app'))],
    computer_type: [copy.chat.tools.computer_type.done, copy.chat.tools.computer_type.doing, (arg) => appName(arg('app'))],
    computer_key: [copy.chat.tools.computer_key.done, copy.chat.tools.computer_key.doing, (arg) => appName(arg('app'))],
    computer_set_value: [copy.chat.tools.computer_set_value.done, copy.chat.tools.computer_set_value.doing, (arg) => appName(arg('app'))],
    computer_do: [copy.chat.tools.computer_do.done, copy.chat.tools.computer_do.doing, (arg) => appName(arg('app'))],
    computer_menu: [copy.chat.tools.computer_menu.done, copy.chat.tools.computer_menu.doing, (arg) => appName(arg('app'))]
  },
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
