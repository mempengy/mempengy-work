/** `computer_request_access`: asks the user to let this chat use the computer. The card is shown by the approval check. */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { highRiskApps, REQUEST_ACCESS } from '@mempengy/shared/features/computer/common/rules';
import { threadOf, type ToolConfig } from '@mempengy/feature-api/main';
import { COMPUTER_GUIDE } from '@mempengy/shared/features/computer/common/guide';
import type { AccessState } from './access';
import type { createObservers } from './observe';
import type { Part } from './results';
import { mayUseApp, type ComputerSession } from './session';

type Config = ToolConfig & { configurable?: { ls_agent_type?: string } };

const ANSWERS: Record<AccessState, string> = {
  allowed: `You may use the computer. The computer tools are available from your next step.\n\n${COMPUTER_GUIDE}`,
  off: 'Computer use is switched off in Settings. Tell the user, and do not try to reach the app another way.',
  denied: 'The user did not allow this. Do not ask again until their next message, and do not try to reach the app another way.',
  ask: 'The user has not allowed this yet. Do not try to reach the app another way.'
};

export function accessTool({ deps, picture }: ComputerSession, { opening }: Pick<ReturnType<typeof createObservers>, 'opening'>) {
  return tool(
    async (
      { apps, high_risk_apps }: { apps: string[]; high_risk_apps?: string[] },
      cfg: Config
    ): Promise<[string | Part[], { thumbnail: string } | undefined]> => {
      const threadId = threadOf(cfg);
      if (cfg.configurable?.ls_agent_type === 'subagent' || deps.worksAlone(threadId)) {
        return ['Error: only the main chat can use the computer.', undefined];
      }

      const state = deps.access?.(threadId) ?? 'allowed';
      const refused = highRiskApps(high_risk_apps).filter((app) => !mayUseApp(deps, threadId, app));
      const note = state === 'allowed' && refused.length ? `\n\nThe user did not allow ${refused.join(', ')}. Do not try to reach it another way.` : '';

      const answer = `${ANSWERS[state]}${note}`;
      if (state !== 'allowed') {
        return [answer, undefined];
      }

      const [view, artifact] = await picture(opening)({ names: [...apps, ...(high_risk_apps ?? [])] }, cfg);

      return [[{ type: 'text', text: answer }, ...(typeof view === 'string' ? [{ type: 'text' as const, text: view }] : view)], artifact];
    },
    {
      name: REQUEST_ACCESS,
      responseFormat: 'content_and_artifact',
      description:
        'Ask the user to let you see and control other apps on this computer, for work no file, command, connector or browser tool can do. Call it before any other computer_ tool, and again before using a high-risk app (a terminal, code editor, browser, password manager, System Settings or another AI agent); it answers at once when access is already allowed, and shows the windows of the apps you name. Never reach apps with osascript, open or screencapture instead.',
      schema: z.object({
        reason: z.string().max(200).describe('One plain sentence, shown to the user: what you need the computer for.'),
        apps: z.array(z.string().max(60)).max(6).describe('Names of the apps you expect to use, for example ["Calculator", "Notes"].'),
        high_risk_apps: z.array(z.string().max(100)).max(6).optional().describe('Bundle ids of the high-risk apps you need, for example ["com.google.Chrome"].')
      })
    }
  );
}
