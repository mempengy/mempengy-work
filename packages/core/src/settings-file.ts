import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DISK_FILES, readJson, type TextFiles } from './json-file';

/** One feature's settings: a JSON file named for it, read with its defaults beneath and written whole. */
export interface SettingsFile {
  read<Value extends object>(defaults: Value): Value;
  write(value: object): void;
  /** Called when the settings file changes outside this process (for example, via control-plane refresh in cloud mode). */
  onChange?(listener: () => void): () => void;
}

export function createSettingsFile(dir: string, id: string, files: TextFiles = DISK_FILES): SettingsFile {
  const file = join(dir, `${id}.json`);

  return {
    read: (defaults) => ({ ...defaults, ...readJson<object>(file, {}, files.read) }),
    write: (value) => {
      if (files === DISK_FILES) {
        mkdirSync(dir, { recursive: true });
      }

      files.write(file, JSON.stringify(value, null, 2));
    },
    onChange: (listener) => files.watch?.(file, listener) ?? (() => undefined)
  };
}
