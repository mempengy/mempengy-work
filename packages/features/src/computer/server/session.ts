/** What the computer tools share: who may use them, what each chat was last shown, and acting on a window. */
import { isHighRiskApp } from '@mempengy/shared/features/computer/common/rules';
import { errorMessage } from '@mempengy/shared/feature-api/shared';
import { threadOf, type ToolConfig } from '@mempengy/feature-api/main';
import type { AccessState } from './access';
import type { CursorAim, Point } from './cursor';
import type { ComputerDriver, WindowInfo } from './driver';
import { AppGrants, targetWindow, type ControlLock } from './guard';
import type { Step } from './overlay';
import { actionText, SCREEN_LOCKED, untrusted, type Part } from './results';
import { timePart, timeWhole, type CallTiming } from './timing';
import { SETTLE_DELAYS_MS, viewAfter } from './window-state';
import { Views, type Shown } from './views';

export interface ComputerDeps {
  driver: ComputerDriver;
  lock: ControlLock;
  /** Background workers run unattended, so they get no desktop. */
  worksAlone: (threadId: string) => boolean;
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
  /** Told how long each call took, and on what. */
  onTiming?: (call: CallTiming) => void;
  /** Where what each chat was allowed is recorded. New ones when not given. */
  grants?: AppGrants;
}

type Config = ToolConfig & { configurable?: { ls_agent_type?: string }; toolCall?: { name?: string } };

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

  if (deps.worksAlone(threadId)) {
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

/** Where a point of the latest screenshot is in the window, in points from its corner. */
function toOffset(last: Shown | undefined, px: number | undefined, py: number | undefined): Point | undefined {
  return px !== undefined && py !== undefined && last?.scale ? { x: px / last.scale, y: py / last.scale } : undefined;
}

/** The middle of an element, by the driver's token for it. */
export function centreOf(last: Shown | undefined, token: string): Point | undefined {
  const box = last?.boxes.get(token);

  return box && { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

/** Where in the window the cursor would be for what is about to be done. */
function offsetOf(last: Shown | undefined, args: Record<string, unknown>): Point | undefined {
  if (typeof args.element_token === 'string') {
    return centreOf(last, args.element_token);
  }

  return toOffset(last, (args.x ?? args.from_x) as number | undefined, (args.y ?? args.from_y) as number | undefined);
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
        const timedRun = () => timeWhole(cfg.toolCall?.name ?? 'computer', run, (timing) => deps.onTiming?.({ ...timing, threadId }));
        const turn = (turns.get(threadId) ?? Promise.resolve()).then(timedRun);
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

/** What to draw for a step in a window: the cursor at the point acted on, else where it was in this window, else its middle. */
const createStepFor =
  (cursors: Map<string, Point>) =>
  (
    threadId: string,
    { window }: Pick<Target, 'window'>,
    { text, offset: actedOn, isClick, dragTo }: { text: string; offset?: Point; isClick?: boolean; dragTo?: Point }
  ): CursorAim => {
    const key = `${threadId}\0${window.windowId}`;
    const offset = actedOn ?? cursors.get(key) ?? { x: window.width / 2, y: window.height / 2 };
    cursors.set(key, offset);

    // The window was just looked up to find it, so the cursor need not look again.
    return { text, windowId: window.windowId, offset, seen: window, ...(isClick ? { isClick } : {}), ...(dragTo ? { dragTo } : {}) };
  };

export type Target = Awaited<ReturnType<typeof targetWindow>> & { ids: { pid: number; window_id: number } };

/** What acting on a window needs of its session. */
export interface Acting {
  deps: ComputerDeps;
  shown: Views;
  signalled: Map<string, AbortSignal>;
  hasMoreFor: (key: string) => boolean;
  show: (step: Step) => Promise<void>;
  stepFor: ReturnType<typeof createStepFor>;
  aim: (threadId: string, args: { app: string; window: number }) => Promise<Target>;
  rememberCursor: (key: string, offset: Point) => void;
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
    const offset = offsetOf(shown.get(key), args);
    const dragTo = name === 'drag' ? toOffset(shown.get(key), args.to_x as number | undefined, args.to_y as number | undefined) : undefined;
    await show(stepFor(threadId, target, { text: `${doing} in ${target.appName}`, offset, isClick: name === 'click' || name === 'drag', dragTo }));
    if (signalled.get(threadId)?.aborted) {
      throw new Error('Stopped by the user.');
    }

    const result = await deps.driver.call(name, { ...target.ids, ...args });
    // A drag may have moved the window, so the cursor is remembered where it ended, relative to the window as it is now.
    if (dragTo && !result.isError) {
      await aim(threadId, request).then(
        ({ window: moved }) => rememberCursor(key, { x: target.window.x + dragTo.x - moved.x, y: target.window.y + dragTo.y - moved.y }),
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

/** The same driver, which ends the chat's use of the computer for this turn once the screen turns out to be locked. */
const stoppingAtLock = ({ driver, lock }: ComputerDeps): ComputerDriver => ({
  ...driver,
  call: async (name, args) => {
    const result = await driver.call(name, args);
    if (result.errorCode === 'screen_locked') {
      lock.block(SCREEN_LOCKED);
    }

    return result;
  }
});

export function createSession(given: ComputerDeps) {
  const deps: ComputerDeps = { ...given, driver: stoppingAtLock(given) };

  /** What was last shown of each chat's window: only those elements can be acted on. The rest places the cursor. */
  const shown = new Views(() => deps.lock.turn);

  /** Where the cursor was last put in each chat's window, from the window's corner, so it stays there between pointer actions. */
  const cursors = new Map<string, Point>();

  /** Each chat's stop signal, checked again after the overlay has taken its moment. */
  const signalled = new Map<string, AbortSignal>();

  const grants = deps.grants ?? new AppGrants();

  /** What the user is shown must never stop the work. */
  const show = async (step: Step) => {
    try {
      // A window closed mid-animation (Stop) may never answer, so this does not wait for ever.
      await timePart('overlay', () => Promise.race([deps.show?.(step), new Promise((done) => setTimeout(done, 2000).unref())]));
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
    // The call may have given a name, which the first check knows nothing about.
    checkApp(deps, threadId, target.bundleId);
    grants.grant(threadId, target.bundleId);

    return { ...target, ids: { pid: target.window.pid, window_id: target.window.windowId } };
  };

  /** Either a shown element or a point, as the driver takes it. */
  const at = (threadId: string, args: { window: number; element?: string; x?: number; y?: number }, needed = true) => {
    if (args.element) {
      const found = shown.get(`${threadId}\0${args.window}`)?.items.find((item) => item.id === args.element);
      if (!found) {
        throw new Error(`Element ${args.element} is not in the latest view of window ${args.window}. Look again.`);
      }

      return { element_token: found.token };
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
  const rememberCursor: Acting['rememberCursor'] = (key, offset) => void cursors.set(key, offset);

  const acting: Acting = { deps, shown, signalled, hasMoreFor, show, stepFor, aim, rememberCursor };
  const act = createAct(acting);

  return { deps, grants, shown, show, stepFor, guarded, picture, aim, at, act, acting };
}
