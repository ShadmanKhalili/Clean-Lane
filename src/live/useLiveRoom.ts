import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AREA_IDS, advance, createLiveBooking, type AreaId, type HiddenNames, type LiveAction, type LiveBooking } from './model';
import { ensureRoomKey, readRoomKey } from './roomKey';
import { createFirebaseTransport, createLocalTransport, isFirebaseConfigured, mirrorToBackup, type LiveTransport, type RoomState } from './transport';
import type { MaterialCategory } from '../types';

export type TransportChoice = 'auto' | 'firebase' | 'local';

const transports: Partial<Record<'firebase' | 'local', LiveTransport>> = {};

/** `?transport=local` forces the offline backup; otherwise Firebase when configured. */
export const resolveTransport = (choice: TransportChoice = 'auto'): LiveTransport => {
  const fromUrl = new URLSearchParams(window.location.search).get('transport');
  const want = choice !== 'auto' ? choice : fromUrl === 'local' || fromUrl === 'firebase' ? fromUrl : 'auto';
  const kind = want === 'local' || (want === 'auto' && !isFirebaseConfigured()) ? 'local' : 'firebase';
  if (kind === 'firebase' && !isFirebaseConfigured()) return (transports.local ??= createLocalTransport());
  return (transports[kind] ??= kind === 'firebase' ? createFirebaseTransport() : createLocalTransport());
};

export interface LiveRoom {
  bookings: LiveBooking[];
  /** Bookings whose name the presenter has hidden from the big screen. */
  hidden: HiddenNames;
  transport: LiveTransport['kind'];
  connected: boolean;
  error: string | null;
  book: (input: { name: string; area: AreaId; materials: MaterialCategory[]; simulated?: boolean }) => Promise<LiveBooking>;
  /** Resolves to null when there was nothing to do, e.g. another phone already took this step. */
  act: (bookingId: string, action: LiveAction) => Promise<LiveBooking | null>;
  setHidden: (bookingId: string, hidden: boolean) => Promise<void>;
  reset: () => Promise<void>;
}

interface LiveRoomOptions {
  /** The big screen: claims the room with its key and keeps the offline backup copy current. */
  host?: boolean;
}

const EMPTY: RoomState = { bookings: [], hidden: {} };

export const useLiveRoom = (room: string | null, choice: TransportChoice = 'auto', { host = false }: LiveRoomOptions = {}): LiveRoom => {
  const transport = useMemo(() => resolveTransport(choice), [choice]);
  const [state, setState] = useState<RoomState>(EMPTY);
  const [connected, setConnected] = useState(transport.kind === 'local');
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<LiveBooking[]>([]);
  latest.current = state.bookings;
  const shownRoom = useRef(room);

  useEffect(() => {
    if (!room) return;
    let active = true;
    setError(null);
    if (shownRoom.current !== room) {
      // Never leave the previous room's households on screen while the new one loads.
      shownRoom.current = room;
      setState(EMPTY);
    }
    const mirror = host && transport.kind === 'firebase';
    if (host) {
      transport.claim(room, ensureRoomKey(room)).catch(() => {
        if (active) setError('This room could not be secured. Press N for a new room. If it happens again, publish the latest database rules.');
      });
    }
    const offData = transport.subscribe(
      room,
      (next) => {
        setState(next);
        if (mirror) mirrorToBackup(room, next);
      },
      (e) => setError(e.message)
    );
    const offConn = transport.watchConnection(setConnected);
    return () => {
      active = false;
      offData();
      offConn();
    };
  }, [room, transport, host]);

  const book = useCallback<LiveRoom['book']>(
    async (input) => {
      if (!room) throw new Error('No room');
      const b = createLiveBooking(input);
      await transport.create(room, b, readRoomKey(room));
      return b;
    },
    [room, transport]
  );

  const act = useCallback<LiveRoom['act']>(
    async (bookingId, action) => {
      if (!room) return null;
      const current = latest.current.find((b) => b.id === bookingId);
      if (!current) return null;
      const next = advance(current, action);
      if (next === current) return null;
      return (await transport.advance(room, current, next, readRoomKey(room))) === 'saved' ? next : null;
    },
    [room, transport]
  );

  const setHidden = useCallback<LiveRoom['setHidden']>(
    async (bookingId, hidden) => {
      if (room) await transport.setHidden(room, bookingId, hidden, readRoomKey(room));
    },
    [room, transport]
  );

  const reset = useCallback(async () => {
    if (room) await transport.reset(room, readRoomKey(room));
  }, [room, transport]);

  return { ...state, transport: transport.kind, connected, error, book, act, setHidden, reset };
};

// ------------------------------------------------------------ simulator

const NAMES = ['Nasreen', 'Rafi', 'Tania', 'Imran', 'Sadia', 'Arif', 'Mitu', 'Shuvo', 'Farhana', 'Kamal', 'Nusrat', 'Tanvir', 'Rumana', 'Sabbir', 'Lamia', 'Jamil'];
const MATERIAL_MIXES: MaterialCategory[][] = [
  ['PET_BOTTLES'],
  ['PET_BOTTLES', 'CARDBOARD_OCC'],
  ['CARDBOARD_OCC'],
  ['ALUMINUM_CANS', 'PET_BOTTLES'],
  ['HDPE_RIGID', 'PET_BOTTLES'],
  ['TETRAPAK_BEVERAGE', 'CARDBOARD_OCC']
];
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const SIM_COLLECTORS = ['Rahim', 'Jahid', 'Babul'];

/**
 * Keeps the stage alive: books simulated households and walks simulated (only)
 * bookings through the journey. Real audience bookings are never touched — the
 * presenter's collector phone handles those.
 */
export const useAudienceSimulator = (live: LiveRoom, enabled: boolean, intervalMs = 5000) => {
  const liveRef = useRef(live);
  liveRef.current = live;

  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      const { bookings, book, act } = liveRef.current;
      const sims = bookings.filter((b) => b.simulated);
      const movable = sims.filter((b) => b.stage !== 'recycled');
      if (sims.length < 24 && (movable.length < 4 || Math.random() < 0.45)) {
        book({ name: pick(NAMES), area: pick(AREA_IDS), materials: pick(MATERIAL_MIXES), simulated: true }).catch(() => {});
        return;
      }
      const b = pick(movable);
      if (!b) return;
      const step: LiveAction | null =
        b.stage === 'booked' ? { type: 'accept', collector: pick(SIM_COLLECTORS) }
        : b.stage === 'accepted' ? { type: 'collect', weightKg: 2 + Math.random() * 9 }
        : b.stage === 'collected' ? { type: 'verify' }
        : b.stage === 'verified' ? { type: 'dispatch' }
        : b.stage === 'dispatched' ? { type: 'recycle' }
        : null;
      if (step) act(b.id, step).catch(() => {});
    };
    const id = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(id);
  }, [enabled, intervalMs]);
};
