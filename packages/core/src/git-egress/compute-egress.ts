import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { duplexPair, type Duplex } from 'node:stream';
import type { ConfigFrame, TunnelAnswerFrame, TunnelOpenFrame } from '../workspace/remote/frames';
import { writeCaBundle, type EgressPort } from './port';
import { Tunnels, type TunnelData, type TunnelEnd } from './tunnels';

type Send = (frame: TunnelOpenFrame | TunnelData | TunnelEnd) => void;

/** How long the server has to answer a request to open a connection. */
const ANSWER_TIMEOUT_MS = 15_000;

/**
 * The computer's side of git egress: what the server told it, and connections to the server for hosts it answers. A command's connection
 * to such a host is carried over the executor channel, so the computer needs no route to the server beyond the channel it dialed.
 */
export class ComputeEgress implements EgressPort {
  private isConfigured = false;
  private bundle: string | undefined;
  private send: Send = () => undefined;
  private readonly waiting = new Map<string, (answer: TunnelAnswerFrame) => void>();
  private readonly tunnels = new Tunnels((frame) => this.send(frame));

  /** `folder` is where the CA bundle is written; commands read it, so it must not be somewhere commands cannot see. */
  constructor(private readonly folder: string) {}

  /** Connects it to the open channel, or to nothing (null) when the channel is gone. */
  attach(send: Send | null): void {
    if (!send) {
      this.tunnels.closeAll();
      for (const [id, resolve] of this.waiting) {
        resolve({ type: 'tunnel-answer', id, isAccepted: false, reason: 'The connection to the server was lost.' });
      }

      this.waiting.clear();
    }

    this.send = send ?? (() => undefined);
  }

  configure(frame: ConfigFrame): void {
    this.isConfigured = frame.isEgressActive && !!frame.egressCa;
    if (this.isConfigured && frame.egressCa) {
      this.bundle = writeCaBundle(this.folder, frame.egressCa);
      writeFileSync(join(this.folder, 'egress-ca.pem'), frame.egressCa);
    } else {
      this.bundle = undefined;
    }
  }

  isActive(): boolean {
    return this.isConfigured;
  }

  caBundlePath(): string | undefined {
    return this.bundle;
  }

  caCertificatePath(): string | undefined {
    return this.bundle ? join(this.folder, 'egress-ca.pem') : undefined;
  }

  receive(frame: TunnelAnswerFrame | TunnelData | TunnelEnd): void {
    if (frame.type === 'tunnel-answer') {
      this.waiting.get(frame.id)?.(frame);
      this.waiting.delete(frame.id);
    } else {
      this.tunnels.receive(frame);
    }
  }

  async open(request: { chatId: string; host: string; port: number }): Promise<Duplex | null> {
    const id = randomUUID();
    const answer = new Promise<TunnelAnswerFrame>((resolve) => {
      this.waiting.set(id, resolve);
      setTimeout(() => {
        if (this.waiting.delete(id)) {
          resolve({ type: 'tunnel-answer', id, isAccepted: false, reason: 'The server did not answer.' });
        }
      }, ANSWER_TIMEOUT_MS).unref();
    });
    this.send({ type: 'tunnel-open', id, ...request });
    const reply = await answer;
    if (!reply.isAccepted) {
      return null;
    }

    const [mine, carried] = duplexPair();
    this.tunnels.carry(id, carried);

    return mine;
  }
}
