import { YuktEvent } from './types.js';

type AnyEventListener = (event: never) => void;

export class EventBus {
  private listeners: Map<string, Set<AnyEventListener>> = new Map();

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
  }

  removeAllListeners(): void {
    this.listeners.clear();
  }
}
