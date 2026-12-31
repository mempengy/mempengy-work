import { basename, dirname } from 'node:path';
import { tool } from '@langchain/core/tools';
import {
  implement,
  packToolResult,
  threadOf,
  thumbnail as makeThumbnail,
  unpackToolResult,
  type DesktopClientBridgeContext,
  type DesktopClientBridgeHost,
  type FeatureIpc,
  type MainFeature,
  type PackedToolResult,
  type ToolConfig
} from '@mempengy/feature-api/main';
import { placeOf } from '@mempengy/shared/feature-api/shared';
import { BROWSING_NOTE } from '@mempengy/shared/features/browser/common/guide';
import type { HeadlessBrowserManager } from './server/headless-manager';
import type { BrowserManager } from './server/manager';
import { browserTools } from './server/tools';
import { browser, browserContract } from '@mempengy/shared/features/browser/shared';

/**
 * The Electron session the tabs keep their cookies and sign-ins in, and whose requests a manager guards: each user needs one of their
 * own. A feature is not told whose it is, but the host gives every user but the local one a cache folder of their own,
 * `<cache>/browser/users/<hash>`. Undefined for the local user, who keeps the partition the app always had.
 */
export function partitionOf(cacheDir: string): string | undefined {
  return basename(dirname(cacheDir)) === 'users' ? `persist:pengy-browser-${basename(cacheDir)}` : undefined;
}

/** For work nobody waits for: Chrome going away under it, as it does when the feature closes, must not be an unhandled rejection. */
function ignoreGone(): void {}

const LOCAL_BROWSER_PROMPT_NOTE =
  'A local Desktop browser is connected and is used by default (with the user’s local sessions and network). Pass `browser: "cloud"` to `browser_open_tab` or `browser_navigate` if the user asks to use the cloud browser.';

export function resolveBrowserTarget({
  input,
  threadId,
  hasLocal,
  headlessTabs,
  lastBrowserByThread
}: {
  input: Record<string, unknown>;
  threadId: string;
  hasLocal: boolean;
  headlessTabs: readonly { id: string }[];
  lastBrowserByThread: Map<string, 'local' | 'cloud'>;
}): 'local' | 'cloud' {
  const requested = input.browser;
  if (requested === 'cloud' || requested === 'local') {
    return requested;
  }

  const tabId = typeof input.tab === 'string' ? input.tab : undefined;
  if (tabId) {
    if (headlessTabs.some((tab) => tab.id === tabId)) {
      return 'cloud';
    }

    return hasLocal ? 'local' : 'cloud';
  }

  if (lastBrowserByThread.get(threadId) === 'cloud') {
    return 'cloud';
  }

  return hasLocal ? 'local' : 'cloud';
}

async function listMergedTabs({
  bridge,
  threadId,
  input,
  signal,
  cloudTabs
}: {
  bridge: NonNullable<Parameters<NonNullable<MainFeature['setup']>>[0]['clientBridge']>;
  threadId: string;
  input: Record<string, unknown>;
  signal: AbortSignal | undefined;
  cloudTabs: ReturnType<HeadlessBrowserManager['list']>;
}): Promise<string> {
  const localText = await bridge
    .call<PackedToolResult>({ feature: 'browser', method: 'tool', threadId, args: ['browser_list_tabs', input], signal })
    .then((packed) => String(unpackToolResult(packed, false)))
    .catch(() => 'There are no browser tabs.');
  if (!cloudTabs.length) {
    return localText;
  }

  const cloudText = cloudTabs.map((tab) => `${tab.id}  [cloud]  ${tab.title || '(untitled)'}  ${tab.url || '(blank)'}`).join('\n');

  return localText === 'There are no browser tabs.' ? cloudText : `${localText}\n${cloudText}`;
}

interface ContainerBrowserWrapParts {
  baseTools: ReturnType<typeof browserTools>;
  context: Parameters<NonNullable<MainFeature['setup']>>[0];
  usedLocalInTurn: Set<string>;
  lastBrowserByThread: Map<string, 'local' | 'cloud'>;
  getHeadless: () => HeadlessBrowserManager | undefined;
}

