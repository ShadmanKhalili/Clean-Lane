import type { FirebaseOptions } from 'firebase/app';
import { normaliseBooking, stageIndex, type HiddenNames, type LiveBooking } from './model';
import { randomToken } from './roomKey';

/**
 * How live rooms are synced. Two interchangeable implementations:
 * - firebase: Firebase Realtime Database; works across phones in the room.
 * - local:    BroadcastChannel + localStorage; works across tabs/windows on one
 *             device. Used for development and as the offline backup on stage.
 */
export interface RoomState {
  bookings: LiveBooking[];
  hidden: HiddenNames;
}

/** `stale`: another device already took this step (or the room was cleared); nothing was written. */
export type AdvanceResult = 'saved' | 'stale';

export interface LiveTransport {
  readonly kind: 'firebase' | 'local';
  subscribe(room: string, onChange: (state: RoomState) => void, onError?: (e: Error) => void): () => void;
  /** Ties a room to its presenter key. Repeating it with the same key is harmless. */
  claim(room: string, key: string): Promise<void>;
  /** Audience phones create bookings without a key; simulated ones need it. */
  create(room: string, booking: LiveBooking, key?: string | null): Promise<void>;
  /** Moves a booking one step, only if it is still where the caller last saw it. */
  advance(room: string, from: LiveBooking, next: LiveBooking, key: string | null): Promise<AdvanceResult>;
  setHidden(room: string, bookingId: string, hidden: boolean, key: string | null): Promise<void>;
  reset(room: string, key: string | null): Promise<void>;
  /** Fires with the current connection state, then on every change. */
  watchConnection(onChange: (connected: boolean) => void): () => void;
}

export const sortBookings = (list: LiveBooking[]) => [...list].sort((a, b) => a.createdAt - b.createdAt);

/** Firebase rejects `undefined`; JSON round-trip drops those keys. */
export const toWire = (b: LiveBooking) => JSON.parse(JSON.stringify(b)) as LiveBooking;

const toRoomState = (raw: unknown): RoomState => {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { bookings?: Record<string, unknown>; hidden?: Record<string, unknown> };
  return {
    bookings: sortBookings(Object.values(r.bookings ?? {}).map(normaliseBooking).filter((b): b is LiveBooking => !!b)),
    hidden: Object.fromEntries(Object.entries(r.hidden ?? {}).filter(([, v]) => v === true)) as HiddenNames
  };
};

// ---------------------------------------------------------------- local

interface StoredRoom {
  bookings: Record<string, LiveBooking>;
  hidden: HiddenNames;
}

const storageKey = (room: string) => `cleanlane:room:${room}`;

const readLocal = (room: string): StoredRoom => {
  try {
    const raw = JSON.parse(window.localStorage.getItem(storageKey(room)) ?? '{}');
    return { bookings: raw?.bookings ?? {}, hidden: raw?.hidden ?? {} };
  } catch {
    return { bookings: {}, hidden: {} };
  }
};

/**
 * Keeps this device's backup copy of a live room up to date, so pressing B on
 * stage carries on from what the audience was already looking at.
 */
export const mirrorToBackup = (room: string, state: RoomState) => {
  const data: StoredRoom = { bookings: Object.fromEntries(state.bookings.map((b) => [b.id, toWire(b)])), hidden: state.hidden };
  try {
    window.localStorage.setItem(storageKey(room), JSON.stringify(data));
  } catch {
    /* storage blocked or full: the backup keeps its previous copy */
  }
};

export const createLocalTransport = (): LiveTransport => {
  const channels = new Map<string, BroadcastChannel | null>();
  const channel = (room: string) => {
    if (!channels.has(room)) {
      channels.set(room, typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(`cleanlane-live-${room}`));
    }
    return channels.get(room) ?? null;
  };
  const write = (room: string, data: StoredRoom) => {
    try {
      window.localStorage.setItem(storageKey(room), JSON.stringify(data));
    } catch {
      /* storage blocked — tabs still sync via the broadcast payload */
    }
    channel(room)?.postMessage(data);
    // BroadcastChannel does not echo to the sender; notify this tab too.
    window.dispatchEvent(new StorageEvent('storage', { key: storageKey(room) }));
  };

  return {
    kind: 'local',
    subscribe(room, onChange) {
      onChange(toRoomState(readLocal(room)));
      const ch = channel(room);
      const onMsg = (e: MessageEvent) => onChange(toRoomState(e.data));
      const onStorage = (e: StorageEvent) => {
        if (e.key === storageKey(room)) onChange(toRoomState(readLocal(room)));
      };
      ch?.addEventListener('message', onMsg);
      window.addEventListener('storage', onStorage);
      return () => {
        ch?.removeEventListener('message', onMsg);
        window.removeEventListener('storage', onStorage);
      };
    },
    async claim() {
      /* one browser: nothing to protect it from */
    },
    async create(room, booking) {
      const data = readLocal(room);
      write(room, { ...data, bookings: { ...data.bookings, [booking.id]: toWire(booking) } });
    },
    async advance(room, from, next) {
      // Read and write happen in one go, so a second window can't slip in between.
      const data = readLocal(room);
      if (data.bookings[from.id]?.stage !== from.stage) return 'stale';
      write(room, { ...data, bookings: { ...data.bookings, [next.id]: toWire(next) } });
      return 'saved';
    },
    async setHidden(room, bookingId, hidden) {
      const data = readLocal(room);
      const { [bookingId]: _, ...rest } = data.hidden;
      write(room, { ...data, hidden: hidden ? { ...rest, [bookingId]: true } : rest });
    },
    async reset(room) {
      write(room, { bookings: {}, hidden: {} });
    },
    watchConnection(onChange) {
      onChange(true);
      return () => {};
    }
  };
};

