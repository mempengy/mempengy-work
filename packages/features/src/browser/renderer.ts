import { type RendererFeature, onContribEvent, type ContribTab } from '@mempengy/feature-api/renderer';

import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';
import { Globe } from 'lucide-react';
import { browser, browserContract } from '@mempengy/shared/features/browser/shared';
import {
  BROWSER_TAB,
  browserInfo,
  browserLabel,
  closeBrowserView,
  freezeBrowserView,
  clearBrowserPreview,
  loadWorkingTabs,
  newBrowserTabId,
  onBrowserEvent,
  onBrowserFrame
} from './window/state';
import { browserToolWords } from './window/words';
import { registerBrowser } from './window/register';
import { browserDemos, followDemoBrowser } from './dev/demos';

export const browserRenderer: RendererFeature = {
  manifest: browser,
  cloudBridge: {
    capability: 'localBrowser',
    label: browserCopy.cloudBridge.label,
    description: browserCopy.cloudBridge.description
  },
  start() {
    registerBrowser();
    onContribEvent(browserContract, 'event', onBrowserEvent);
    onContribEvent(browserContract, 'frame', onBrowserFrame);
    loadWorkingTabs();
  },
  tabs: [
    {
      kind: BROWSER_TAB,
      meta: () => ({ icon: Globe, fallback: browserCopy.tabShort }),
      label: (tab) => {
        const live = browserInfo.value[tab.id ?? ''];

        return browserLabel({ ...tab, ...(live ? { title: live.title || tab.title, url: live.url || tab.url } : {}) });
      },
      busy: (tab) => !!browserInfo.value[tab.id ?? '']?.busy,
      load: () => import('./window/BrowserBody'),
      inMenu: () => true,
      create: (threadId) => ({ kind: BROWSER_TAB, id: newBrowserTabId(threadId) }),
      forAddress: (url, threadId) => ({ kind: BROWSER_TAB, id: newBrowserTabId(threadId), url }),
      pulsesWhenActive: true,
      onClose: (tab: ContribTab) => {
        if (tab.id) {
          closeBrowserView(tab.id);
        }
      },
      nativeView: {
        freeze: (tab) => freezeBrowserView(tab.id ?? ''),
        thaw: (tab) => clearBrowserPreview(tab.id ?? '')
      }
    }
  ],
  toolWords: browserToolWords,
  demos: browserDemos,
  onDemoEvent: followDemoBrowser,
  /** Stands in for the main process in a plain browser tab. */
  preview: {
    open: (threadId: string, tabId: string, url?: string) => ({
      id: tabId,
      threadId,
      url: url ?? '',
      title: '',
      loading: false,
      canBack: false,
      canForward: false,
      busy: false,
      controlled: false
    }),
    control: () => undefined,
    working: () => [],
    close: () => undefined,
    bounds: () => undefined,
    nav: () => undefined,
    input: () => undefined,
    still: () => '',
    screenshot: () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 });
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#222';
      context.font = 'bold 48px sans-serif';
      context.fillText('Simple, transparent pricing', 280, 140);

      return canvas.toDataURL('image/png').split(',')[1];
    },
    navigate: (_tabId: string, url: string) => url
  }
};
