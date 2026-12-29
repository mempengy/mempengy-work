// The event connection of a container that has joined, as a test drives it.
import { WebSocket } from 'ws';
import { CONTAINER_PATHS, CONTAINER_PROTOCOL_VERSION, type ContainerFrame, type ControlFrame } from '@mempengy/core/container/protocol';

type Call = Extract<ControlFrame, { type: 'call' }>;

export async function until(isDone: () => boolean | Promise<boolean>): Promise<void> {
  const givenUpAt = Date.now() + 10_000;
  while (!(await isDone())) {
    if (Date.now() > givenUpAt) {
      throw new Error('What was waited for did not happen.');
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function connectEvents(url: string, headers: Record<string, string>) {
  const socket = new WebSocket(`${url.replace('http', 'ws')}${CONTAINER_PATHS.events}`, { headers });
  const frames: ControlFrame[] = [];
  const send = (frame: ContainerFrame) => socket.send(JSON.stringify(frame));
  socket.on('message', (message) => frames.push(JSON.parse(String(message)) as ControlFrame));
  socket.on('open', () => {
    send({ type: 'hello', protocolVersion: CONTAINER_PROTOCOL_VERSION, workspaceRoot: '/workspace' });
    send({ type: 'ready' });
  });

  return {
    socket,
    frames,
    send,
    calls: () => frames.filter((frame): frame is Call => frame.type === 'call'),
    answer: (call: Call, value: unknown) => send({ type: 'answer', id: call.id, isOk: true, value })
  };
}
