import type { CaptureSource } from '../capture';
import type { BrowserTabInfo } from './browser';

/** The in-app browser and screen capture. */
export interface BrowserIpc {
  'browser:open': (threadId: string, tabId: string, url?: string) => BrowserTabInfo;
  'browser:close': (tabId: string) => void;
  'browser:bounds': (tabId: string, rect: { x: number; y: number; width: number; height: number } | null) => void;
  'browser:screenshot': (tabId: string) => string;
  /** The page as a data URL, to stand in for the native view during a resize; with `size`, resized out of sight first. */
  'browser:still': (tabId: string, size?: { width: number; height: number }) => string;
  'browser:navigate': (tabId: string, url: string) => string | undefined;
  'browser:control': (tabId: string, on: boolean) => void;
  /** The tabs agents are working in now; changes arrive as `browser:event`. */
  'browser:working': () => BrowserTabInfo[];
  /** Says what the page is about to stream with `getDisplayMedia`. */
  'capture:choose': (source: CaptureSource) => void;
  'browser:nav': (tabId: string, action: 'back' | 'forward' | 'reload' | 'stop') => void;
}
