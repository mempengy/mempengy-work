import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { PluginPreview } from '@mempengy/shared/ipc';
import { currentOwnerId } from '../ownership';

/** How long a preview can still be installed. */
const KEPT_FOR_MS = 15 * 60_000;

export interface StagedPlugin {
  dir: string;
  preview: PluginPreview;
  at: number;
  sha?: string;
}

/**
 * What each user has looked at and not yet installed. Installs are the whole server's, but a preview is the looker's: nobody else can
 * read, replace, confirm or discard it.
 */
export class StagedPlugins {
  private readonly held = new Map<string, StagedPlugin>();

  private keyOf(pluginKey: string): string {
    return `${currentOwnerId()}\u0000${pluginKey}`;
  }

  get(pluginKey: string): StagedPlugin | undefined {
    return this.held.get(this.keyOf(pluginKey));
  }

  set(pluginKey: string, staged: StagedPlugin) {
    this.held.set(this.keyOf(pluginKey), staged);
  }

  discard(pluginKey: string) {
    this.drop(this.keyOf(pluginKey));
  }

  /** Everyone's previews that are too old to install. */
  sweep() {
    for (const [key, staged] of this.held) {
      if (Date.now() - staged.at > KEPT_FOR_MS) {
        this.drop(key);
      }
    }
  }

  clear() {
    for (const key of [...this.held.keys()]) {
      this.drop(key);
    }
  }

  private drop(key: string) {
    const staged = this.held.get(key);
    if (staged) {
      rmSync(join(staged.dir, '..'), { recursive: true, force: true });
    }

    this.held.delete(key);
  }
}
