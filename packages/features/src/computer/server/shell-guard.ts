/** Turns back shell commands that reach other apps, so the model asks for the computer instead of going round it. */
import { createMiddleware, ToolMessage } from 'langchain';
import { drivesDesktop } from '@mempengy/shared/features/computer/common/desktop-control';

const REFUSAL =
  'Error: not run. Do not see or control other apps through the shell. Call computer_request_access and use the computer tools; if access is refused or switched off, tell the user.';

export function shellGuard() {
  return createMiddleware({
    name: 'desktopShellGuard',
    wrapToolCall: (request, handler) => {
      const { name, args, id } = request.toolCall;
      const isShell = name === 'bash' || name === 'bash_start';
      if (!isShell || !drivesDesktop(String((args as { command?: unknown }).command ?? ''))) {
        return handler(request);
      }

      return new ToolMessage({ content: REFUSAL, tool_call_id: id ?? '', name, status: 'error' });
    }
  });
}
