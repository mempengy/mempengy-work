/**
 * Headless container half of Computer Use: proxies `computer_*` tools over `context.clientBridge` to the user's connected Desktop app.
 * Imports nothing from Electron, `@trycua/cua-driver`, or desktop overlays so `tests/container-imports.test.ts` stays clean.
 */
import { tool } from '@langchain/core/tools';
import { threadOf, unpackToolResult, type FeatureContext, type FeatureRuntime, type PackedToolResult, type ToolConfig } from '@mempengy/feature-api/main';
import { highRiskApps, isOffLimitsApp, REQUEST_ACCESS } from '@mempengy/shared/features/computer/common/rules';
import { ComputerAccess, recordAccessAnswers } from './access';
import type { ComputerData } from '../data/operations';
import { ChatAccessStore } from './chat-access';
import { COMPUTER_NOTE } from './prompt';
import { shellGuard } from './shell-guard';
import { COMPUTER_TOOL_LIST } from './tool-defs';

type RemoteToolConfig = ToolConfig & { configurable?: { ls_agent_type?: string } };

interface RemoteComputerDeps {
  context: FeatureContext;
  kept: ComputerData;
  worksAlone: (threadId: string) => boolean;
}

function remoteComputerTools(context: FeatureContext, worksAlone: (threadId: string) => boolean) {
  const invokeRemote = async (toolName: string, args: unknown, config: RemoteToolConfig, isPicture: boolean): Promise<unknown> => {
    const threadId = threadOf(config, context.resourceIdOf);
    if (config.configurable?.ls_agent_type === 'subagent' || worksAlone(threadId)) {
      const errorText = 'Error: only the main chat can use the computer.';

      return isPicture ? [errorText, undefined] : errorText;
    }

    const bridge = context.clientBridge;
    if (!bridge?.has('computer')) {
      const errorText = 'Error: Desktop Computer Use is not connected for this cloud.';

      return isPicture ? [errorText, undefined] : errorText;
    }

    try {
      const packed = await bridge.call<PackedToolResult>({ feature: 'computer', method: 'tool', threadId, args: [toolName, args], signal: config.signal });

      return unpackToolResult(packed, isPicture);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const errorText = `Error: ${message}`;

      return isPicture ? [errorText, undefined] : errorText;
    }
  };

  return COMPUTER_TOOL_LIST.map((def) => {
    const isPicture = def.responseFormat === 'content_and_artifact';

    return isPicture
      ? tool(async (args, config: RemoteToolConfig) => invokeRemote(def.name, args, config, true) as Promise<[unknown, unknown]>, {
          name: def.name,
          responseFormat: 'content_and_artifact',
          description: def.description,
          schema: def.schema
        })
      : tool(async (args, config: RemoteToolConfig) => invokeRemote(def.name, args, config, false) as Promise<string>, {
          name: def.name,
          description: def.description,
          schema: def.schema
        });
  });
}

export async function createRemoteComputer({ context, kept, worksAlone }: RemoteComputerDeps): Promise<FeatureRuntime> {
  const chats = new ChatAccessStore(kept);
  await chats.whenReady();
  const access = new ComputerAccess({
    // Follows Desktop's advertised mode ('always' vs 'ask'); when Desktop is set to 'never', 'computer' is not advertised at all.
    mode: () => (context.clientBridge?.has('computer:always') ? 'always' : 'ask'),
    allowAlways: () => undefined,
    isAllowedInChat: (id) => chats.isAllowed(id),
    allowInChat: (id) => chats.allow(id),
    appsAllowedInChat: (id) => chats.apps(id),
    allowAppsInChat: (id, apps) => chats.allowApps(id, apps),
    worksAlone
  });
  const tools = remoteComputerTools(context, worksAlone);
  const stopListeningBridge = context.clientBridge?.onChange(() => context.invalidateAgents());

  return {
    tools: () => (context.clientBridge?.has('computer') ? tools : []),
    agentExtension: {
      promptNoteInEveryMode: (toolNames) => (toolNames.has(REQUEST_ACCESS) ? `\n\n${COMPUTER_NOTE}` : ''),
      middleware: (toolNames) => (toolNames.has(REQUEST_ACCESS) ? [shellGuard()] : []),
      awaitsAnswer: ({ tool: toolName, callId, args, threadId }) => {
        const isAsking = toolName === REQUEST_ACCESS && access.needsCard(threadId, callId, highRiskApps(args.high_risk_apps));
        if (isAsking) {
          access.hold(threadId, callId);
        }

        return isAsking;
      },
      isSureToFail: (_threadId, call) =>
        call.name.startsWith('computer_') && call.name !== 'computer_list' && call.name !== REQUEST_ACCESS && isOffLimitsApp(call.args.app)
    },
    fullHooks: {
      onAnswers: (threadId, requests, decisions) => recordAccessAnswers(access, { threadId, requests, decisions })
    },
    listen: (bus) =>
      void bus.on('turnEnded', ({ threadId }) => {
        access.endTurn(threadId);
        if (context.clientBridge?.has('computer')) {
          void context.clientBridge.call({ feature: 'computer', method: 'turnEnded', threadId, args: [] }).catch(() => undefined);
        }
      }),
    onThreadDeleted: (threadId) => chats.forget(threadId),
    sweepOrphans: (liveChatIds) => chats.sweep(liveChatIds),
    flush: () => chats.flush(),
    isBusy: () => chats.hasPendingWrites,
    onQuit: async () => {
      stopListeningBridge?.();
      await chats.flush();
    }
  };
}