// ---------------------------------------------------------------- firebase

export const firebaseConfig = () => {
  const env = import.meta.env;
  const cfg = {
    apiKey: env.VITE_FIREBASE_API_KEY as string | undefined,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
    databaseURL: env.VITE_FIREBASE_DATABASE_URL as string | undefined,
    projectId: env.VITE_FIREBASE_PROJECT_ID as string | undefined,
    appId: env.VITE_FIREBASE_APP_ID as string | undefined
  };
  return cfg.apiKey && cfg.databaseURL && cfg.projectId ? cfg : null;
};

export const isFirebaseConfigured = () => firebaseConfig() !== null;

const isDenied = (e: unknown) => /permission.?denied/i.test(`${(e as { code?: string })?.code ?? ''} ${(e as Error)?.message ?? ''}`);

export interface FirebaseTransportOptions {
  config?: FirebaseOptions;
  emulatorHost?: string;
  /** Separate app instances behave like separate devices (used in tests). */
  appName?: string;
}

export const createFirebaseTransport = (options: FirebaseTransportOptions = {}): LiveTransport => {
  const cfg = options.config ?? firebaseConfig();
  if (!cfg) throw new Error('Firebase is not configured (VITE_FIREBASE_* env vars).');
  const emulatorHost = options.emulatorHost ?? (import.meta.env.VITE_FIREBASE_EMULATOR_HOST as string | undefined);

  // Loaded on first use so the SDK stays out of the main bundle.
  const sdk = (async () => {
    const [{ initializeApp, getApps }, db] = await Promise.all([import('firebase/app'), import('firebase/database')]);
    const app = options.appName ? initializeApp(cfg, options.appName) : (getApps()[0] ?? initializeApp(cfg));
    const database = db.getDatabase(app);
    if (emulatorHost) {
      const [host, port] = String(emulatorHost).split(':');
      db.connectDatabaseEmulator(database, host, Number(port || 9000));
    }
    return { db, database };
  })();

  /**
   * Writes several paths at once: all of them land or none do. Presenter writes
   * carry the room key plus a fresh nonce at a path nobody can read; the
   * security rules refuse the rest of the write without it. It is one string so
   * that nobody can swap the nonce and reuse the key already stored there.
   */
  const write = async (room: string, paths: Record<string, unknown>, key?: string | null) => {
    const { db, database } = await sdk;
    const updates: Record<string, unknown> = {};
    for (const [path, value] of Object.entries(paths)) updates[`rooms/${room}/${path}`] = value;
    if (key) updates[`hosts/${room}/proof`] = `${key}:${randomToken(8)}`;
    await db.update(db.ref(database), updates);
  };

  return {
    kind: 'firebase',
    subscribe(room, onChange, onError) {
      let off: (() => void) | undefined;
      let cancelled = false;
      sdk
        .then(({ db, database }) => {
          if (cancelled) return;
          off = db.onValue(db.ref(database, `rooms/${room}`), (snap) => onChange(toRoomState(snap.val())), (err) => onError?.(err));
        })
        .catch((e) => onError?.(e));
      return () => {
        cancelled = true;
        off?.();
      };
    },
    async claim(room, key) {
      const { db, database } = await sdk;
      await db.set(db.ref(database, `hosts/${room}/key`), key);
    },
    async create(room, booking, key) {
      await write(room, { [`bookings/${booking.id}`]: toWire(booking) }, booking.simulated ? key : null);
    },
    async advance(room, from, next, key) {
      // Only what this step adds is sent; sealed records are never rewritten.
      const { chain, ...fields } = toWire(next);
      const before = from as unknown as Record<string, unknown>;
      const paths: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(fields)) {
        if (typeof v !== 'object' && v !== before[k]) paths[`bookings/${next.id}/${k}`] = v;
      }
      for (const e of chain.slice(from.chain.length)) paths[`bookings/${next.id}/chain/${e.seq}`] = e;
      try {
        await write(room, paths, key);
        return 'saved';
      } catch (e) {
        if (!isDenied(e)) throw e;
        // The rules accept each step once. Refused either because someone was quicker, or because the key is wrong.
        const { db, database } = await sdk;
        const latest = normaliseBooking((await db.get(db.ref(database, `rooms/${room}/bookings/${next.id}`))).val());
        if (!latest || stageIndex(latest.stage) >= stageIndex(next.stage)) return 'stale';
        throw e;
      }
    },
    async setHidden(room, bookingId, hidden, key) {
      await write(room, { [`hidden/${bookingId}`]: hidden ? true : null }, key);
    },
    async reset(room, key) {
      await write(room, { bookings: null, hidden: null }, key);
    },
    watchConnection(onChange) {
      let off: (() => void) | undefined;
      let cancelled = false;
      sdk
        .then(({ db, database }) => {
          if (cancelled) return;
          off = db.onValue(db.ref(database, '.info/connected'), (snap) => onChange(snap.val() === true));
        })
        .catch(() => onChange(false));
      return () => {
        cancelled = true;
        off?.();
      };
    }
  };
};
