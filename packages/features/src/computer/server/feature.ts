import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import type * as Electron from 'electron';
import type { DesktopClientBridgeHost, FeatureContext, FeatureRuntime, FirstPartyStartDeps } from '@mempengy/feature-api/main';
import { decodePlaceId, placeOf, type Decision } from '@mempengy/shared/feature-api/shared';
import {
  COMPUTER_MODES,
  computerContract,
  highRiskApps,
  isOffLimitsApp,
  REQUEST_ACCESS,
  type ComputerMode,
  type ComputerPermission,
  type ComputerStatus
} from '@mempengy/shared/features/computer/common/rules';
import { implement, packToolResult, thumbnail } from '@mempengy/feature-api/main';
import { ComputerAccess, recordAccessAnswers } from './access';
import type { ComputerData } from '../data/operations';
import { ChatAccessStore } from './chat-access';
import { cuaDriver, type ComputerDriver } from './driver';
import { ControlLock } from './guard';
import { LiveComputer } from './live';
import { ComputerOverlay } from './overlay';
import { TimingLog } from './timing';
import { computerTools } from './tools';
import { COMPUTER_TOOL_DEFS } from './tool-defs';
import { COMPUTER_NOTE } from './prompt';
import { shellGuard } from './shell-guard';

const nodeRequire = createRequire(import.meta.url);
const loadElectron = () => nodeRequire('electron') as typeof Electron;

const STOP_COMPUTER = 'Control+Alt+Command+Escape';

function statusOf(electron: typeof Electron): ComputerStatus {
  const isSupported = process.platform === 'darwin';

  return {
    supported: isSupported,
    accessibility: isSupported && electron.systemPreferences.isTrustedAccessibilityClient(false),
    screen: isSupported && electron.systemPreferences.getMediaAccessStatus('screen') === 'granted'
  };
}

const PERMISSION_PANES: Record<ComputerPermission, string> = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
};

interface ComputerDeps {
  context: FeatureContext;
  kept: ComputerData;
  /** What the app's own settings said before this feature kept the mode itself. */
  worksAlone: (threadId: string) => boolean;
  personaName: () => string;
  /** Electron and the driver of the desktop. A test gives its own; left out, they are the real ones. */
  electron?: typeof Electron;
  driver?: ComputerDriver | null;
}

interface ComputerBridgeParts {
  hasDriver: boolean;
  mode: () => ComputerMode;
  tools: ReturnType<typeof computerTools>;
  access: ComputerAccess;
  lock: ControlLock;
  currentHolder: () => string | null;
  setBridgeHost: (host: DesktopClientBridgeHost) => void;
}

function createComputerClientBridge({
  hasDriver,
  mode,
  tools,
  access,
  lock,
  currentHolder,
  setBridgeHost
}: ComputerBridgeParts): FeatureRuntime['clientBridge'] {
  const pendingRemoteInterrupts = new Map<string, { call: { id: string; name: string; args?: Record<string, unknown> } }[]>();
  const toolByName = new Map<string, (typeof tools)[number]>(tools.map((entry) => [entry.name, entry]));
  const schemaByName = new Map<string, { parse: (input: unknown) => unknown }>(Object.values(COMPUTER_TOOL_DEFS).map((def) => [def.name, def.schema]));

  return {
    capability: 'computer',
    isAvailable: () => hasDriver && mode() !== 'never',
    extraCapabilities: () => (mode() === 'always' ? ['computer:always'] : []),
    attachHost: setBridgeHost,
    onRemoteInterrupt: (scopedThreadId, requests) => {
      pendingRemoteInterrupts.set(scopedThreadId, requests as { call: { id: string; name: string; args?: Record<string, unknown> } }[]);
    },
    onRemoteResume: (scopedThreadId, decisions) => {
      const requests = pendingRemoteInterrupts.get(scopedThreadId);
      if (!requests) {
        return;
      }

      pendingRemoteInterrupts.delete(scopedThreadId);
      recordAccessAnswers(access, { threadId: scopedThreadId, requests, decisions: decisions as Decision[] });
    },
    onPlaceDisabled: (placeId) => {
      const holder = currentHolder();
      if (holder && placeOf(holder) === placeId) {
        lock.release(holder);
      }
    },
    handlers: {
      tool: async ({ scopedThreadId, signal }, toolName, args) => {
        const name = String(toolName);
        const entry = toolByName.get(name);
        const schema = schemaByName.get(name);
        if (!entry || !schema) {
          throw new Error(`Unknown computer tool: ${name}`);
        }

        const validated = schema.parse(args);
        const result = await entry.func(validated as never, undefined, { configurable: { thread_id: scopedThreadId }, signal } as never);

        return packToolResult(result, entry.responseFormat === 'content_and_artifact');
      },
      turnEnded: ({ scopedThreadId }) => {
        lock.release(scopedThreadId);
        access.endTurn(scopedThreadId);
        pendingRemoteInterrupts.delete(scopedThreadId);
      }
    }
  };
}

