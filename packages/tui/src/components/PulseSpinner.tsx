import React, { useEffect, useState } from 'react';
import { Text } from 'ink';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
const TICK_INTERVAL_MS = 200;

let sharedTick = 0;
let sharedTimer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<(tick: number) => void>();

function ensureTickerRunning(): void {
  if (sharedTimer !== null) return;
  sharedTimer = setInterval(() => {
    sharedTick += 1;
    for (const listener of listeners) {
      listener(sharedTick);
    }
  }, TICK_INTERVAL_MS);
  sharedTimer.unref?.();
}

function stopTickerIfIdle(): void {
  if (listeners.size === 0 && sharedTimer !== null) {
    clearInterval(sharedTimer);
    sharedTimer = null;
  }
}

export function useSpinnerTick(active = true): number {
  const [tick, setTick] = useState<number>(sharedTick);

  useEffect(() => {
    if (!active) return;
    const listener = (nextTick: number) => setTick(nextTick);
    listeners.add(listener);
    ensureTickerRunning();
    return () => {
      listeners.delete(listener);
      stopTickerIfIdle();
    };
  }, [active]);

  return tick;
}

export const PulseSpinner: React.FC = React.memo(() => {
  const tick = useSpinnerTick(true);

  return <Text>{SPINNER_FRAMES[tick % SPINNER_FRAMES.length]}</Text>;
});
