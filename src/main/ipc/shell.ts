import { app } from 'electron';
import { join } from 'node:path';
import type { Deps, Handlers } from './types';
import { CliCommand } from '../cli-command';
import { resolveFolder, takeOpenFolder } from '../open-folder';

const CLI_LINK = '/usr/local/bin/mempengy';

/** The channels between the app and the system around it: folders opened from outside, and the `mempengy` command. */
export const shellHandlers = ({ projects }: Deps) => {
  const cli = new CliCommand({
    source: join(process.resourcesPath, 'bin', 'mempengy'),
    link: CLI_LINK,
    platform: process.platform,
    isPackaged: app.isPackaged
  });

  return {
    'app:takeOpenRequest': () => {
      const folder = takeOpenFolder();
      if (!folder) {
        return null;
      }

      const onFolder = projects
        .tree()
        .projects.filter((project) => project.mode === 'code' && project.folderPath && resolveFolder(project.folderPath) === folder);

      return { folder, projectIds: onFolder.map((project) => project.id) };
    },
    'cli:status': () => cli.status(),
    'cli:install': () => cli.install(),
    'cli:uninstall': () => cli.uninstall()
  } satisfies Partial<Handlers>;
};
