// Why a container is refused at the door, and with which HTTP status.
import type { RefusalCode } from '../protocol';

const STATUS: Record<RefusalCode, number> = { bad_token: 401, version: 426, replaced: 409, not_allowed: 403, over_limit: 429, unavailable: 503 };

export class ContainerRefusal extends Error {
  override readonly name = 'ContainerRefusal';
  readonly status: number;

  constructor(
    readonly code: RefusalCode,
    message: string
  ) {
    super(message);
    this.status = STATUS[code];
  }
}

export const refuseReplaced = () => new ContainerRefusal('replaced', 'A newer container has taken this one’s place.');
