import type { ComponentChildren } from 'preact';
import { runCommand } from './run-command';
import { useXlsxCommand, type XlsxCommandId } from '@betteroffice/xlsx-react';
import { Button } from '../../../src/renderer/src/components/ui/button';
import { Tip } from '../../../src/renderer/src/components/ui/tooltip';
import { cn } from '../../../src/renderer/src/lib/utils';

/** The toolbar's buttons. */

/** A click on a button must not move focus out of the grid, or the selection is lost. */
export const keepFocus = (e: Event) => e.preventDefault();

export function IconButton({
  label,
  onClick,
  disabled,
  active,
  children
}: {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  children: ComponentChildren;
}) {
  return (
    <Tip label={label}>
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onMouseDown={keepFocus}
        onClick={onClick}
        class={cn('size-9', active && 'bg-accent text-foreground')}
      >
        {children}
      </Button>
    </Tip>
  );
}

/** A button wired to one editor command: enabled and pressed state come from the editor, so it follows the selection. */
export function Cmd({
  id,
  label,
  icon,
  active
}: {
  id: 'undo' | 'redo' | 'bold' | 'italic' | 'strikethrough';
  label: string;
  icon: ComponentChildren;
  active?: boolean;
}) {
  const command = useXlsxCommand(id as XlsxCommandId);

  return (
    <IconButton
      label={command.shortcut ? `${label} (${command.shortcut})` : label}
      disabled={!command.state.enabled}
      active={active ?? command.state.active === true}
      onClick={() => void runCommand(command.execute(null as never))}
    >
      {icon}
    </IconButton>
  );
}