function wrapContainerBrowserTools({ baseTools, context, usedLocalInTurn, lastBrowserByThread, getHeadless }: ContainerBrowserWrapParts) {
  const bridge = context.clientBridge;
  if (!bridge) {
    return baseTools;
  }

  return baseTools.map((entry) => {
    const isContentAndArtifact = entry.responseFormat === 'content_and_artifact';
    const fail = (text: string) => (isContentAndArtifact ? [text, undefined] : text);
    const invoke = async (rawInput: unknown, config: ToolConfig) => {
      const input = (rawInput && typeof rawInput === 'object' ? rawInput : {}) as Record<string, unknown>;
      const threadId = threadOf(config, context.resourceIdOf);
      const hasLocal = bridge.has('localBrowser', threadId);
      const cloudTabs = getHeadless()?.list(threadId) ?? [];

      if (entry.name === 'browser_list_tabs' && hasLocal) {
        return listMergedTabs({ bridge, threadId, input, signal: config.signal, cloudTabs });
      }

      const target = resolveBrowserTarget({ input, threadId, hasLocal, headlessTabs: cloudTabs, lastBrowserByThread });
      if (target === 'cloud') {
        lastBrowserByThread.set(threadId, 'cloud');

        return entry.func(input as never, undefined, config as never);
      }

      if (!hasLocal) {
        return fail(
          'Error: Local Desktop browser is not connected for this cloud. Reconnect Desktop (and enable Local browser in Settings → Clouds) or pass browser: "cloud" to use the cloud browser.'
        );
      }

      usedLocalInTurn.add(threadId);
      lastBrowserByThread.set(threadId, 'local');
      try {
        const packed = await bridge.call<PackedToolResult>({ feature: 'browser', method: 'tool', threadId, args: [entry.name, input], signal: config.signal });

        return unpackToolResult(packed, isContentAndArtifact);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        return fail(`Error: Local browser is unavailable (${message}). Reconnect Desktop or pass browser: "cloud" to use the cloud browser.`);
      }
    };

    return isContentAndArtifact
      ? tool(invoke as (input: unknown, config: ToolConfig) => Promise<[unknown, unknown]>, {
          name: entry.name,
          description: entry.description,
          schema: entry.schema,
          responseFormat: 'content_and_artifact'
        })
      : tool(invoke as (input: unknown, config: ToolConfig) => Promise<string>, {
          name: entry.name,
          description: entry.description,
          schema: entry.schema
        });
  });
}

function createDesktopBrowserBridge(parts: {
  manager: () => BrowserManager | undefined;
  managerOrThrow: () => Promise<BrowserManager>;
  desktopToolByName: Map<string, ReturnType<typeof browserTools>[number]>;
  tunnelPortsByThread: Map<string, Set<number>>;
  setBridgeHost: (host: DesktopClientBridgeHost) => void;
}) {
  return {
    capability: 'localBrowser',
    attachHost: parts.setBridgeHost,
    onPlaceDisabled: (placeId: string) => {
      parts.manager()?.closePlace(placeId);
      for (const threadId of [...parts.tunnelPortsByThread.keys()]) {
        if (placeOf(threadId) === placeId) {
          parts.tunnelPortsByThread.delete(threadId);
        }
      }
    },
    handlers: {
      tool: async ({ scopedThreadId, signal }: DesktopClientBridgeContext, toolName: unknown, args: unknown) => {
        await parts.managerOrThrow();
        const name = String(toolName);
        const entry = parts.desktopToolByName.get(name);
        if (!entry) {
          throw new Error(`Unknown browser tool: ${name}`);
        }

        const validated = (entry.schema as { parse: (input: unknown) => unknown }).parse(args);
        const result = await entry.func(validated as never, undefined, { configurable: { thread_id: scopedThreadId }, signal } as never);

        return packToolResult(result, entry.responseFormat === 'content_and_artifact');
      },
      turnEnded: ({ scopedThreadId }: DesktopClientBridgeContext) => {
        parts.manager()?.endTurn(scopedThreadId);
      },
      threadDeleted: ({ scopedThreadId }: DesktopClientBridgeContext) => {
        parts.manager()?.closeThread(scopedThreadId);
        parts.tunnelPortsByThread.delete(scopedThreadId);
      }
    }
  };
}

/**
 * The in-app browser as a feature: on Desktop, one BrowserManager owns native WebContentsViews;
 * on headless `mempengy-server`, HeadlessBrowserManager drives Chromium over CDP and livestreams frames.
 */
