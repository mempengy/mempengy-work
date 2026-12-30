import { FolderOpen, X } from 'lucide-react';
import { useState } from 'react';
import { baseName, pickProjectFolder } from '@/state';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { cn } from '@/lib/utils';
import { personaName } from '../state';
import { copy } from '@mempengy/themes/active';

/** The folders and allowed commands of a project being edited. */

/** The folders of a project being edited. The first is the main one; the rest are the added folders. */
export function useProjectFolders(onAdded: (folder: string) => void) {
  const [folders, setFolders] = useState<string[]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  const [folderError, setFolderError] = useState('');

  /** Adds a folder, or with `at` replaces the one there. */
  const pick = async (at = folders.length) => {
    const picked = await pickProjectFolder();
    if (!picked) {
      return;
    }

    const clash = folders.find((folder, i) => i !== at && (folder === picked || folder.startsWith(`${picked}/`) || picked.startsWith(`${folder}/`)));
    if (clash) {
      return setFolderError(clash === picked ? copy.dialogs.project.folderTaken : copy.dialogs.project.overlap(baseName(picked), baseName(clash)));
    }

    setFolderError('');
    setFolders(at < folders.length ? folders.map((folder, i) => (i === at ? picked : folder)) : [...folders, picked]);
    onAdded(picked);
  };

  return { folders, setFolders, missing, setMissing, folderError, setFolderError, pick };
}

export interface FolderRowProps {
  folder: string;
  isMain: boolean;
  isMissing: boolean;
  canChange: boolean;
  canRemove: boolean;
  onSetMain?: () => void;
  onChange: () => void;
  onRemove: () => void;
}

export function FolderRow({ folder, isMain, isMissing, canChange, canRemove, onSetMain, onChange, onRemove }: FolderRowProps) {
  return (
    <li className="flex items-center gap-2 py-1 pl-3 pr-1.5 text-[13px]">
      <FolderOpen size={14} className="shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1" title={folder}>
        <div className="flex items-center gap-2">
          <span className="truncate font-medium">{baseName(folder)}</span>
          {isMain && <span className="rounded-full border px-1.5 text-[10px] text-muted-foreground">{copy.dialogs.project.main}</span>}
        </div>
        <div className={cn('truncate text-xs', isMissing ? 'text-warning' : 'text-muted-foreground')}>
          {isMissing ? copy.dialogs.project.missingFolder(folder) : folder}
        </div>
      </div>
      {onSetMain && (
        <Button type="button" variant="ghost" size="sm" onClick={onSetMain}>
          {copy.dialogs.project.setMain}
        </Button>
      )}
      {canChange && (
        <Button type="button" variant="ghost" size="sm" onClick={onChange}>
          {isMissing ? copy.dialogs.project.locate : copy.dialogs.project.change}
        </Button>
      )}
      {canRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={copy.dialogs.project.removeNamed(baseName(folder))}
          title={copy.dialogs.project.remove}
          onClick={onRemove}
        >
          <X size={14} />
        </Button>
      )}
    </li>
  );
}

export interface FolderFieldProps {
  isCode: boolean;
  folders: string[];
  missing: string[];
  error: string;
  onFolders: (folders: string[]) => void;
  onPick: (at?: number) => void;
}

export function FolderField({ isCode, folders, missing, error, onFolders, onPick }: FolderFieldProps) {
  const without = (folder: string) => folders.filter((other) => other !== folder);

  return (
    <div>
      <Label className="mb-1.5">{isCode ? copy.dialogs.project.folders : copy.dialogs.project.foldersOptional}</Label>
      {folders.length === 0 && (
        <p className="mb-2 text-[13px] text-muted-foreground">{isCode ? copy.dialogs.project.chooseFolder : copy.dialogs.project.noFolder}</p>
      )}
      {folders.length > 0 && (
        <ul className="mb-2 divide-y rounded-md border bg-muted/40">
          {folders.map((folder, i) => (
            <FolderRow
              key={folder}
              folder={folder}
              isMain={i === 0 && folders.length > 1}
              isMissing={missing.includes(folder)}
              canChange={folders.length === 1 || missing.includes(folder)}
              canRemove={!isCode || folders.length > 1}
              onSetMain={i > 0 ? () => onFolders([folder, ...without(folder)]) : undefined}
              onChange={() => onPick(i)}
              onRemove={() => onFolders(without(folder))}
            />
          ))}
        </ul>
      )}
      <Button type="button" variant="outline" size="sm" onClick={() => onPick()}>
        {copy.dialogs.project.addFolder}
      </Button>
      {error && (
        <p className="mt-1.5 text-xs text-warning" role="alert">
          {error}
        </p>
      )}
      {folders.length > 1 && <p className="mt-1.5 text-xs text-muted-foreground">{copy.dialogs.project.mainNote(personaName())}</p>}
    </div>
  );
}

export function AllowedCommands({ allowed, onAllowed }: { allowed: string[]; onAllowed: (allowed: string[]) => void }) {
  return (
    <div>
      <Label className="mb-1.5">{copy.dialogs.project.allowedCommands}</Label>
      <div className="flex flex-wrap gap-1.5">
        {allowed.map((command) => (
          <span key={command} className="inline-flex items-center gap-1 rounded-md border bg-muted/40 py-0.5 pl-2 pr-1 font-mono text-xs">
            {command}
            <button
              type="button"
              aria-label={copy.dialogs.project.stopAllowing(command)}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              onClick={() => onAllowed(allowed.filter((other) => other !== command))}
            >
              <X size={11} />
            </button>
          </span>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">{copy.dialogs.project.allowedNote}</p>
    </div>
  );
}
