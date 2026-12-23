/**
 * The presenter's room key.
 *
 * Whoever holds it can move bookings along, hide names and clear the room.
 * The audience only ever gets the room code. The big screen creates the key and
 * claims the room with it; the collector phone receives it from the QR code.
 *
 * There is deliberately no Firebase sign-in: anonymous sign-ups are rate-limited
 * per network address, and a whole audience on venue Wi-Fi shares one address.
 */
const KEY_RE = /^[A-Za-z0-9_-]{20,64}$/;
const storageKey = (room: string) => `cleanlane:room-key:${room}`;
/** Used when storage is blocked (some private windows). */
const memory = new Map<string, string>();

export const randomToken = (bytes = 16) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

export const readRoomKey = (room: string): string | null => {
  const inMemory = memory.get(room);
  if (inMemory) return inMemory;
  try {
    const saved = window.localStorage.getItem(storageKey(room));
    return saved && KEY_RE.test(saved) ? saved : null;
  } catch {
    return null;
  }
};

export const saveRoomKey = (room: string, key: string) => {
  memory.set(room, key);
  try {
    window.localStorage.setItem(storageKey(room), key);
  } catch {
    /* storage blocked: the in-memory copy lasts until the page closes */
  }
};

export const ensureRoomKey = (room: string): string => {
  const existing = readRoomKey(room);
  if (existing) return existing;
  const key = randomToken();
  saveRoomKey(room, key);
  return key;
};

export const keyFromHash = (hash: string): string | null => {
  const key = new URLSearchParams(hash.replace(/^#/, '')).get('k');
  return key && KEY_RE.test(key) ? key : null;
};

/** Collector phone: keep the key from the scanned link, then drop it from the address bar. */
export const adoptRoomKeyFromUrl = (room: string): string | null => {
  const key = keyFromHash(window.location.hash);
  if (key) {
    saveRoomKey(room, key);
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  return readRoomKey(room);
};
