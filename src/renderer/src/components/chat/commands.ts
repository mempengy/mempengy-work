/** What typing "/" offers: the app's own commands, then the skills that are on. */
import type { SkillInfo } from '../../../../shared/ipc';
import { copy } from '../../../../themes/active';

export interface Command {
  group: string;
  name: string;
  hint: string;
}

export const COMMANDS: Command[] = [
  { group: copy.chat.commands.group, name: '/compact', hint: copy.chat.commands.compact },
  { group: copy.chat.commands.group, name: '/huddle', hint: copy.chat.commands.huddle }
];

/** One entry per enabled skill name. The list puts the folder's first, then yours, then plugins', so the first of a name is the one the agent gets. */
export function skillCommands(skills: SkillInfo[]): Command[] {
  const byName = new Map<string, Command>();
  for (const s of skills) {
    const name = `/${s.name}`;
    if (s.enabled && !byName.has(name) && !COMMANDS.some((c) => c.name === name)) {
      byName.set(name, { group: copy.chat.commands.skillsGroup, name, hint: s.description });
    }
  }

  return [...byName.values()];
}