/** Computer use: macOS only, and a chat has it once the user allows it, or the setting does. */
export async function createComputer({
  context,
  kept,
  worksAlone,
  personaName,
  electron: givenElectron,
  driver: givenDriver
}: ComputerDeps): Promise<FeatureRuntime> {
  const electron = givenElectron ?? loadElectron();
  let started: FirstPartyStartDeps | undefined;
  let bridgeHost: DesktopClientBridgeHost | undefined;
  const stopRun = (threadId: string) => {
    if (decodePlaceId(threadId)) {
      void bridgeHost?.stopRemoteRun(threadId).catch(() => undefined);
      lock.release(threadId);

      return;
    }

    started?.runs.stop(threadId);
  };

  // Read at each use, not once: the setting is the caller's own, and this feature is set up once for every user.
  const mode = (): ComputerMode => {
    const stored = context.settings.read<{ mode?: ComputerMode }>({});

    return stored.mode && COMPUTER_MODES.includes(stored.mode) ? stored.mode : 'ask';
  };

  const setMode = (next: ComputerMode): ComputerMode => {
    if (COMPUTER_MODES.includes(next)) {
      context.settings.write({ mode: next });
      bridgeHost?.syncCapabilities();
    }

    return mode();
  };

  const chats = new ChatAccessStore(kept);
  await chats.whenReady();
  const access = new ComputerAccess({
    mode,
    allowAlways: () => void setMode('always'),
    isAllowedInChat: (id) => chats.isAllowed(id),
    allowInChat: (id) => chats.allow(id),
    appsAllowedInChat: (id) => chats.apps(id),
    allowAppsInChat: (id, apps) => chats.allowApps(id, apps),
    worksAlone
  });
  let stopComputer = () => {};
  // The driver loads its library on first use, so a user who never asks for the computer costs nothing.
  const platformDriver = process.platform === 'darwin' ? cuaDriver() : null;
  const driver = givenDriver === undefined ? platformDriver : givenDriver;
  const overlay = new ComputerOverlay(
    () => stopComputer(),
    personaName,
    async () => (driver ? driver.windows() : [])
  );
  const live = driver ? new LiveComputer(driver, (state) => context.push(computerContract, 'session', state)) : null;
  const isTimed = !electron.app.isPackaged || !!process.env['PENGY_COMPUTER_TIMING'];
  const timings = isTimed ? new TimingLog((line) => console.log(`[computer] ${line}`)) : null;
  /** The stop shortcut is one for the whole app: only the set-up that registered it may give it back. */
  let hasShortcut = false;
  let currentHolder: string | null = null;
  const lock = new ControlLock((holder) => {
    currentHolder = holder;
    live?.hold(holder);
    if (holder) {
      timings?.start();
    } else {
      timings?.finish();
    }

    // While a chat holds the computer, the pill's button and one shortcut stop it from whatever app is in front.
    stopComputer = holder ? () => stopRun(holder) : () => {};
    if (!holder) {
      overlay.hide();
      if (hasShortcut) {
        hasShortcut = false;
        electron.globalShortcut.unregister(STOP_COMPUTER);
      }

      return;
    }

    hasShortcut = electron.globalShortcut.register(STOP_COMPUTER, () => stopRun(holder));
    if (!hasShortcut) {
      console.warn(`[computer] The stop shortcut ${STOP_COMPUTER} is taken by another app.`);
    }
  });
  const tools = driver
    ? computerTools({
        driver,
        lock,
        worksAlone,
        ownPid: process.pid,
        access: (id) => access.state(id),
        allowsApp: (id, appId) => access.allowsApp(id, appId),
        show: (step) => {
          void live?.note(step);

          return overlay.show(step);
        },
        thumbnail,
        onTiming: (call) => timings?.add(call)
      })
    : [];

  const clientBridge = createComputerClientBridge({
    hasDriver: Boolean(driver),
    mode,
    tools,
    access,
    lock,
    currentHolder: () => currentHolder,
    setBridgeHost: (host) => {
      bridgeHost = host;
    }
  });

  return {
    tools: () => tools,
    clientBridge,
    agentExtension: {
      promptNoteInEveryMode: (toolNames) => (toolNames.has(REQUEST_ACCESS) ? `\n\n${COMPUTER_NOTE}` : ''),
      middleware: (toolNames) => (toolNames.has(REQUEST_ACCESS) ? [shellGuard()] : []),
      // The check runs again when the run resumes, so a call that asks is held: it keeps asking once answered.
      awaitsAnswer: ({ tool, callId, args, threadId }) => {
        const isAsking = tool === REQUEST_ACCESS && access.needsCard(threadId, callId, highRiskApps(args.high_risk_apps));
        if (isAsking) {
          access.hold(threadId, callId);
        }

        return isAsking;
      },
      // A call on an app that is off limits shows no card: the tool itself refuses it.
      isSureToFail: (_threadId, call) =>
        call.name.startsWith('computer_') && call.name !== 'computer_list' && call.name !== REQUEST_ACCESS && isOffLimitsApp(call.args.app)
    },
    fullHooks: {
      onAnswers: (threadId, requests, decisions) => recordAccessAnswers(access, { threadId, requests, decisions })
    },
    workingWindowId: () => live?.state?.window?.windowId,
    listen: (bus) =>
      void bus.on('turnEnded', ({ threadId }) => {
        lock.release(threadId);
        access.endTurn(threadId);
      }),
    start: (deps) => {
      started = deps;

      return implement(computerContract, {
        status: () => statusOf(electron),
        session: () => live?.state ?? null,
        showApp: () => {
          const bundleId = live?.state?.window?.bundleId;
          if (bundleId) {
            execFile('open', ['-b', bundleId], (e) => e && console.warn('[computer] Could not show the app:', e.message));
          }
        },
        openPermission: async (which) => {
          if (process.platform !== 'darwin') {
            return statusOf(electron);
          }

          // Each of these puts Mempengy into the list in System Settings, where the user then switches it on.
          if (which === 'accessibility') {
            electron.systemPreferences.isTrustedAccessibilityClient(true);
          } else {
            await electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
          }

          await electron.shell.openExternal(PERMISSION_PANES[which]);

          return statusOf(electron);
        },
        mode,
        setMode
      });
    },
    onThreadDeleted: (threadId) => chats.forget(threadId),
    sweepOrphans: (liveChatIds) => chats.sweep(liveChatIds),
    flush: () => chats.flush(),
    // Busy while a chat has the computer, and while an answer of the user's is not yet saved.
    isBusy: () => lock.isHeld || chats.hasPendingWrites,
    onQuit: async () => {
      // Letting go also stops the watch on the window, the overlay and the shortcut.
      lock.close();
      await chats.flush();
    }
  };
}
