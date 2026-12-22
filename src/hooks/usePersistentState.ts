import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { localDay, rebaseSeed, daysBetween } from '../utils/seedTime';

/**
 * Bump STORAGE_VERSION whenever the shape of persisted data changes; older
 * snapshots are then ignored instead of crashing the app with a stale schema.
 */
// v2: custody records gained real hash-chain seals.
// v3: seed gained full custody journeys for the demo lots.
// v4: pickup records live in one `lane` slice, saved with the day they belong to.
export const STORAGE_VERSION = 4;
export const STORAGE_PREFIX = `cleanlane:v${STORAGE_VERSION}:`;

/** The day this page was loaded. All demo dates in memory are relative to it. */
const SESSION_DAY = localDay();

interface Saved<T> {
  day: string;
  value: T;
}

export const pack = <T,>(value: T, day: string = SESSION_DAY): string => JSON.stringify({ day, value } satisfies Saved<T>);

/**
 * Reads a snapshot. The demo's story is always "today", so a snapshot saved on
 * an earlier day has its dates moved forward: a pickup booked for today during
 * last night's rehearsal is still today's pickup this morning.
 */
export const unpack = <T,>(raw: string, today: string = SESSION_DAY, afterShift?: (value: T) => T): T => {
  const saved = JSON.parse(raw) as Saved<T>;
  const days = daysBetween(saved.day, today);
  if (!days) return saved.value;
  const shifted = rebaseSeed(saved.value, days);
  return afterShift ? afterShift(shifted) : shifted;
};

/**
 * Drop-in replacement for `useState` that survives page reloads. Storage can be
 * unavailable (private mode, quota, sandboxed iframes) — in that case it quietly
 * degrades to in-memory state.
 */
export function usePersistentState<T>(
  key: string,
  initial: T | (() => T),
  /** Runs after saved dates were moved, e.g. to re-seal records whose hash covers a date. */
  afterShift?: (value: T) => T
): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
      if (raw !== null) return unpack(raw, SESSION_DAY, afterShift);
    } catch {
      /* unreadable or blocked: start from the default */
    }
    return typeof initial === 'function' ? (initial as () => T)() : initial;
  });
  const isFirst = useRef(true);

  useEffect(() => {
    if (isFirst.current) {
      isFirst.current = false;
      return;
    }
    try {
      window.localStorage.setItem(STORAGE_PREFIX + key, pack(state));
    } catch {
      /* storage full or blocked — keep working in memory */
    }
  }, [key, state]);

  return [state, setState];
}

/** Removes every persisted Clean Lane key (all versions). */
export const clearPersistedState = () => {
  try {
    Object.keys(window.localStorage)
      .filter((k) => k.startsWith('cleanlane:'))
      .forEach((k) => window.localStorage.removeItem(k));
  } catch {
    /* ignore */
  }
};
