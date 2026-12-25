import { Download } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';

export interface DownloadChoice {
  label: string;
  onSelect: () => void;
}

/** One button for taking an artifact out: it opens a menu of the formats it can be saved as. */
export function DownloadMenu({ choices }: { choices: DownloadChoice[] }): ComponentChildren {
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon" title={copy.pane.download} aria-label={copy.pane.download}>
          <Download size={14} />
        </Button>
      </MenuTrigger>
      <MenuContent align="end" class="min-w-44">
        {choices.map((choice) => (
          <MenuItem key={choice.label} onSelect={choice.onSelect}>
            {choice.label}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
