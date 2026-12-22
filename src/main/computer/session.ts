/** What the computer tools share: who may use them, what each chat was last shown, and acting on a window. */
import { isHighRiskApp } from '../../shared/computer';
import { errorMessage } from '../../shared/errors';
import { threadOf, type ToolConfig } from '../agent/tools/tool-helpers';
import type { AccessState } from './access';
import type { ComputerDriver, WindowInfo } from './driver';
import { grant, occluders, targetWindow, type ControlLock } from './guard';
import type { Step } from './overlay';
import { actionText, untrusted, type Part } from './results';
import { SETTLE_DELAYS_MS, viewAfter, type Shown } from './window-state';

export interface ComputerDeps {
  driver: ComputerDriver;
  lock: ControlLock;
  /** Background workers run unattended, so they get no desktop. */
  isWorker: (threadId: string) => boolean;
  /** Mempengy's own process. */
  ownPid: number;
  /** Whether the chat may use the computer, read on every call, so switching it off stops a run that is under way. */
  access?: (threadId: string) => AccessState;
  /** Whether the user allowed this chat a high-risk app. Without it, none is. */
  allowsApp?: (threadId: string, app: string) => boolean;
  /** Shows the user what is about to happen. */
  show?: (step: Step) => Promise<void>;
  /** A small copy of a screenshot for the transcript, as a data URL. */
  thumbnail?: (base64: string) => string | undefined;
  /** How long to wait before each read of the window after an action. */
  settleDelays?: number[];
}

type Config = ToolConfig & { configurable?: { ls_agent_type?: string } };

export type ComputerSession = ReturnType<typeof createSession>;

/** Whether the chat may use this app: any app, unless it is high-risk and the user has not allowed it. */
export const mayUseApp = (deps: ComputerDeps, threadId: string, app: string): boolean => !isHighRiskApp(app) || !!deps.allowsApp?.(threadId, app);

/** Throws for a high-risk app the user has not allowed. */
export function checkApp(deps: ComputerDeps, threadId: string, app: string): void {
  if (!mayUseApp(deps, threadId, app)) {
    throw new Error(`${app} is a high-risk app. Call computer_request_access with it in high_risk_apps first, saying why.`);
  }
}

/** Throws when this call may not use the computer. */
function checkAllowed(deps: ComputerDeps, threadId: string, cfg: Config) {
  if (cfg.configurable?.ls_agent_type === 'subagent') {
    throw new Error('Sub-agents cannot use the computer. Do it in the main chat.');
  }

  if (deps.isWorker(threadId)) {
    throw new Error('Background workers cannot use the computer.');
  }

  const access = deps.access?.(threadId) ?? 'allowed';
  if (access === 'off') {
    throw new Error('Computer use is switched off in Settings.');
  }

  if (access !== 'allowed') {
    throw new Error('The user has not allowed this. Call computer_request_access first, saying why.');
  }

  if (cfg.signal?.aborted) {
    throw new Error('Stopped by the user.');
  }
}

/** Where a point of the latest screenshot is on screen, in points. */
function toScreenPoint(last: Shown | undefined, frame: { x: number; y: number }, px: number | undefined, py: number | undefined) {
  return px !== undefined && py !== undefined && last?.scale ? { x: frame.x + px / last.scale, y: frame.y + py / last.scale } : undefined;
}

/** Where the cursor would be for what is about to be done, in screen points. */
function pointOf(last: Shown | undefined, frame: { x: number; y: number }, args: Record<string, unknown>) {
  if (typeof args.element_token === 'string') {
    return last?.centres.get(args.element_token);
  }

  return toScreenPoint(last, frame, (args.x ?? args.from_x) as number | undefined, (args.y ?? args.from_y) as number | undefined);
}

/**
 * Runs a chat's computer calls one at a time, in the order they were made: a reply may hold several, and a click must not overlap
 * the typing after it. Errors go back to the model as text, like every other tool's.
 */
