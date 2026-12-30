import { ConnectionLost, type RpcResponse } from '@mempengy/shared/transport';

interface Waiting {
  resolve: (response: RpcResponse) => void;
  reject: (error: Error) => void;
}

/** The calls whose answers come as events, after their requests were let go. */
export class LateAnswers {
  private readonly waiting = new Map<string, Waiting>();
  /** Answers that came before their request said that they would. */
  private readonly arrived = new Map<string, RpcResponse>();
  /** Counts the event connections, as an answer sent between two of them reaches nobody. */
  private connection = 0;

  /** The connection a call is made over. Pass it to `take`. */
  get current(): number {
    return this.connection;
  }

  /** Waits for the answer `id` to a call made over `connection`. */
  take(id: string, connection: number): Promise<RpcResponse> {
    const response = this.arrived.get(id);
    this.arrived.delete(id);
    if (response) {
      return Promise.resolve(response);
    }

    if (connection !== this.connection) {
      return Promise.reject(new ConnectionLost());
    }

    return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject }));
  }

  receive(id: string, response: RpcResponse): void {
    const waiting = this.waiting.get(id);
    this.waiting.delete(id);
    if (waiting) {
      waiting.resolve(response);
    } else {
      this.arrived.set(id, response);
    }
  }

  /** The event connection was lost, and with it any answer that is not here. */
  lose(): void {
    this.connection++;
    this.arrived.clear();
    for (const { reject } of this.waiting.values()) {
      reject(new ConnectionLost());
    }

    this.waiting.clear();
  }
}
