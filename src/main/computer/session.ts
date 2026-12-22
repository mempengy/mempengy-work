/** What the computer tools share: who may use them, what each chat was last shown, and acting on a window. */
import { errorMessage } from '../../shared/errors';
import { threadOf, type ToolConfig } from '../agent/tools/tool-helpers';
import type { ComputerDriver } from './driver';
import { grant, occluders, targetWindow, type ControlLock } from './guard';
import type { Step } from './overlay';
import { actionText, type Part } from './results';

export interface ComputerDeps {
  driver: ComputerDriver;
  lock: ControlLock;
  /** Background workers run unattended, so they get no desktop. */
  isWorker: (threadId: string) => boolean;
  /** Mempengy's own process. */
  ownPid: number;
  /** The setting, read on every call, so switching it off stops a run that is under way. */
  enabled?: () => boolean;
  /** Shows the user what is about to happen. */
  show?: (step: Step) => Promise<void>;
  /** A small copy of a screenshot for the transcript, as a data URL. */
  thumbnail?: (base64: string) => string | undefined;
}

type Config = ToolConfig & { configurable?: { ls_agent_type?: string } };

/** What was last shown of a chat's window. */
export interface Shown {
  tokens: Set<string>;
  centres: Map<string, { x: number; y: number }>;
  scale: number;
}

export type ComputerSession = ReturnType<typeof createSession>;

/** Throws when this call may not use the computer. */
function checkAllowed(deps: ComputerDeps, threadId: string, cfg: Config) {
  if (cfg.configurable?.ls_agent_type === 'subagent') {
    throw new Error('Sub-agents cannot use the computer. Do it in the main chat.');
  }

  if (deps.isWorker(threadId)) {
    throw new Error('Background workers cannot use the computer.');
  }

  if (deps.enabled && !deps.enabled()) {
    throw new Error('Computer use is switched off in Settings.');
  }

  if (cfg.signal?.aborted) {
    throw new Error('Stopped by the user.');
  }
}

/** Where the cursor would be for what is about to be done, in screen points. */
function pointOf(last: Shown | undefined, frame: { x: number; y: number }, args: Record<string, unknown>) {
  const px = (args.x ?? args.from_x) as number | undefined;
  const py = (args.y ?? args.from_y) as number | undefined;
  if (typeof args.element_token === 'string') {
    return last?.centres.get(args.element_token);
  }

  return px !== undefined && py !== undefined && last?.scale ? { x: frame.x + px / last.scale, y: frame.y + py / last.scale } : undefined;
}

/** Errors go back to the model as text, like every other tool's. */
function guardWith(deps: ComputerDeps, signalled: Map<string, AbortSignal>) {
  return <Args>(handler: (args: Args, threadId: string) => Promise<string | Part[]>) =>
    async (args: Args, cfg: Config): Promise<string | Part[]> => {
      try {
        const threadId = threadOf(cfg);
        checkAllowed(deps, threadId, cfg);
        deps.lock.acquire(threadId);
        if (cfg.signal) {
          signalled.set(threadId, cfg.signal);
        }

        return await handler(args, threadId);
      } catch (e) {
        return `Error: ${errorMessage(e)}`;
      }
    };
}

export function createSession(deps: ComputerDeps) {
  /** What was last shown of each chat's window: only those elements can be acted on. The rest places the cursor. */
  const shown = new Map<string, Shown>();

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

  const guarded = guardWith(deps, signalled);

  /** A tool that returns a picture also keeps a small copy of it beside the result, for the transcript; the model gets the full one. */
  const picture =
    <Args>(handler: (args: Args, threadId: string) => Promise<Part[]>) =>
    async (args: Args, cfg: Config): Promise<[string | Part[], { thumbnail: string } | undefined]> => {
      const out = await guarded(handler)(args, cfg);
      const image = Array.isArray(out) ? out.find((part) => part.type === 'image_url') : undefined;
      const thumbnail = image?.type === 'image_url' ? deps.thumbnail?.(image.image_url.url.slice(image.image_url.url.indexOf(',') + 1)) : undefined;

      return [out, thumbnail ? { thumbnail } : undefined];
    };

  /** Checks the target, records the grant (the call only got here once allowed), and gives the ids the driver wants. */
  const aim = async (threadId: string, args: { app: string; window: number }) => {
    const target = await targetWindow(deps.driver, args.app, args.window, deps.ownPid);
    grant(threadId, args.app);

    return { ...target, ids: { pid: target.window.pid, window_id: target.window.windowId } };
  };

  /** Either a shown element or a point, as the driver takes it. */
  const at = (threadId: string, args: { window: number; element?: string; x?: number; y?: number }, needed = true) => {
    if (args.element) {
      if (!shown.get(`${threadId}\0${args.window}`)?.tokens.has(args.element)) {
        throw new Error(`Element ${args.element} is not from the latest computer_look of window ${args.window}. Look again.`);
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

  const act = async (
    threadId: string,
    request: { app: string; window: number },
    { name, args, doing }: { name: string; args: Record<string, unknown>; doing: string }
  ) => {
    const target = await aim(threadId, request);
    const point = pointOf(shown.get(`${threadId}\0${request.window}`), target.window, args);
    await show({
      text: `${doing} in ${target.appName}`,
      ...(point && target.window.onScreen ? { point, windowId: target.window.windowId, occluders: occluders(target.windows, target.window) } : {})
    });
    if (signalled.get(threadId)?.aborted) {
      throw new Error('Stopped by the user.');
    }

    return actionText(await deps.driver.call(name, { ...target.ids, ...args }));
  };

  return { deps, shown, show, guarded, picture, aim, at, act };
}
