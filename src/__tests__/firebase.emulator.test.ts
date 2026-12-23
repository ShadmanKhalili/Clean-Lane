/**
 * Runs only against the Firebase Realtime Database emulator:
 *   FIREBASE_EMULATOR=127.0.0.1:9000 npx vitest run firebase.emulator
 * (start it with `npx firebase-tools emulators:start --only database --project demo-cleanlane`).
 *
 * Uses the app's real transport. Each client is a separate Firebase app, so it
 * behaves like a separate phone.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteApp, getApps, initializeApp } from 'firebase/app';
import { connectDatabaseEmulator, get, getDatabase, goOffline, goOnline, ref, set, update, type Database } from 'firebase/database';
import { advance, createLiveBooking, newRoomCode, verifyLiveChain, type LiveAction, type LiveBooking } from '../live/model';
import { randomToken } from '../live/roomKey';
import { createFirebaseTransport, toWire, type LiveTransport, type RoomState } from '../live/transport';

const host = process.env.FIREBASE_EMULATOR;
const suite = host ? describe : describe.skip;
const config = { projectId: 'demo-cleanlane', databaseURL: `http://${host}?ns=demo-cleanlane-default-rtdb` };
const STEPS: LiveAction[] = [{ type: 'accept', collector: 'Tariq' }, { type: 'collect', weightKg: 7.5 }, { type: 'verify' }, { type: 'dispatch' }, { type: 'recycle' }];
const DENIED = /permission/i;

suite('Live rooms on Firebase (emulator)', () => {
  let stage: LiveTransport;
  let phoneA: LiveTransport;
  let phoneB: LiveTransport;
  let audience: LiveTransport;
  /** Someone with the room code and the Firebase config, writing directly. */
  let attacker: Database;
  let room: string;
  let key: string;

  const device = (appName: string) => createFirebaseTransport({ config, emulatorHost: host, appName });
  const book = async (name = 'Nasreen', t: LiveTransport = audience) => {
    const b = createLiveBooking({ name, area: 'gulshan', materials: ['PET_BOTTLES', 'CARDBOARD_OCC'] });
    await t.create(room, b);
    return b;
  };
  const step = async (b: LiveBooking, action: LiveAction, t = phoneA) => {
    const next = advance(b, action);
    expect(await t.advance(room, b, next, key)).toBe('saved');
    return next;
  };
  const read = (path = '') => get(ref(attacker, `rooms/${room}${path}`)).then((s) => s.val());
  const until = (t: LiveTransport, ok: (s: RoomState) => boolean) =>
    new Promise<RoomState>((resolve, reject) => {
      const off = t.subscribe(room, (s) => { if (ok(s)) { setTimeout(() => off()); resolve(s); } }, reject);
    });

  beforeAll(() => {
    [stage, phoneA, phoneB, audience] = ['stage', 'phone-a', 'phone-b', 'audience'].map(device);
    attacker = getDatabase(initializeApp(config, 'attacker'));
    const [h, p] = host!.split(':');
    connectDatabaseEmulator(attacker, h, Number(p));
  });
  beforeEach(async () => {
    room = newRoomCode();
    key = randomToken();
    await stage.claim(room, key);
  });
  afterAll(() => Promise.all(getApps().map((a) => deleteApp(a))));

  it('syncs a booking through the whole journey with an intact chain', async () => {
    let b = await book();
    for (const s of STEPS) b = await step(b, s);
    const seen = (await until(stage, (s) => s.bookings[0]?.stage === 'recycled')).bookings[0];
    expect(seen).toEqual(toWire(b));
    expect(seen.chain).toHaveLength(6);
    expect(verifyLiveChain(seen).ok).toBe(true);
  });

  describe('two phones at once', () => {
    it('lets exactly one win every step, and keeps the winner intact', async () => {
      let b = await book();
      for (const s of STEPS) {
        const a1 = advance(b, s.type === 'accept' ? { ...s, collector: 'Tariq' } : s.type === 'collect' ? { ...s, weightKg: 5 } : s, 1000);
        const a2 = advance(b, s.type === 'accept' ? { ...s, collector: 'Rahim' } : s.type === 'collect' ? { ...s, weightKg: 9 } : s, 2000);
        const results = await Promise.all([phoneA.advance(room, b, a1, key), phoneB.advance(room, b, a2, key)]);
        expect([...results].sort()).toEqual(['saved', 'stale']);
        const stored = (await until(stage, (st) => st.bookings[0]?.stage === a1.stage)).bookings[0];
        expect(stored).toEqual(toWire(results[0] === 'saved' ? a1 : a2));
        expect(verifyLiveChain(stored).ok).toBe(true);
        b = stored;
      }
    });

    it('drops a step queued while offline if someone else got there first', async () => {
      const b = await book();
      const offline = device(`offline-${room}`);
      await until(offline, (s) => s.bookings.length === 1);
      const db = getDatabase(getApps().find((a) => a.name === `offline-${room}`)!);
      goOffline(db);
      const queued = offline.advance(room, b, advance(b, { type: 'accept', collector: 'Late' }), key);
      await step(b, { type: 'accept', collector: 'Tariq' });
      goOnline(db);
      expect(await queued).toBe('stale');
      expect(await read(`/bookings/${b.id}/collector`)).toBe('Tariq');
    });

    it('treats a step on a cleared room as stale instead of bringing the booking back', async () => {
      const b = await book();
      await stage.reset(room, key);
      expect(await phoneA.advance(room, b, advance(b, STEPS[0]), key)).toBe('stale');
      expect(await read('/bookings')).toBeNull();
    });
  });

  describe('someone with only the room code', () => {
    let b: LiveBooking;
    beforeEach(async () => {
      b = await book();
      b = await step(b, STEPS[0]);
      b = await step(b, STEPS[1]);
    });
    const at = (path: string) => ref(attacker, `rooms/${room}/bookings/${b.id}${path}`);

    it('cannot rewrite, extend or delete a sealed record', async () => {
      const before = await read();
      const forged = toWire(b);
      forged.chain[2].kg = 70;
      const next = toWire(advance(b, { type: 'verify' }));
      await expect(set(at(''), forged)).rejects.toThrow(DENIED);
      await expect(set(at('/weightKg'), 70)).rejects.toThrow(DENIED);
      await expect(set(at('/chain/2/kg'), 70)).rejects.toThrow(DENIED);
      await expect(set(at('/name'), 'Rude')).rejects.toThrow(DENIED);
      await expect(set(at(''), next)).rejects.toThrow(DENIED);
      await expect(set(at(''), null)).rejects.toThrow(DENIED);
      await expect(set(at('/chain'), null)).rejects.toThrow(DENIED);
      await expect(set(ref(attacker, `rooms/${room}/bookings`), null)).rejects.toThrow(DENIED);
      await expect(set(ref(attacker, `rooms/${room}`), null)).rejects.toThrow(DENIED);
      await expect(set(ref(attacker, `rooms/${room}/hidden/${b.id}`), true)).rejects.toThrow(DENIED);
      expect(await read()).toEqual(before);
    });

    it('cannot learn, guess or replace the presenter key', async () => {
      await expect(get(ref(attacker, `hosts/${room}`))).rejects.toThrow(DENIED);
      await expect(get(ref(attacker, `hosts/${room}/key`))).rejects.toThrow(DENIED);
      await expect(get(ref(attacker, `hosts/${room}/proof`))).rejects.toThrow(DENIED);
      await expect(get(ref(attacker, 'rooms'))).rejects.toThrow(DENIED);
      await expect(set(ref(attacker, `hosts/${room}/key`), randomToken())).rejects.toThrow(DENIED);
      await expect(set(ref(attacker, `hosts/${room}`), null)).rejects.toThrow(DENIED);
      // Riding on the key left behind by the presenter's last write, in every shape.
      const v = toWire(advance(b, { type: 'verify' }));
      const ride = (proof: Record<string, unknown>) =>
        update(ref(attacker), { [`rooms/${room}/bookings/${b.id}/stage`]: v.stage, [`rooms/${room}/bookings/${b.id}/chain/3`]: v.chain[3], ...proof });
      const proofPath = `hosts/${room}/proof`;
      await expect(ride({})).rejects.toThrow(DENIED);
      await expect(ride({ [proofPath]: null })).rejects.toThrow(DENIED);
      await expect(ride({ [proofPath]: randomToken() })).rejects.toThrow(DENIED);
      await expect(ride({ [`${proofPath}/nonce`]: randomToken() })).rejects.toThrow(DENIED);
      await expect(ride({ [proofPath]: `:${randomToken()}` })).rejects.toThrow(DENIED);
      await expect(ride({ [`hosts/${room}/key`]: 'k'.repeat(32), [proofPath]: `${'k'.repeat(32)}:x` })).rejects.toThrow(DENIED);
      await expect(set(ref(attacker, proofPath), null)).rejects.toThrow(DENIED);
      await expect(set(ref(attacker, `${proofPath}/nonce`), randomToken())).rejects.toThrow(DENIED);
      const next = advance(b, { type: 'verify' });
      await expect(phoneB.advance(room, b, next, randomToken())).rejects.toThrow(DENIED);
      await expect(phoneB.advance(room, b, next, null)).rejects.toThrow(DENIED);
      await expect(phoneB.reset(room, null)).rejects.toThrow(DENIED);
      await expect(phoneB.setHidden(room, b.id, true, null)).rejects.toThrow(DENIED);
    });

    it('can only create a fresh, unweighed booking that is not marked simulated', async () => {
      const mk = () => toWire(createLiveBooking({ name: 'Rafi', area: 'banani', materials: ['PET_BOTTLES'] }));
      const put = (x: object, id = (x as LiveBooking).id, r = room) => set(ref(attacker, `rooms/${r}/bookings/${id}`), x);
      const good = mk();
      await expect(put({ ...good, simulated: true })).rejects.toThrow(DENIED);
      await expect(put({ ...good, weightKg: 200 })).rejects.toThrow(DENIED);
      await expect(put({ ...good, points: 9000 })).rejects.toThrow(DENIED);
      await expect(put(toWire(advance(good, STEPS[0])))).rejects.toThrow(DENIED);
      await expect(put({ ...good, stage: 'recycled' })).rejects.toThrow(DENIED);
      await expect(put({ ...good, name: 'x'.repeat(200) })).rejects.toThrow(DENIED);
      await expect(put({ ...good, area: 'atlantis' })).rejects.toThrow(DENIED);
      await expect(put({ ...good, isAdmin: true })).rejects.toThrow(DENIED);
      await expect(put({ ...good, id: 'LV-NOPE!!' })).rejects.toThrow(DENIED);
      await expect(put(good, good.id, 'lowercase')).rejects.toThrow(DENIED);
      await expect(put(good, good.id, newRoomCode())).rejects.toThrow(DENIED); // nobody has opened that room
      await expect(set(ref(attacker, 'secrets/x'), 1)).rejects.toThrow(DENIED);
      await expect(put(good)).resolves.toBeUndefined();
    });
  });

  it('even the presenter key cannot rewrite a sealed record or skip a step', async () => {
    let b = await book();
    await book('Second'); // deleting a room's only booking would count as a reset
    b = await step(b, STEPS[0]);
    b = await step(b, STEPS[1]);
    const withKey = (paths: Record<string, unknown>) =>
      update(ref(attacker), {
        ...Object.fromEntries(Object.entries(paths).map(([p, v]) => [`rooms/${room}/bookings/${b.id}${p}`, v])),
        [`hosts/${room}/proof`]: `${key}:${randomToken(8)}`
      });
    const v = toWire(advance(b, { type: 'verify' }));
    await expect(withKey({ '/chain/2/kg': 70 })).rejects.toThrow(DENIED);
    await expect(withKey({ '/stage': v.stage, '/chain/3': v.chain[3], '/weightKg': 70 })).rejects.toThrow(DENIED);
    await expect(withKey({ '/stage': v.stage, '/chain/3': v.chain[3], '/chain/2/kg': 70 })).rejects.toThrow(DENIED);
    await expect(withKey({ '/stage': v.stage, '/chain/3': v.chain[3], '/chain/1': null })).rejects.toThrow(DENIED);
    await expect(withKey({ '/stage': v.stage, '/chain/3': { ...v.chain[3], prevHash: 'a'.repeat(64) } })).rejects.toThrow(DENIED);
    await expect(withKey({ '/stage': 'recycled', '/chain/3': v.chain[3] })).rejects.toThrow(DENIED);
    await expect(withKey({ '': null })).rejects.toThrow(DENIED);
    await expect(withKey({ '/stage': v.stage, '/chain/3': v.chain[3], '/hubWeightKg': v.hubWeightKg, '/points': v.points })).resolves.toBeUndefined();
  });

  it('hides and shows a name, and clears everything on reset', async () => {
    const b = await book();
    await stage.create(room, createLiveBooking({ name: 'Sim', area: 'uttara', materials: ['PET_BOTTLES'], simulated: true }), key);
    await phoneA.setHidden(room, b.id, true, key);
    expect((await until(stage, (s) => !!s.hidden[b.id])).bookings).toHaveLength(2);
    await phoneA.setHidden(room, b.id, false, key);
    expect((await until(stage, (s) => !s.hidden[b.id])).hidden).toEqual({});
    await phoneA.setHidden(room, b.id, true, key);
    await stage.reset(room, key);
    expect(await read()).toBeNull();
  });

  it('lets the stage claim its room again after a reload, but nobody else', async () => {
    await expect(stage.claim(room, key)).resolves.toBeUndefined();
    await expect(phoneB.claim(room, randomToken())).rejects.toThrow(DENIED);
  });
});
