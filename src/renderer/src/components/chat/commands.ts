/** What typing "/" offers: the app's own commands, then the skills that are on. */
import type { SkillInfo } from '../../../../shared/ipc';
import { chatSlots } from '@/chat-slots';
import { copy } from '../../../../themes/active';

export interface Command {
  group: string;
  name: string;
  hint: string;
}

let known: Command[] | undefined;

/** The app's own commands, and the one a feature's mode adds. Made when first asked, once the features have filled their slots. */
export function commands(): Command[] {
  const group = copy.chat.commands.group;
  const mode = chatSlots.mode;
  known ??= [
    { group, name: '/compact', hint: copy.chat.commands.compact },
    ...(mode ? [{ group, name: mode.command, hint: mode.hint }] : []),
    { group, name: '/plan', hint: copy.chat.commands.plan }
  ];

  return known;
}

/** One entry per enabled skill name. The list puts the folder's first, then yours, then plugins', then the app's, so the first of a name is the one the agent gets. */
export function skillCommands(skills: SkillInfo[]): Command[] {
  const byName = new Map<string, Command>();
  for (const skill of skills) {
    const name = `/${skill.name}`;
    if (skill.enabled && !byName.has(name) && !commands().some((command) => command.name === name)) {
      byName.set(name, { group: copy.chat.commands.skillsGroup, name, hint: skill.description });
    }
  }

  return [...byName.values()];
}
