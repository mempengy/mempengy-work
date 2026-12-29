// `node apps/server/dist/index.js container`: the process in one user's container. It serves no port and holds no database; it joins the
// control plane with a one-use token (docs/container-contract.md).
import { join } from 'node:path';
import { runContainer } from '@mempengy/core/container/runtime/container';
import { mainFeatures } from '@mempengy/features/main';
import { headlessFeaturesOf } from './features';

export async function runContainerRole(): Promise<void> {
  if (process.env.PENGY_AGENT_IN_CONTAINER !== '1') {
    throw new Error('The container role needs PENGY_AGENT_IN_CONTAINER=1.');
  }

  // The built-in skills are read relative to the working directory, as the server reads them.
  process.exit(await runContainer({ mainFeatures: headlessFeaturesOf(mainFeatures), builtinSkillsDir: join(process.cwd(), 'skills') }));
}