function createQueue(deps: ComputerDeps, signalled: Map<string, AbortSignal>) {
  const turns = new Map<string, Promise<unknown>>();
  /** How many calls are still waiting for each chat's window. */
  const waiting = new Map<string, number>();
  const count = (key: string, change: number) => waiting.set(key, (waiting.get(key) ?? 0) + change);

  const guarded =
    <Args>(handler: (args: Args, threadId: string) => Promise<string | Part[]>) =>
    async (args: Args, cfg: Config): Promise<string | Part[]> => {
      try {
        const threadId = threadOf(cfg);
        const key = `${threadId}\0${(args as { window?: number }).window}`;
        const run = async () => {
          count(key, -1);
          checkAllowed(deps, threadId, cfg);
          deps.lock.acquire(threadId);
          if (cfg.signal) {
            signalled.set(threadId, cfg.signal);
          }

          return handler(args, threadId);
        };

        count(key, 1);
        const turn = (turns.get(threadId) ?? Promise.resolve()).then(run);
        turns.set(
          threadId,
          turn.catch(() => {})
        );

        return await turn;
      } catch (e) {
        return `Error: ${errorMessage(e)}`;
      }
    };

  return { guarded, hasMoreFor: (key: string) => (waiting.get(key) ?? 0) > 0 };
}

/** A line for each window the app opened since `before`, such as a dialog, which the view of the old window does not show. */
export async function newWindows(deps: ComputerDeps, pid: number, before: WindowInfo[]): Promise<string | undefined> {
  const known = new Set(before.map((window) => window.windowId));
  const windows = await deps.driver.windows();
  const opened = windows.filter((window) => window.pid === pid && window.layer === 0 && window.width > 50 && window.height > 50 && !known.has(window.windowId));

  return opened.length
    ? `The app opened another window:\n${untrusted(opened.map((window) => `window ${window.windowId} "${window.title.slice(0, 100)}"`).join('\n'))}`
    : undefined;
}

/**
 * What to draw for a step in a window: the cursor at the point acted on, else where it was in this window, else its middle. A
 * window that is not on screen gets no point, so no cursor.
 */
const createStepFor =
  (cursors: Map<string, { x: number; y: number }>) =>
  (
    threadId: string,
    { window, windows }: Pick<Target, 'window' | 'windows'>,
    { text, point, isClick, dragTo }: { text: string; point?: { x: number; y: number }; isClick?: boolean; dragTo?: { x: number; y: number } }
  ): Step => {
    if (!window.onScreen) {
      return { text, windowId: window.windowId };
    }

    const key = `${threadId}\0${window.windowId}`;
    const offset = point ? { x: point.x - window.x, y: point.y - window.y } : (cursors.get(key) ?? { x: window.width / 2, y: window.height / 2 });
    cursors.set(key, offset);

    return {
      text,
      point: { x: window.x + offset.x, y: window.y + offset.y },
      windowId: window.windowId,
      occluders: occluders(windows, window),
      windowOrigin: { x: window.x, y: window.y },
      ...(isClick ? { isClick } : {}),
      ...(dragTo ? { dragTo } : {})
    };
  };

export type Target = Awaited<ReturnType<typeof targetWindow>> & { ids: { pid: number; window_id: number } };

/** What acting on a window needs of its session. */
export interface Acting {
  deps: ComputerDeps;
  shown: Map<string, Shown>;
  signalled: Map<string, AbortSignal>;
  hasMoreFor: (key: string) => boolean;
  show: (step: Step) => Promise<void>;
  stepFor: ReturnType<typeof createStepFor>;
  aim: (threadId: string, args: { app: string; window: number }) => Promise<Target>;
  rememberCursor: (key: string, point: { x: number; y: number }, windowOrigin: { x: number; y: number }) => void;
}

/** What an action left behind. The action has happened, so a failure here is told, not thrown. */
async function viewOutcome(
  { deps, shown, signalled }: Acting,
  { threadId, target, needsScreenshot }: { threadId: string; target: Target; needsScreenshot: boolean }
): Promise<Part[]> {
  const key = `${threadId}\0${target.window.windowId}`;
  try {
    const view = await viewAfter(
      { driver: deps.driver, shown, key, window: target.window },
      { delays: deps.settleDelays ?? SETTLE_DELAYS_MS, signal: signalled.get(threadId), needsScreenshot }
    );
    const opened = await newWindows(deps, target.window.pid, target.windows);

    return opened ? [...view, { type: 'text', text: opened }] : view;
  } catch (e) {
    console.warn('[computer] Could not read the window after acting:', errorMessage(e));

    return [{ type: 'text', text: 'The window could not be read afterwards; it may have closed. Call computer_list.' }];
  }
}

