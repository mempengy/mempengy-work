import { categoryOf } from '@mempengy/shared/policy';

/** Runs a command the user can read. `execute` is what `bash` was called in older chats. */
export const isShellTool = (name: string) => name === 'execute' || categoryOf(name) === 'command';

/** Changes a file of the workspace. `delete` is only in older chats. */
export const isFileEdit = (name: string) => name === 'delete' || categoryOf(name) === 'edit';
