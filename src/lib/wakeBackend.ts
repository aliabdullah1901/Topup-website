import { useEffect, useState } from 'react';
import { apiUrl } from './api';

export type WakeStatus = 'idle' | 'ready' | 'waking' | 'timeout';

export interface WakeSnapshot {
  status: WakeStatus;
  attempt: number;
  elapsedSec: number;
  maxWaitSec: number;
  lastError: string | null;
}

const REQUEST_TIMEOUT_MS = 6_000;
const INITIAL_DELAY_MS = 1_500;
const MAX_DELAY_MS = 6_000;
const MAX_WAIT_MS = 75_000;

let state: WakeSnapshot = {
  status: 'idle',
  attempt: 0,
  elapsedSec: 0,
  maxWaitSec: Math.round(MAX_WAIT_MS / 1000),
  lastError: null,
};

let inFlightWake: Promise<boolean> | null = null;
const listeners = new Set<(snap: WakeSnapshot) => void>();

function emit(patch: Partial<WakeSnapshot>) {
  state = { ...state, ...patch };
  for (const fn of listeners) {
    fn(state);
  }
}

export function subscribeWakeState(listener: (snap: WakeSnapshot) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

export function getWakeState(): WakeSnapshot {
  return state;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pingHealthOnce(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(apiUrl('/api/v1/health'), {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Single-flight backend readiness coordinator for cold-starting Render servers.
 * Deduplicates concurrent probes so only one wake-up loop runs at a time.
 */
export async function ensureBackendAwake(options?: { force?: boolean }): Promise<boolean> {
  if (!options?.force && state.status === 'ready') {
    return true;
  }
  if (inFlightWake) {
    return inFlightWake;
  }

  inFlightWake = (async () => {
    const startedAt = Date.now();
    let attempt = 0;
    let delayMs = INITIAL_DELAY_MS;

    // Fast initial check without flashing waking banner on warm servers
    attempt += 1;
    const firstOk = await pingHealthOnce();
    if (firstOk) {
      emit({ status: 'ready', attempt, elapsedSec: 0, lastError: null });
      return true;
    }

    emit({
      status: 'waking',
      attempt,
      elapsedSec: Math.floor((Date.now() - startedAt) / 1000),
      lastError: null,
    });

    while (Date.now() - startedAt < MAX_WAIT_MS) {
      await sleep(delayMs);
      attempt += 1;
      const elapsedSec = Math.floor((Date.now() - startedAt) / 1000);
      emit({ status: 'waking', attempt, elapsedSec });

      const ok = await pingHealthOnce();
      if (ok) {
        emit({ status: 'ready', attempt, elapsedSec: Math.floor((Date.now() - startedAt) / 1000), lastError: null });
        return true;
      }

      delayMs = Math.min(Math.round(delayMs * 1.6), MAX_DELAY_MS);
    }

    emit({
      status: 'timeout',
      attempt,
      elapsedSec: Math.floor((Date.now() - startedAt) / 1000),
      lastError: 'Server took too long to wake up. Please retry.',
    });
    return false;
  })().finally(() => {
    inFlightWake = null;
  });

  return inFlightWake;
}

export function useBackendWake(): WakeSnapshot & { retry: () => Promise<boolean> } {
  const [snap, setSnap] = useState<WakeSnapshot>(getWakeState);
  useEffect(() => subscribeWakeState(setSnap), []);
  return {
    ...snap,
    retry: () => ensureBackendAwake({ force: true }),
  };
}
