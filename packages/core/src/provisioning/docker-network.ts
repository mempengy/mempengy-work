import { callApi, type ApiTarget } from './api-client';

/** A separate bridge per lease. The only other endpoints are the control plane and the outgoing proxy.
 * An internal bridge with a gateway still exposes the host, so the bridge itself must have no address. */
export class AgentNetwork {
  constructor(
    private readonly target: ApiTarget,
    private readonly proxy?: string
  ) {}

  async create(name: string, hubUrl: string): Promise<void> {
    const services = new Set([hubUrl, ...(this.proxy ? [this.proxy] : [])].map((address) => new URL(address).hostname));
    await callApi(this.target, 'POST', '/networks/create', {
      Name: name,
      Driver: 'bridge',
      Internal: true,
      EnableIPv6: false,
      Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
      Labels: { 'mempengy.agent': 'true' }
    });
    try {
      for (const service of services) {
        await callApi(this.target, 'POST', `/networks/${name}/connect`, { Container: service, EndpointConfig: { Aliases: [service] } });
      }
    } catch (error) {
      await this.remove(name);
      throw error;
    }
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
