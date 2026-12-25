import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { copy } from '../../src/themes/active';
import { Globe } from 'lucide-preact';
import { browser, browserContract } from './shared';
import { onContribEvent } from '../../src/renderer/src/contrib-host/client';
import type { ContribTab } from '../../src/renderer/src/tabs';
import {
  BROWSER_TAB,
  browserInfo,
  browserLabel,
  closeBrowserView,
  freezeBrowserView,
  clearBrowserPreview,
  loadWorkingTabs,
  newBrowserTabId,
  onBrowserEvent
} from './window/state';
import { browserToolWords } from './window/words';
import { registerBrowser } from './window/register';

export const browserRenderer: RendererFeature = {
  manifest: browser,
  start() {
    registerBrowser();
    onContribEvent(browserContract, 'event', onBrowserEvent);
    loadWorkingTabs();
  },
  tabs: [
    {
      kind: BROWSER_TAB,
      meta: () => ({ icon: Globe, fallback: copy.pane.tabs.browserShort }),
      label: (tab) => {
        const live = browserInfo.value[tab.id ?? ''];

        return browserLabel({ ...tab, ...(live ? { title: live.title || tab.title, url: live.url || tab.url } : {}) });
      },
      busy: (tab) => !!browserInfo.value[tab.id ?? '']?.busy,
      load: () => import('./window/BrowserBody'),
      inMenu: () => true,
      create: () => ({ kind: BROWSER_TAB, id: newBrowserTabId() }),
      forAddress: (url) => ({ kind: BROWSER_TAB, id: newBrowserTabId(), url }),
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
