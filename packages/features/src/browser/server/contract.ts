import type { BrowserTabInfo } from '@mempengy/shared/features/browser/common/types';
import type { Modifier, Point } from './input';
import type { PageRead, PageTree } from './tree';

/** A JPEG picture of a page, element, or full page returned to the model. */
export interface Shot {
  /** Base64-encoded JPEG. */
  base64: string;
  width: number;
  height: number;
  /** Whether x and y in this picture can be passed to `browser_click`. */
  isClickable: boolean;
}

/** Shared interface implemented by both Electron `BrowserService` and headless CDP `HeadlessBrowserService`. */
export interface BrowserPage {
  readonly tree: PageTree;
  readonly currentUrl: string;
  navigate(rawUrl: string): Promise<string>;
  snapshot(): Promise<string>;
  settle(): Promise<PageRead & { page: string }>;
  click(target: string | Point): Promise<string>;
  type(ref: string, text: string, submit?: boolean, append?: boolean): Promise<string>;
  press(key: string, modifiers?: Modifier[]): Promise<string>;
  select(ref: string, option: string): Promise<string>;
  scroll(direction: 'up' | 'down' | 'left' | 'right', ref?: string): Promise<string>;
  back(): Promise<string>;
  waitFor(text: string, seconds: number, signal?: AbortSignal): Promise<boolean>;
  submitLabel(ref?: string): Promise<string>;
  look(options?: { ref?: string; fullPage?: boolean }): Promise<Shot>;
  text(max?: number): Promise<string>;
}

/** A tab handle passed into `BrowserToolManager.work`. */
export interface WorkingPage {
  id: string;
  svc: BrowserPage;
  /** False while another agent call is queued behind this one on the same tab. */
  isLast: () => boolean;
}

/** Shared manager interface implemented by both Electron `BrowserManager` and headless `HeadlessBrowserManager`. */
export interface BrowserToolManager {
  list(threadId: string): BrowserTabInfo[];
  open(threadId: string, id?: string, url?: string, byAgent?: boolean): BrowserTabInfo | Promise<BrowserTabInfo>;
  use(threadId: string, id?: string): { id: string; svc: BrowserPage };
  reveal(id: string, show: boolean): void;
  close(id: string, byAgent?: boolean): void | Promise<void>;
  isControlled(id: string): boolean;
  work<Result>(threadId: string, tabId: string | undefined, task: (page: WorkingPage) => Promise<Result>): Promise<Result>;
}
