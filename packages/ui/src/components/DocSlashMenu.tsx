/** The "/" menu: the editor's own blocks, one line each, with shortcuts as the Mac writes them. */
import { filterSuggestionItems } from '@blocknote/core';
import { getDefaultReactSlashMenuItems, SuggestionMenuController, useBlockNoteEditor } from '@blocknote/react';

const MAC_KEYS: Record<string, string> = { Alt: '⌥', Shift: '⇧' };

/** "⌘-Alt-1" as "⌘⌥1". Shortcuts written for other systems are left as they are. */
const toMacShortcut = (badge: string) =>
  badge.startsWith('⌘')
    ? badge
        .split('-')
        .map((key) => MAC_KEYS[key] ?? key.toUpperCase())
        .join('')
    : badge;

export function DocSlashMenu() {
  const editor = useBlockNoteEditor();
  const getItems = async (query: string) =>
    filterSuggestionItems(
      getDefaultReactSlashMenuItems(editor).map((item) => ({ ...item, size: 'small' as const, badge: item.badge && toMacShortcut(item.badge) })),
      query
    );

  return <SuggestionMenuController triggerCharacter="/" getItems={getItems} />;
}
