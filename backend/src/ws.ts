/**
 * Authenticated WebSocket hub.
 *
 * The backend is the only producer: the download poller broadcasts progress
 * to every open, authenticated `/ws` socket. Producers never touch sockets
 * directly, and closed sockets are dropped as soon as they emit `close`.
 */

export interface WebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

export interface WsEvent {
  type: string;
  [key: string]: unknown;
}

export interface WsHub {
  add(socket: WebSocketLike): void;
  remove(socket: WebSocketLike): void;
  broadcast(event: WsEvent): void;
  /** Number of open sockets (diagnostics and tests). */
  readonly size: number;
}

export function createWsHub(): WsHub {
  const sockets = new Set<WebSocketLike>();

  function remove(socket: WebSocketLike): void {
    sockets.delete(socket);
  }

  return {
    get size() {
      return sockets.size;
    },

    add(socket) {
      sockets.add(socket);
      socket.on('close', () => remove(socket));
    },

    remove,

    broadcast(event) {
      const payload = JSON.stringify(event);
      for (const socket of [...sockets]) {
        try {
          socket.send(payload);
        } catch {
          // A broken socket must never break the poller for everyone else.
          remove(socket);
        }
      }
    },
  };
}