export const browserMain: MainFeature = {
  manifest: browser,
  devChecks: {
    browser: () => import('./dev/spike').then((spike) => spike.runBrowserSpike()),
    'browser-tabs': () => import('./dev/tabs-spike').then((spike) => spike.runBrowserTabsSpike())
  },
  devBench: async (window) => {
    const { BrowserManager: Manager } = await import('./server/manager');
    const bench = new Manager(
      window,
      (event) => event.type !== 'state' && console.log('E2E> browser event', event.type, event.id, ('byAgent' in event ? event.byAgent : undefined) ?? '')
    );

    return {
      tools: () => browserTools(() => bench),
      report: (threadId) => bench.list(threadId).map((tab) => `tab ${tab.id} ${JSON.stringify(tab.title)} ${tab.url}`),
      destroy: () => bench.destroy()
    };
  },
  async setup(context) {
    /** A tab is named by an id the window chose, so it is only the caller's to touch when the chat it belongs to is. */
    const onlyOwnTabs = (ipc: FeatureIpc): FeatureIpc => {
      for (const method of ['close', 'bounds', 'screenshot', 'still', 'navigate', 'control', 'nav', 'input']) {
        const handler = ipc.handlers[method];
        ipc.handlers[method] = (...args) => {
          const threadId = manager?.threadOfTab(String(args[0])) ?? headless?.threadOfTab(String(args[0]));
          if (threadId) {
            context.assertChat(threadId);
          }

          return handler(...args);
        };
      }

      return ipc;
    };

    let manager: BrowserManager | undefined;
    let headless: HeadlessBrowserManager | undefined;
    let bridgeHost: DesktopClientBridgeHost | undefined;
    /** Tunnel loopback ports opened on Desktop for remote cloud threads so subresources load cleanly. */
    const tunnelPortsByThread = new Map<string, Set<number>>();
    /** Container-side record of threads that used the Desktop local browser in the current turn. */
    const usedLocalInTurn = new Set<string>();
    /** Container-side record of the last browser target ('local' | 'cloud') used per thread. */
    const lastBrowserByThread = new Map<string, 'local' | 'cloud'>();
    const stopListeningBridge = !context.runtime.isDesktop ? context.clientBridge?.onChange(() => context.invalidateAgents()) : undefined;
    /** The manager loads with the first window (Desktop) or lazily spawns Chrome on first tab (Server). */
    let loading: Promise<void> | undefined;
    let isClosed = false;
    const isDesktop = context.runtime.isDesktop;
    const baseAccess = context.localAccess!;
    const localAccess = isDesktop
      ? {
          listeningPorts: async (threadId: string) => {
            if (placeOf(threadId) !== null) {
              return tunnelPortsByThread.get(threadId) ?? new Set<number>();
            }

            return baseAccess.listeningPorts(threadId);
          },
          isOffline: (threadId: string) => (placeOf(threadId) !== null ? false : baseAccess.isOffline(threadId)),
          rootsOf: (threadId: string) => (placeOf(threadId) !== null ? [] : baseAccess.rootsOf(threadId)),
          deniedPaths: baseAccess.deniedPaths
        }
      : baseAccess;
    const partition = context.runtime.partitionName ?? partitionOf(context.cacheDir());

    const ensureHeadless = async (): Promise<HeadlessBrowserManager> => {
      if (!headless) {
        const mod = await import('./server/headless-manager');
        if (isClosed) {
          throw new Error('The browser has closed.');
        }

        // Another call may have made it while the module loaded.
        headless ??= new mod.HeadlessBrowserManager(
          (event) => void context.push(browserContract, 'event', event),
          (frame) => void context.push(browserContract, 'frame', frame),
          { access: localAccess }
        );
      }

      return headless;
    };

    if (!isDesktop) {
      await ensureHeadless();
    }

    const managerOrThrow = async () => {
      await loading;
      if (!manager) {
        throw new Error('Browser is not available');
      }

      return manager;
    };

    const desktopTools = isDesktop ? browserTools(() => manager, makeThumbnail) : [];
    const desktopToolByName = new Map(desktopTools.map((entry) => [entry.name, entry] as const));
    const containerTools = () =>
      wrapContainerBrowserTools({
        baseTools: browserTools(() => headless, makeThumbnail),
        context,
        usedLocalInTurn,
        lastBrowserByThread,
        getHeadless: () => headless
      });
    const clientBridge = isDesktop
      ? createDesktopBrowserBridge({
          manager: () => manager,
          managerOrThrow,
          desktopToolByName,
          tunnelPortsByThread,
          setBridgeHost: (host) => {
            bridgeHost = host;
          }
        })
      : undefined;

    return {
      // A tab the user or the agent is using. One left open but out of sight does not keep an idle user's browser running.
      isBusy: () => Boolean(manager?.isBusy() || headless?.isBusy()),
      ...(clientBridge ? { clientBridge } : {}),
      windows: {
        created(win) {
          loading ??= import('./server/manager').then((managerModule) => {
            if (!isClosed) {
              manager = new managerModule.BrowserManager(win, (event) => void context.push(browserContract, 'event', event), {
                access: localAccess,
                partition,
                resolveRemoteLocalhost: async (scopedThreadId, remotePort) => {
                  if (!bridgeHost) {
                    return null;
                  }

                  try {
                    const tunnel = await bridgeHost.openTunnel(scopedThreadId, remotePort);
                    let ports = tunnelPortsByThread.get(scopedThreadId);
                    if (!ports) {
                      ports = new Set<number>();
                      tunnelPortsByThread.set(scopedThreadId, ports);
                    }

                    ports.add(tunnel.localPort);

                    return tunnel.localPort;
                  } catch {
                    return null;
                  }
                }
              });
            }
          });
        },
        navigated: (win) => manager?.hideIn(win),
        closing: (win, next) => manager?.leaveWindow(win, next),
        allClosed() {
          void loading?.then(() => {
            manager?.destroy();
            manager = undefined;
            loading = undefined;
          });
          void headless?.destroy();
          headless = undefined;
        }
      },
      tools: () => (isDesktop ? desktopTools : containerTools()),
      agentExtension: {
        promptNote: (toolNames) => {
          if (!toolNames.has('browser_navigate')) {
            return '';
          }

          const localHint = !isDesktop && context.clientBridge?.has('localBrowser') ? `\n${LOCAL_BROWSER_PROMPT_NOTE}` : '';

          return `\n\n${BROWSING_NOTE}${localHint}`;
        }
      },
      hooks: {
        onTurnEnd: (threadId) => {
          manager?.endTurn(threadId);
          headless?.endTurn(threadId);
          if (!isDesktop && usedLocalInTurn.delete(threadId)) {
            void context.clientBridge?.call({ feature: 'browser', method: 'turnEnded', threadId, args: [] }).catch(() => undefined);
          }
        }
      },
      onThreadDeleted: (threadId) => {
        manager?.closeThread(threadId);
        tunnelPortsByThread.delete(threadId);
        lastBrowserByThread.delete(threadId);
        void headless?.closeThread(threadId).catch(ignoreGone);
        if (!isDesktop && context.clientBridge?.has('localBrowser', threadId)) {
          void context.clientBridge.call({ feature: 'browser', method: 'threadDeleted', threadId, args: [] }).catch(() => undefined);
        }
      },
      onQuit: async () => {
        isClosed = true;
        stopListeningBridge?.();
        await loading?.catch(() => undefined);
        manager?.destroy();
        manager = undefined;
        await headless?.destroy();
        headless = undefined;
      },
      workingTabFrame: (tabId) => manager?.workingFrame(tabId),
      ipc: onlyOwnTabs(
        implement(browserContract, {
          open: async (threadId, tabId, url) =>
            isDesktop ? (await managerOrThrow()).open(threadId, tabId, url) : (await ensureHeadless()).open(threadId, tabId, url),
          close: (tabId) => {
            manager?.close(tabId);
            void headless?.close(tabId).catch(ignoreGone);
          },
          bounds: (tabId, rect) => {
            if (isDesktop) {
              manager?.setBounds(tabId, rect, context.senderWindow());
            } else {
              void headless?.setBounds(tabId, rect).catch(ignoreGone);
            }
          },
          screenshot: async (tabId) => (isDesktop ? (manager?.service(tabId)?.screenshot() ?? '') : ((await headless?.service(tabId)?.screenshot()) ?? '')),
          still: async (tabId, size) => (isDesktop ? (manager?.service(tabId)?.still(size) ?? '') : ((await headless?.service(tabId)?.still()) ?? '')),
          navigate: async (tabId, url) => {
            if (isDesktop) {
              const service = manager?.service(tabId);
              await service?.navigate(url);

              return service?.wc.getURL();
            }

            const service = (await ensureHeadless()).service(tabId);
            await service?.navigate(url);

            return service?.currentUrl;
          },
          working: () => (isDesktop ? (manager?.workingTabs() ?? []) : (headless?.workingTabs() ?? [])).filter((tab) => context.isOwnChat(tab.threadId)),
          control: (tabId, on) => {
            manager?.control(tabId, on);
            headless?.control(tabId, on);
          },
          nav: (tabId, action) => {
            if (isDesktop) {
              manager?.service(tabId)?.nav(action);
            } else {
              void headless?.service(tabId)?.nav(action).catch(ignoreGone);
            }
          },
          input: (tabId, event) => {
            if (!isDesktop && headless?.isControlled(tabId)) {
              void headless.service(tabId)?.dispatchInput(event).catch(ignoreGone);
            }
          }
        })
      )
    };
  }
};
