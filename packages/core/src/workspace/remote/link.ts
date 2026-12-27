/** One connection between control and compute, as text frames. A WebSocket is one; so is the in-process pair the tests use. */
export interface Link {
  send(text: string): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

interface End {
  messages: ((text: string) => void)[];
  closes: (() => void)[];
  isOpen: boolean;
  peer: End | null;
}

function makeEnd(): { link: Link; end: End } {
  const end: End = { messages: [], closes: [], isOpen: true, peer: null };
  const link: Link = {
    send: (text) => {
      const peer = end.peer;
      if (!end.isOpen || !peer?.isOpen) {
        return;
      }

      setImmediate(() => {
        if (peer.isOpen) {
          peer.messages.forEach((listener) => listener(text));
        }
      });
    },
    onMessage: (listener) => void end.messages.push(listener),
    onClose: (listener) => void end.closes.push(listener),
    close: () => {
      if (!end.isOpen) {
        return;
      }

      // Anything already sent is delivered before the other end hears of the close, as on a socket.
      end.isOpen = false;
      setImmediate(() => {
        end.closes.forEach((listener) => listener());
        const peer = end.peer;
        if (peer?.isOpen) {
          peer.isOpen = false;
          peer.closes.forEach((listener) => listener());
        }
      });
    }
  };

  return { link, end };
}

/** Two ends of an in-process connection. Delivery is asynchronous, as on a socket, and closing either end closes both. */
export function createLinkPair(): [Link, Link] {
  const left = makeEnd();
  const right = makeEnd();
  left.end.peer = right.end;
  right.end.peer = left.end;

  return [left.link, right.link];
}
