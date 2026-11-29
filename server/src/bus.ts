import { EventEmitter } from 'node:events';

/**
 * Minimal typed publish/subscribe bus. Topics are strings such as
 * `room.1.in` / `room.1.out`. The implementation is deliberately swappable:
 * a multi-process deployment can replace this with Redis Pub/Sub without
 * touching room or gateway logic.
 */
export class Bus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  publish<T>(topic: string, payload: T): void {
    this.emitter.emit(topic, payload);
  }

  /** Returns an unsubscribe function. */
  subscribe<T>(topic: string, handler: (payload: T) => void): () => void {
    this.emitter.on(topic, handler as (payload: unknown) => void);
    return () => this.emitter.off(topic, handler as (payload: unknown) => void);
  }
}
