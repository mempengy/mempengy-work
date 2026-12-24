import { Check, ChevronDown, Eye, Pencil } from 'lucide-preact';
import { readOnlyDocs, setReadOnly } from '../editor-state';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { copy } from '../../../../themes/active';

const MODES = [
  { isReadOnly: false, label: copy.pane.mode.editing, icon: Pencil },
  { isReadOnly: true, label: copy.pane.mode.readOnly, icon: Eye }
];

/** Whether the user can type in this document. The agent writes to it in either mode. */
export function ModeMenu({ docId }: { docId: number }) {
  const isReadOnly = readOnlyDocs.value.has(docId);
  const { label, icon: Icon } = MODES[isReadOnly ? 1 : 0];

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="sm" class="gap-1 px-2" title={copy.pane.mode.title} aria-label={`${copy.pane.mode.title}: ${label}`}>
          <Icon size={14} />
          {/* Named only when it matters: the header's room is for the tabs. */}
          {isReadOnly && <span>{label}</span>}
          <ChevronDown size={12} />
        </Button>
      </MenuTrigger>
      <MenuContent align="end" class="min-w-40">
        {MODES.map((mode) => (
          <MenuItem key={mode.label} onSelect={() => setReadOnly(docId, mode.isReadOnly)}>
            <mode.icon size={13} />
            <span class="flex-1">{mode.label}</span>
            {mode.isReadOnly === isReadOnly && <Check size={12} />}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
