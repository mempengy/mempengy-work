/** The two ends of a language server's pipe. A sandboxed process provides them; a test provides a fake. */
export interface LspTransport {
  write(message: string): void;
  onData(cb: (chunk: Buffer) => void): void;
  onClose(cb: () => void): void;
  kill(): void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** A small JSON-RPC client for the Language Server Protocol: requests with timeouts, notifications, and polite answers to the server's own requests. */
export class LspClient {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buf = Buffer.alloc(0);
  private closed = false;

  constructor(private transport: LspTransport) {
    transport.onData((chunk) => this.feed(chunk));
    transport.onClose(() => this.fail(new Error('The language server stopped.')));
  }

  get alive() {
    return !this.closed;
  }

  request<Result = unknown>(method: string, params: unknown, timeoutMs = 20_000): Promise<Result> {
    if (this.closed) {
      return Promise.reject(new Error('The language server stopped.'));
    }

    const id = this.nextId++;

    return new Promise<Result>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The language server did not answer ${method} in ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown) {
    if (!this.closed) {
      this.send({ jsonrpc: '2.0', method, params });
    }
  }

  close() {
    this.fail(new Error('The language server was closed.'));
    this.transport.kill();
  }

  private send(msg: object) {
    const body = JSON.stringify(msg);
    this.transport.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  private fail(e: Error) {
    if (this.closed) {
      return;
    }

    this.closed = true;
    for (const request of this.pending.values()) {
      (clearTimeout(request.timer), request.reject(e));
    }

    this.pending.clear();
  }

  private feed(chunk: Buffer) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const end = this.buf.indexOf('\r\n\r\n');
      if (end < 0) {
        return;
      }

      const len = /Content-Length:\s*(\d+)/i.exec(this.buf.subarray(0, end).toString('ascii'))?.[1];
      if (!len) {
        this.buf = this.buf.subarray(end + 4); // not a header we understand: skip it
        continue;
      }

      const start = end + 4;
      if (this.buf.length < start + Number(len)) {
        return;
      }

      const body = this.buf.subarray(start, start + Number(len)).toString('utf8');
      this.buf = this.buf.subarray(start + Number(len));
      try {
        this.handle(JSON.parse(body));
      } catch {
        // A malformed message is dropped; the request it answered will time out.
      }
    }
  }

  private handle(message: { id?: number; method?: string; result?: unknown; error?: { message?: string } }) {
    if (message.id !== undefined && message.method) {
      // The server asks us something (configuration, registering a capability): we have nothing to add.
      this.send({ jsonrpc: '2.0', id: message.id, result: message.method === 'workspace/configuration' ? [] : null });

      return;
    }

    if (message.id === undefined) {
      return;
    } // a notification (logs, diagnostics): not used

    const request = this.pending.get(message.id);
    if (!request) {
      return;
    }

    this.pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) {
      request.reject(new Error(message.error.message ?? 'The language server returned an error.'));
    } else {
      request.resolve(message.result);
    }
  }
}
