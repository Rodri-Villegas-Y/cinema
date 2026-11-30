import { describe, it, expect } from 'vitest';
import { createWsHub } from '../src/ws.js';

class FakeSocket {
  readonly sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  broken = false;

  private listeners = new Map<string, (() => void)[]>();

  send(data: string): void {
    if (this.broken) throw new Error('socket closed');
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
  }

  on(event: string, listener: (...args: unknown[]) => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener as () => void);
    this.listeners.set(event, list);
  }

  emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) listener();
  }
}

describe('websocket hub', () => {
  it('broadcasts a JSON event to every open socket', () => {
    const hub = createWsHub();
    const first = new FakeSocket();
    const second = new FakeSocket();
    hub.add(first);
    hub.add(second);

    hub.broadcast({ type: 'item.progress', itemId: 7, progress: 0.5 });

    const payload = JSON.stringify({
      type: 'item.progress',
      itemId: 7,
      progress: 0.5,
    });
    expect(first.sent).toEqual([payload]);
    expect(second.sent).toEqual([payload]);
    expect(hub.size).toBe(2);
  });

  it('drops a socket as soon as it closes', () => {
    const hub = createWsHub();
    const socket = new FakeSocket();
    hub.add(socket);

    socket.emit('close');

    expect(hub.size).toBe(0);
    hub.broadcast({ type: 'item.progress' });
    expect(socket.sent).toEqual([]);
  });

  it('keeps broadcasting when one socket is broken', () => {
    const hub = createWsHub();
    const broken = new FakeSocket();
    broken.broken = true;
    const healthy = new FakeSocket();
    hub.add(broken);
    hub.add(healthy);

    hub.broadcast({ type: 'item.progress', itemId: 1 });

    expect(healthy.sent).toHaveLength(1);
    expect(hub.size).toBe(1);
  });
});
