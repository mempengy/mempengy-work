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
  { group: copy.chat.commands.group, name: '/huddle', hint: copy.chat.commands.huddle },
  { group: copy.chat.commands.group, name: '/plan', hint: copy.chat.commands.plan }
];

/** One entry per enabled skill name. The list puts the folder's first, then yours, then plugins', then the app's, so the first of a name is the one the agent gets. */
export function skillCommands(skills: SkillInfo[]): Command[] {
  const byName = new Map<string, Command>();
  for (const skill of skills) {
    const name = `/${skill.name}`;
    if (skill.enabled && !byName.has(name) && !COMMANDS.some((command) => command.name === name)) {
      byName.set(name, { group: copy.chat.commands.skillsGroup, name, hint: skill.description });
    }
  }

  return [...byName.values()];
}
