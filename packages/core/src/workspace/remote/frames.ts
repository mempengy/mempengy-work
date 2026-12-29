// What control and compute say to each other over the executor channel. Frames are JSON text, so every link (a WebSocket, an in-process
// pair in tests) carries the same thing and anything that cannot be written as plain data fails in the tests, not in a deployment.
import type { TunnelData, TunnelEnd } from '../../git-egress/tunnels';
import type { FilesScope } from '../types';

type TunnelFrame = TunnelData | TunnelEnd;

/** Bumped when a frame changes in a way an older side cannot read. Control refuses a runtime whose version it does not speak. */
export const API_VERSION = 2;

/** Compute to control, first thing after the connection opens. */
export interface HelloFrame {
  type: 'hello';
  apiVersion: number;
  runtimeId: string;
  /** The families of operations this runtime offers, so an older image keeps working with a newer control. */
  families: string[];
  /** The folder on this computer where projects live. Older computers do not say. */
  workspaceRoot?: string;
}

export interface WelcomeFrame {
  type: 'welcome';
  apiVersion: number;
}

export interface RefusedFrame {
  type: 'refused';
  /** Plain words for whoever runs the runtime. */
  reason: string;
}

export interface RequestFrame {
  type: 'request';
  /** Unique per request; replies, cancels and resumes refer to it. */
  id: string;
  /** `family.method`, a name in the op table. */
  op: string;
  /** For `files.*`: the folders the file backend is built for. */
  scope?: FilesScope;
  /** The arguments, encoded with `encodeRpcValue`. */
  args: unknown;
  runId?: string;
  chatId?: string;
  /** The lease epoch of the run that sent it. Compute refuses a lower one than it has seen for the chat, and stops older work of the chat when a higher one arrives. */
  epoch?: number;
  /** Absolute time (ms) after which compute abandons the work. */
  deadline?: number;
}

/** After a reconnect: "you may still be running this one; tell me how it ended". */
export interface ResumeFrame {
  type: 'resume';
  id: string;
}

export interface CancelFrame {
  type: 'cancel';
  id: string;
}

export interface PingFrame {
  type: 'ping' | 'pong';
}

export interface ResponseFrame {
  type: 'response';
  id: string;
  ok: boolean;
  /** For `ok`: the result, encoded with `encodeRpcValue`. */
  result?: unknown;
  error?: { message: string; name?: string; code?: string };
}

/** The answer to a resume for a request compute has no record of. */
export interface UnknownFrame {
  type: 'unknown';
  id: string;
}

/** Something that happened on compute without being asked: a background job started, printed or ended. Not a reply to a request. */
export interface EventFrame {
  type: 'event';
  channel: string;
  payload: unknown;
}

/**
 * Control to compute: what the server will do for this computer's git traffic. Sent after `welcome` and whenever it changes. With
 * `isEgressActive` false a computer has no credential to use and its commands go out as they always did.
 */
export interface ConfigFrame {
  type: 'config';
  isEgressActive: boolean;
  /** The certificate (never the key) of the authority whose certificates the server answers git hosts with. */
  egressCa?: string;
}

/** Compute to control: a command wants a connection to a host the server may answer for it. */
export interface TunnelOpenFrame {
  type: 'tunnel-open';
  id: string;
  chatId: string;
  host: string;
  port: number;
}

/** Control to compute: the server answers for this host (`accepted`), or does not and says why. */
export interface TunnelAnswerFrame {
  type: 'tunnel-answer';
  id: string;
  isAccepted: boolean;
  reason?: string;
}

export type { TunnelData as TunnelDataFrame, TunnelEnd as TunnelEndFrame } from '../../git-egress/tunnels';

export interface TurnCallFrame {
  type: 'turn-call';
  turnId: string;
  id: string;
  request: unknown;
}

export interface TurnReplyFrame {
  type: 'turn-reply' | 'turn-chunk';
  id: string;
  value?: unknown;
  error?: string;
}

export type ControlFrame =
  TurnReplyFrame | WelcomeFrame | RefusedFrame | RequestFrame | ResumeFrame | CancelFrame | PingFrame | ConfigFrame | TunnelAnswerFrame | TunnelFrame;
export type ComputeFrame = TurnCallFrame | HelloFrame | ResponseFrame | UnknownFrame | PingFrame | EventFrame | TunnelOpenFrame | TunnelFrame;

export const parseFrame = <Frame>(text: string): Frame | null => {
  try {
    const parsed = JSON.parse(text) as { type?: unknown };

    return typeof parsed?.type === 'string' ? (parsed as Frame) : null;
  } catch {
    return null;
  }
};
