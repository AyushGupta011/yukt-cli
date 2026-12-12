import { YuktEvent } from './types.js';

type AnyEventListener = (event: never) => void;

export class EventBus {
  private listeners: Map<string, Set<AnyEventListener>> = new Map();
  private anyListeners: Set<(event: YuktEvent) => void> = new Set();

  on<T extends YuktEvent['type']>(
    type: T,
    listener: (event: Extract<YuktEvent, { type: T }>) => void,
  ): () => void {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    const typeListeners = this.listeners.get(type)!;
    const wrapped = listener as AnyEventListener;
    typeListeners.add(wrapped);
    return () => {
      typeListeners.delete(wrapped);
    };
  }

  onAny(listener: (event: YuktEvent) => void): () => void {
    this.anyListeners.add(listener);
    return () => {
      this.anyListeners.delete(listener);
    };
  }

  emit(event: YuktEvent): void {
    const typeListeners = this.listeners.get(event.type);
    if (typeListeners) {
      for (const listener of typeListeners) {
        try {
          (listener as (e: YuktEvent) => void)(event);
        } catch (err) {
          console.error(`Error in event listener for ${event.type}:`, err);
        }
      }
    }
    for (const listener of this.anyListeners) {
      try {
        listener(event);
      } catch (err) {
        console.error(`Error in wildcard event listener for ${event.type}:`, err);
      }
    }
  }

  removeAllListeners(): void {
    this.listeners.clear();
    this.anyListeners.clear();
  }
}
