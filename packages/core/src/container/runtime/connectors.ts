// Connectors the agent adds or removes in a container. The list is the control plane's, so a change is made there; a key never passes
// through here, so a connector that needs one is added in Settings.
import type { McpServerInfo, McpServerInput } from '@mempengy/shared/ipc';
import { McpManager, splitCommand } from '../../agent/mcp/mcp';
import type { NewConnector } from '../protocol';

type Options = NonNullable<ConstructorParameters<typeof McpManager>[1]>;

export interface KeptConnectors {
  add(name: string, connector: NewConnector): Promise<void>;
  remove(name: string): Promise<void>;
}

const isAddress = (target: string) => /^https?:\/\//i.test(target);

export class ContainerConnectors extends McpManager {
  constructor(
    file: string,
    options: Options,
    private readonly kept: KeptConnectors
  ) {
    super(file, options);
  }

  override async save(name: string, input: McpServerInput): Promise<McpServerInfo[]> {
    if (input.secrets.length || input.auth) {
      throw new Error('A connector that needs a key or a sign-in is added in Settings.');
    }

    const target = input.target.trim();
    const [command, ...args] = splitCommand(target);
    await this.kept.add(name, isAddress(target) ? { url: target } : { command, args });
    await this.reload();

    return this.list();
  }

  override async remove(name: string): Promise<McpServerInfo[]> {
    await this.kept.remove(name);
    await this.reload();

    return this.list();
  }
}
