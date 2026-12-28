import { duplexPair, type Duplex } from 'node:stream';
import type { TunnelAnswerFrame } from '../workspace/remote/frames';
import type { EgressHandler } from './handler';

/** One frame about a tunnel: what each side of the executor channel sends to carry a connection. */
export interface TunnelData {
  type: 'tunnel-data';
  id: string;
  /** Base64. */
  payload: string;
}

export interface TunnelEnd {
  type: 'tunnel-end';
  id: string;
}

type Sender = (frame: TunnelData | TunnelEnd) => void;

/**
 * The connections that go over the executor channel, by id. Each end keeps its half of every connection as a stream: what is written to
 * it is sent as frames, and frames that arrive are written to the other half.
 */
export class Tunnels {
  private readonly open = new Map<string, Duplex>();

  constructor(private readonly send: Sender) {}

  /** Starts carrying `stream` as tunnel `id`: its output goes out as frames, and frames for `id` come out as its input. */
  carry(id: string, stream: Duplex): void {
    this.open.set(id, stream);
    stream.on('data', (chunk: Buffer) => this.send({ type: 'tunnel-data', id, payload: Buffer.from(chunk).toString('base64') }));
    const finished = () => {
      if (this.open.get(id) === stream) {
        this.open.delete(id);
        this.send({ type: 'tunnel-end', id });
      }
    };

    stream.on('end', finished);
    stream.on('close', finished);
    stream.on('error', () => stream.destroy());
  }

  receive(frame: TunnelData | TunnelEnd): void {
    const stream = this.open.get(frame.id);
    if (!stream) {
      return;
    }

    if (frame.type === 'tunnel-data') {
      stream.write(Buffer.from(frame.payload, 'base64'));
    } else {
      this.open.delete(frame.id);
      stream.end();
    }
  }

  /** The connection to the other side is gone: everything carried over it ends. */
  closeAll(): void {
    for (const stream of this.open.values()) {
      stream.destroy();
    }

    this.open.clear();
  }
}

/** The server's side of a computer asking to open a connection to a host: answers it, and serves the host over the tunnel if allowed. */
export async function openTunnel(
  parts: { egress: EgressHandler | undefined; ownerId: string; tunnels: Tunnels; send: (frame: TunnelAnswerFrame) => void },
  frame: { id: string; chatId: string; host: string; port: number }
): Promise<void> {
  const answer = (isAccepted: boolean, reason?: string) => parts.send({ type: 'tunnel-answer', id: frame.id, isAccepted, ...(reason ? { reason } : {}) });
  try {
    const opened = parts.egress
      ? await parts.egress.open({ ownerId: parts.ownerId, chatId: frame.chatId, host: frame.host, port: frame.port })
      : { refusal: 'This server has no git credentials to use.' };
    if ('refusal' in opened) {
      return answer(false, opened.refusal);
    }

    const [outside, inside] = duplexPair();
    parts.tunnels.carry(frame.id, outside);
    answer(true);
    await opened.serve(inside);
  } catch (failure) {
    answer(false, (failure as Error).message);
  }
}
