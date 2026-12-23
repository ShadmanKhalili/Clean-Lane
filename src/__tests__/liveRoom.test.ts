import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GUEST, advance, createLiveBooking, forBigScreen, normaliseBooking } from '../live/model';
import { keyFromHash, randomToken } from '../live/roomKey';
import { backupDriveUrl, driveUrl, verifyLiveUrl } from '../live/routes';
import { createLocalTransport, mirrorToBackup, type RoomState } from '../live/transport';
import { buildLiveJourney } from '../verify/journey';

const booking = (name = 'Nasreen', simulated = false) => createLiveBooking({ name, area: 'gulshan', materials: ['PET_BOTTLES'], simulated });
const accept = { type: 'accept', collector: 'Tariq' } as const;

beforeEach(() => {
  const store = new Map<string, string>();
  const target = new EventTarget();
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('StorageEvent', class extends Event { key: string; constructor(t: string, i: { key: string }) { super(t); this.key = i.key; } });
  vi.stubGlobal('window', Object.assign(target, {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    location: { origin: 'https://x.test', pathname: '/' }
  }));
});

const stateOf = (room: string) => {
  let s: RoomState | undefined;
  createLocalTransport().subscribe(room, (x) => { s = x; })();
  return s!;
};

describe('names on the big screen', () => {
  it('stay "Guest" until the presenter accepts the pickup', () => {
    const b = booking('Rude words');
    expect(forBigScreen([b], {})[0].name).toBe(GUEST);
    expect(forBigScreen([advance(b, accept)], {})[0].name).toBe('Rude words');
  });
  it('can be hidden one at a time or all at once, without touching the record', () => {
    const b = advance(booking(), accept);
    expect(forBigScreen([b], { [b.id]: true })[0].name).toBe(GUEST);
    expect(forBigScreen([b, booking('Sim', true)], {}, true).map((x) => x.name)).toEqual([GUEST, GUEST]);
    expect(b.name).toBe('Nasreen');
  });
  it('never appear on the public journey page', () => {
    const j = buildLiveJourney(advance(booking('Rude words'), accept));
    expect(JSON.stringify(j)).not.toContain('Rude words');
    expect(j.verify(null).ok).toBe(true);
  });
});

describe('offline backup', () => {
  it('carries on from the live room: same households, stages and hidden names', async () => {
    const a = advance(booking(), accept);
    const b = booking('Rafi');
    mirrorToBackup('ABCD', { bookings: [a, b], hidden: { [b.id]: true } });
    const s = stateOf('ABCD');
    expect(s.bookings.map((x) => [x.id, x.stage])).toEqual([[a.id, 'accepted'], [b.id, 'booked']]);
    expect(s.hidden).toEqual({ [b.id]: true });
    expect(await createLocalTransport().advance('ABCD', a, advance(a, { type: 'collect', weightKg: 4 }), null)).toBe('saved');
    expect(stateOf('ABCD').bookings[0].weightKg).toBe(4);
  });
  it('keeps the first of two windows acting on the same booking', async () => {
    const [w1, w2] = [createLocalTransport(), createLocalTransport()];
    const b = booking();
    await w1.create('ABCD', b);
    expect(await w1.advance('ABCD', b, advance(b, accept), null)).toBe('saved');
    expect(await w2.advance('ABCD', b, advance(b, { type: 'accept', collector: 'Late' }), null)).toBe('stale');
    expect(stateOf('ABCD').bookings[0].collector).toBe('Tariq');
  });
});

describe('presenter key', () => {
  it('travels in the fragment, and only well-formed keys are accepted', () => {
    const key = randomToken();
    const url = new URL(driveUrl('ABCD', key));
    expect(url.search).toBe('?drive=ABCD');
    expect(keyFromHash(url.hash)).toBe(key);
    expect(keyFromHash('#k=short')).toBeNull();
    expect(keyFromHash('')).toBeNull();
  });
  it('is never part of links meant for other people', () => {
    expect(verifyLiveUrl('ABCD', 'LV-AAAAAA')).not.toMatch(/k=/);
    expect(verifyLiveUrl('ABCD', 'LV-AAAAAA', true)).toContain('transport=local');
    expect(backupDriveUrl('ABCD')).toContain('transport=local');
  });
});

describe('malformed records', () => {
  it('are dropped instead of crashing the big screen', () => {
    const good = JSON.parse(JSON.stringify(booking()));
    expect(normaliseBooking(good)).not.toBeNull();
    for (const bad of [{ area: 'atlantis' }, { area: 'constructor' }, { name: 7 }, { x: 'left' }, { materials: ['GOLD'] }, { createdAt: null }]) {
      expect(normaliseBooking({ ...good, ...bad })).toBeNull();
    }
  });
});
