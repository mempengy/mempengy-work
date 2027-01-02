import { ProvisionRefused } from '@mempengy/hub-sdk/provisioner';
import { callApi, type ApiError, type ApiTarget } from './api-client';
import type { SubnetRange } from './subnets';

/** The engine's refusal of addresses that another of its networks has. */
const isTaken = (error: unknown) => typeof (error as ApiError).status === 'number' && /overlaps/i.test((error as ApiError).message);

/** A separate bridge per lease. The only other endpoints are the control plane and the outgoing proxy.
 * Each gets 16 addresses of `range`: the engine's own choice is thousands each, and runs out after some 30 networks.
 * An internal bridge with a gateway still exposes the host, so the bridge itself must have no address. */
export class AgentNetwork {
  constructor(
    private readonly target: ApiTarget,
    private readonly range: SubnetRange,
    private readonly proxy?: string
  ) {}

  async create(name: string, hubUrl: string): Promise<void> {
    const services = new Set([hubUrl, ...(this.proxy ? [this.proxy] : [])].map((address) => new URL(address).hostname));
    await this.createInRange(name);
    try {
      for (const service of services) {
        await callApi(this.target, 'POST', `/networks/${name}/connect`, { Container: service, EndpointConfig: { Aliases: [service] } });
      }
    } catch (error) {
      await this.remove(name);
      throw error;
    }
  }

  /** Asks for one place in the range after another until the engine has it free. The socket proxy does not let this server list networks. */
  private async createInRange(name: string): Promise<void> {
    for (const subnet of this.range.candidates(name)) {
      try {
        await callApi(this.target, 'POST', '/networks/create', {
          Name: name,
          Driver: 'bridge',
          Internal: true,
          EnableIPv6: false,
          IPAM: { Driver: 'default', Config: [{ Subnet: subnet }] },
          Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
          Labels: { 'mempengy.agent': 'true' }
        });

        return;
      } catch (error) {
        if (!isTaken(error)) {
          throw error;
        }
      }
    }

    throw new ProvisionRefused('failed', `All ${this.range.count} networks of ${this.range.range} are in use. Set a larger compute.networkRange.`);
  }

  async remove(name: string): Promise<void> {
    const network = await callApi<{ Containers: Record<string, unknown> }>(this.target, 'GET', `/networks/${name}`).catch((error) => {
      if (error.status !== 404) {
        throw error;
      }
    });
    if (!network) {
      return;
    }

    for (const container of Object.keys(network.Containers)) {
      await callApi(this.target, 'POST', `/networks/${name}/disconnect`, { Container: container, Force: true });
    }

    await callApi(this.target, 'DELETE', `/networks/${name}`);
  }
}
