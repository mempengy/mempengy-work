// How a container ends when it is told to stop, is asked to by the system or has lost the control plane: it lets what runs finish until
// the deadline, saves, and says with its exit code whether everything was kept.
import type { Activity } from './activity';
import type { ControlConnection } from './connection';
import { EXIT, type ExitCode } from './exit';
import type { AgentHost } from './host';

/** Left of a deadline for saving, when what runs has to be cut off. */
const SAVE_MARGIN_MS = 15_000;
const FLUSH_MS = 2000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createLeaving(host: AgentHost, activity: Activity, connection: ControlConnection) {
  const finish = async (deadlineAt: number, signal: AbortSignal): Promise<ExitCode> => {
    const margin = Math.min(SAVE_MARGIN_MS, Math.max(0, deadlineAt - Date.now()) / 2);
    while (activity.isBusy() && Date.now() < deadlineAt - margin) {
      await sleep(50);
    }

    for (const chatId of activity.runningChats()) {
      host.runs.runs.stop(chatId);
    }

    await host.jobs.killAll();
    await host.runs.runs.close();
    activity.close();
    const failures = await activity.save(signal);
    connection.sendStatus(activity.status());
    await connection.flush(Math.max(0, Math.min(FLUSH_MS, deadlineAt - Date.now())));
    for (const failure of failures) {
      console.error(`[container] ${failure}`);
    }

    return failures.length ? EXIT.unsaved : EXIT.stopped;
  };

  return async (deadlineAt: number): Promise<ExitCode> => {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), Math.max(0, deadlineAt - Date.now()));
    const overdue = new Promise<ExitCode>((resolve) => deadline.signal.addEventListener('abort', () => setTimeout(() => resolve(EXIT.unsaved), FLUSH_MS)));
    const finished = finish(deadlineAt, deadline.signal).catch((error: unknown) => {
      console.error('[container] Stopping failed:', error);

      return EXIT.failed;
    });
    const code = await Promise.race([finished, overdue]);
    clearTimeout(timer);

    return code;
  };
}
