// The user's settings as the loop reads them in a container: a copy of what the control plane holds, with no secret in it. A provider
// that is connected there answers with a placeholder, which the gateway replaces with the real one. Nothing here is saved.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelProvider } from '../../agent/providers/types';
import { Settings } from '../../settings';
import type { ContainerSetup } from '../protocol';

/** What stands where a key would: it opens nothing. */
export const GATEWAY_KEY = 'pengy-gateway';

/** Answers every stored secret with the placeholder, and stores none. */
export const PLACEHOLDERS = { available: () => false, encrypt: (plain: string) => plain, decrypt: () => GATEWAY_KEY };

export class ContainerSettings extends Settings {
  /** Told of the one setting the agent itself changes. */
  onSkillSwitched: (id: string, isEnabled: boolean) => void = () => undefined;

  private constructor(
    private readonly dir: string,
    providers: () => ModelProvider[]
  ) {
    super(
      dir,
      PLACEHOLDERS,
      () => ({ available: true, label: 'Container' }),
      () => providers().map((provider) => provider.meta)
    );
  }

  /** `dir` is the container's own, outside project folders. */
  static open(dir: string, setup: ContainerSetup, providers: () => ModelProvider[]): ContainerSettings {
    write(dir, setup);

    return new ContainerSettings(dir, providers);
  }

  override setDisabledSkills(ids: string[]): void {
    const before = new Set(this.disabledSkills);
    super.setDisabledSkills(ids);
    const after = new Set(this.disabledSkills);
    for (const id of new Set([...before, ...after])) {
      if (before.has(id) !== after.has(id)) {
        this.onSkillSwitched(id, !after.has(id));
      }
    }
  }

  /** The control plane's copy changed. Listeners hear of it once, as after any change. */
  apply(setup: ContainerSetup): void {
    write(this.dir, setup);
    this.reload();
  }
}

function write(dir: string, { settings, providers }: ContainerSetup): void {
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings), { mode: 0o600 });
  const connected = Object.fromEntries(providers.filter((provider) => provider.isConnected).map((provider) => [provider.id, 'connected']));
  writeFileSync(join(dir, 'secrets.json'), JSON.stringify(connected), { mode: 0o600 });
}