/** Draws what is about to happen, does it, and gives back what came of it. */
function createAct(acting: Acting) {
  const { deps, shown, signalled, hasMoreFor, show, stepFor, aim, rememberCursor } = acting;

  return async (
    threadId: string,
    request: { app: string; window: number },
    { name, args, doing }: { name: string; args: Record<string, unknown>; doing: string }
  ): Promise<string | Part[]> => {
    const target = await aim(threadId, request);
    const key = `${threadId}\0${request.window}`;
    const point = pointOf(shown.get(key), target.window, args);
    const dragTo = name === 'drag' ? toScreenPoint(shown.get(key), target.window, args.to_x as number | undefined, args.to_y as number | undefined) : undefined;
    await show(stepFor(threadId, target, { text: `${doing} in ${target.appName}`, point, isClick: name === 'click' || name === 'drag', dragTo }));
    if (signalled.get(threadId)?.aborted) {
      throw new Error('Stopped by the user.');
    }

    const result = await deps.driver.call(name, { ...target.ids, ...args });
    // A drag may have moved the window, so the cursor is remembered where it ended, relative to the window as it is now.
    if (dragTo && !result.isError) {
      await aim(threadId, request).then(
        (moved) => rememberCursor(key, dragTo, moved.window),
        () => undefined
      );
    }

    const verdict = actionText(result);
    // With another call waiting on this window, its element tokens must stay good: the last one shows the window.
    if (result.isError || hasMoreFor(key)) {
      return verdict;
    }

    const isAimedAtPoint = typeof args.x === 'number' || typeof args.from_x === 'number';
    const view = await viewOutcome(acting, { threadId, target, needsScreenshot: isAimedAtPoint });

    return view.length ? [{ type: 'text', text: verdict }, ...view] : verdict;
  };
}

export function createSession(deps: ComputerDeps) {
  /** What was last shown of each chat's window: only those elements can be acted on. The rest places the cursor. */
  const shown = new Map<string, Shown>();

  /** Where the cursor was last put in each chat's window, from the window's corner, so it stays there between pointer actions. */
  const cursors = new Map<string, { x: number; y: number }>();

  /** Each chat's stop signal, checked again after the overlay has taken its moment. */
  const signalled = new Map<string, AbortSignal>();

  /** What the user is shown must never stop the work. */
  const show = async (step: Step) => {
    try {
      // A window closed mid-animation (Stop) may never answer, so this does not wait for ever.
      await Promise.race([deps.show?.(step), new Promise((done) => setTimeout(done, 2000).unref())]);
    } catch (e) {
      console.warn('[computer] Could not draw the overlay:', errorMessage(e));
    }
  };

  const { guarded, hasMoreFor } = createQueue(deps, signalled);

  /** A tool that returns a picture also keeps a small copy of it beside the result, for the transcript; the model gets the full one. */
  const picture =
    <Args>(handler: (args: Args, threadId: string) => Promise<string | Part[]>) =>
    async (args: Args, cfg: Config): Promise<[string | Part[], { thumbnail: string } | undefined]> => {
      const out = await guarded(handler)(args, cfg);
      const image = Array.isArray(out) ? out.find((part) => part.type === 'image_url') : undefined;
      const thumbnail = image?.type === 'image_url' ? deps.thumbnail?.(image.image_url.url.slice(image.image_url.url.indexOf(',') + 1)) : undefined;

      return [out, thumbnail ? { thumbnail } : undefined];
    };

  /** Checks the target, records the grant (the call only got here once allowed), and gives the ids the driver wants. */
  const aim = async (threadId: string, args: { app: string; window: number }) => {
    checkApp(deps, threadId, args.app);
    const target = await targetWindow(deps.driver, args.app, args.window, deps.ownPid);
    grant(threadId, args.app);

    return { ...target, ids: { pid: target.window.pid, window_id: target.window.windowId } };
  };

  /** Either a shown element or a point, as the driver takes it. */
  const at = (threadId: string, args: { window: number; element?: string; x?: number; y?: number }, needed = true) => {
    if (args.element) {
      if (!shown.get(`${threadId}\0${args.window}`)?.tokens.has(args.element)) {
        throw new Error(`Element ${args.element} is not from the latest view of window ${args.window}. Look again.`);
      }

      return { element_token: args.element };
    }

    if (args.x !== undefined && args.y !== undefined) {
      return { x: args.x, y: args.y };
    }

    if (needed) {
      throw new Error('Give an element, or both x and y.');
    }

    return {};
  };

  const stepFor = createStepFor(cursors);
  const rememberCursor: Acting['rememberCursor'] = (key, point, windowOrigin) => {
    cursors.set(key, { x: point.x - windowOrigin.x, y: point.y - windowOrigin.y });
  };

  const acting: Acting = { deps, shown, signalled, hasMoreFor, show, stepFor, aim, rememberCursor };
  const act = createAct(acting);

  return { deps, shown, show, stepFor, guarded, picture, aim, at, act, acting };
}
