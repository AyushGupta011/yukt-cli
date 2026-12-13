import React, { createContext, useContext, useEffect, useState } from 'react';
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

function useStandaloneSpinnerTick(active: boolean): number {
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

const SpinnerContext = createContext<number | null>(null);

export const SpinnerProvider: React.FC<{ active: boolean; children: React.ReactNode }> = React.memo(
  ({ active, children }) => {
    const tick = useStandaloneSpinnerTick(active);
    return <SpinnerContext.Provider value={tick}>{children}</SpinnerContext.Provider>;
  },
);

export function useSpinnerTick(active = true): number {
  const contextTick = useContext(SpinnerContext);
  const localTick = useStandaloneSpinnerTick(active && contextTick === null);
  return contextTick ?? localTick;
}

export const PulseSpinner: React.FC = React.memo(() => {
  const tick = useSpinnerTick(true);

  return <Text>{SPINNER_FRAMES[tick % SPINNER_FRAMES.length]}</Text>;
});
