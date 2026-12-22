import { describe, expect, it } from 'vitest';
import { customerJourney } from '../design/journey';
import { freeKg } from '../domain/claims';
import { COLLECTORS } from '../domain/collectors';
import { verifyLot } from '../domain/custodyChain';
import * as lane from '../domain/lifecycle';
import type { LaneState, Outcome } from '../domain/lifecycle';
import { computePointBalances } from '../domain/rules';

const EMPTY: LaneState = {
  bookings: [],
  jobs: [],
  lots: [],
  custodyEvents: [],
  sortingTransformations: [],
  processingDispositions: [],
  pointsLedger: [],
  evidencePackages: []
};
let tick = 0;
const env = (): lane.Env => {
  tick += 1;
  return { now: new Date(Date.UTC(2026, 11, 22, 3, 0, tick)).toISOString(), today: '2026-12-22', id: () => `T${++tick}` };
};
/** Unwraps a step that must succeed. */
const ok = <T extends object>(r: Outcome<T>) => {
  if (!r.ok) throw new Error(r.error.en);
  return r;
};
const no = <T extends object>(r: Outcome<T>) => {
  if (r.ok) throw new Error('expected a refusal');
  return r.error.en;
};
const [TARIQ, KAMRUL] = COLLECTORS;

const newBooking: lane.NewBooking = {
  customerId: 'C1',
  customerName: 'Test Customer',
  customerType: 'household',
  phone: '+880 1000 000000',
  address: 'House 1, Road 1, Gulshan-2, Dhaka',
  zoneId: 'ZONE-GUL-02',
  scheduledDate: '2026-12-22',
  scheduledTimeWindow: '09:00 AM - 11:30 AM',
  isRecurring: false,
  serviceType: 'DOORSTEP_RECOVERY',
  materials: [
    { category: 'PET_BOTTLES', approximateBandKg: '3-8 kg' },
    { category: 'CARDBOARD_OCC', approximateBandKg: '3-8 kg' }
  ],
  serviceFeeBdt: 0
};
const report = (over: Partial<lane.PickupReport> = {}): lane.PickupReport => ({
  outcome: 'COLLECTED',
  materialWeights: [
    { category: 'PET_BOTTLES', weightKg: 6, bagCount: 1 },
    { category: 'CARDBOARD_OCC', weightKg: 4, bagCount: 1 }
  ],
  weightMethod: 'field_scale',
  photoEvidenceRecorded: false,
  ...over
});
const booked = (state = EMPTY) => {
  const r = ok(lane.book(state, env(), newBooking, TARIQ));
  return { s: r.state, id: r.booking.id, jobId: r.state.jobs[0].id };
};
const collected = () => {
  const b = booked();
  const s = ok(lane.accept(b.s, env(), b.jobId)).state;
  const r = ok(lane.collect(s, env(), b.jobId, report()));
  return { ...b, s: r.state, pet: r.lotIds[0], occ: r.lotIds[1] };
};
const weigh = (s: LaneState, lotId: string, kg: number) => ok(lane.weighAtHub(ok(lane.handOver(s, env(), lotId)).state, env(), lotId, kg)).state;
const recycle = (s: LaneState, lotId: string, out: number, loss: number) =>
  ok(
    lane.process(s, env(), lotId, {
      processorName: 'Mill',
      facilityLocation: 'Savar',
      processType: 'MECHANICAL_PET_FLAKING',
      outputYieldKg: out,
      processLossKg: loss,
      certificateId: `CERT-${lotId}`
    })
  ).state;
const claimInput = (material: 'PET_BOTTLES' | 'CARDBOARD_OCC', kg: number): lane.ClaimInput => ({
  campaignId: 'CAMP',
  sponsorName: 'Sponsor',
  title: 'Package',
  material,
  period: 'December 2026',
  evidencedWeightKg: kg,
  exclusionsDisclosed: 'None',
  reviewerName: 'Auditor',
  regulatoryCitation: 'Rule'
});
const status = (s: LaneState, id: string) => s.bookings.find((b) => b.id === id)!.status;

describe('a mixed pickup, from booking to brand claim', () => {
  it('follows the customer all the way to Recycled, with every seal valid', () => {
    const b = collected();
    let s = b.s;
    expect(s.lots.map((l) => [l.material, l.initialFieldWeightKg])).toEqual([
      ['PET_BOTTLES', 6],
      ['CARDBOARD_OCC', 4]
    ]);
    expect(status(s, b.id)).toBe('COLLECTED');

    // One of two lots weighed: not confirmed, not paid.
    s = weigh(s, b.pet, 5.9);
    expect(status(s, b.id)).toBe('COLLECTED');
    expect(computePointBalances(s.pointsLedger, 'C1').available).toBe(0);

    s = weigh(s, b.occ, 4);
    expect(status(s, b.id)).toBe('QUANTITY_CONFIRMED');
    expect(s.bookings[0].confirmedWeightKg).toBe(9.9);
    expect(computePointBalances(s.pointsLedger, 'C1')).toEqual({ available: 446, pending: 0 });

    s = ok(
      lane.sort(
        s,
        env(),
        b.pet,
        [
          { materialGrade: 'A', outputWeightKg: 5, childLotId: 'PET-A', destinationProcessor: 'Mill' },
          { materialGrade: 'B', outputWeightKg: 0.6, childLotId: 'PET-B', destinationProcessor: 'Mill' }
        ],
        0.3,
        'RDF'
      )
    ).state;
    s = ok(lane.dispatch(s, env(), 'PET-A', 'Mill')).state;
    s = ok(lane.dispatch(s, env(), 'PET-B', 'Mill')).state;
    expect(status(s, b.id)).toBe('QUANTITY_CONFIRMED'); // the cardboard is still at the hub
    s = ok(lane.dispatch(s, env(), b.occ, 'Mill')).state;
    expect(status(s, b.id)).toBe('ENTERED_RECOVERY_CHAIN');

    s = recycle(s, 'PET-A', 4.6, 0.4);
    s = recycle(s, 'PET-B', 0.5, 0.1);
    expect(status(s, b.id)).toBe('ENTERED_RECOVERY_CHAIN');
    s = recycle(s, b.occ, 3.7, 0.3);
    expect(status(s, b.id)).toBe('PROCESSED');

    const journey = customerJourney(s.bookings[0], s.lots, s.custodyEvents);
    expect(journey.outcome).toBe('complete');
    expect(journey.stops.filter((x) => x.id !== 'made_new').every((x) => x.state === 'done' && x.at)).toBe(true);

    for (const lot of s.lots) {
      const v = verifyLot(lot.id, s.custodyEvents, s.lots);
      expect(v.ok, lot.id).toBe(true);
      if (!lot.childLotIds) expect(v.events[v.events.length - 1].evidenceLevelResult).toBe('E4');
    }
    // Paid once, however many later steps touched the booking.
    expect(s.pointsLedger.filter((e) => e.type === 'CREDIT')).toHaveLength(1);

    // Claims come out of the right material, and only once.
    expect(freeKg('PET_BOTTLES', s.processingDispositions, s.evidencePackages)).toBe(5.1);
    expect(freeKg('CARDBOARD_OCC', s.processingDispositions, s.evidencePackages)).toBe(3.7);
    expect(no(lane.claim(s, env(), claimInput('PET_BOTTLES', 8.8)))).toMatch(/Only 5.1 kg/);
    const c = ok(lane.claim(s, env(), claimInput('PET_BOTTLES', 5)));
    expect(c.package.allocations).toEqual([
      { dispositionId: expect.any(String), lotId: 'PET-A', kg: 4.6 },
      { dispositionId: expect.any(String), lotId: 'PET-B', kg: 0.4 }
    ]);
    expect(c.package).toMatchObject({ includedLotCount: 2, includedTransactionCount: 1, claimType: 'RECOVERED_POST_CONSUMER_PET' });
    expect(no(lane.claim(c.state, env(), claimInput('PET_BOTTLES', 0.2)))).toMatch(/Only 0.1 kg/);
    expect(freeKg('CARDBOARD_OCC', c.state.processingDispositions, c.state.evidencePackages)).toBe(3.7);
  });
});

describe('visits that fail', () => {
  it('releases held points when a pickup is missed, and holds them again on a retry', () => {
    const b = booked();
    expect(computePointBalances(b.s.pointsLedger, 'C1').pending).toBeGreaterThan(0);
    let s = ok(lane.fail(b.s, env(), b.jobId, 'customer_unavailable')).state;
    expect(status(s, b.id)).toBe('MISSED');
    expect(computePointBalances(s.pointsLedger, 'C1').pending).toBe(0);

    s = ok(lane.retry(s, env(), b.jobId, KAMRUL)).state;
    expect(s.jobs[0]).toMatchObject({ status: 'PENDING', collectorId: KAMRUL.id, retries: 1 });
    expect(s.jobs[0].exceptionReason).toBeUndefined();
    expect(status(s, b.id)).toBe('CONFIRMED');
    expect(lane.needsCollector(s.jobs[0])).toBe(false);
    expect(computePointBalances(s.pointsLedger, 'C1').pending).toBeGreaterThan(0);
    // and the second visit can be completed
    ok(lane.collect(ok(lane.accept(s, env(), b.jobId)).state, env(), b.jobId, report()));
  });

  it('moves a past pickup to today when it is retried', () => {
    const b = booked();
    const missed = ok(lane.fail(b.s, env(), b.jobId, 'inaccessible')).state;
    const s = ok(lane.retry(missed, { ...env(), today: '2026-12-25' }, b.jobId, TARIQ)).state;
    expect([s.jobs[0].scheduledDate, s.bookings[0].scheduledDate]).toEqual(['2026-12-25', '2026-12-25']);
  });

  it('does not offer a retry for a cancelled pickup', () => {
    const b = booked();
    const s = ok(lane.cancel(b.s, env(), b.id, 'Changed my mind')).state;
    expect(lane.canRetry(s.jobs[0])).toBe(false);
    no(lane.retry(s, env(), b.jobId, TARIQ));
    no(lane.collect(s, env(), b.jobId, report()));
  });

  it('treats a failed outcome in a pickup report the same way', () => {
    const b = booked();
    const s = ok(lane.collect(b.s, env(), b.jobId, report({ outcome: 'CANNOT_ACCESS' }))).state;
    expect(s.jobs[0]).toMatchObject({ status: 'EXCEPTION', exceptionReason: 'inaccessible' });
    expect(s.lots).toHaveLength(0);
  });
});

describe('steps cannot be repeated or skipped', () => {
  it('refuses a second collection, a late cancel and an empty weight', () => {
    const b = collected();
    no(lane.collect(b.s, env(), b.jobId, report()));
    no(lane.cancel(b.s, env(), b.id, 'late'));
    const fresh = booked();
    no(lane.collect(fresh.s, env(), fresh.jobId, report({ materialWeights: [] })));
  });

  it('needs the collector to hand over before the hub weighs, and weighs once', () => {
    const b = collected();
    no(lane.weighAtHub(b.s, env(), b.pet, 6));
    const s = weigh(b.s, b.pet, 6);
    no(lane.weighAtHub(s, env(), b.pet, 7));
    no(lane.handOver(s, env(), b.pet));
  });

  it('will not process a lot that never left the hub', () => {
    const b = collected();
    const s = weigh(b.s, b.pet, 6);
    expect(() => recycle(s, b.pet, 5, 1)).toThrow(/sent on/);
  });

  it('will not lose kilograms in sorting or processing', () => {
    const b = collected();
    const s = weigh(b.s, b.pet, 6);
    const out = (kg: number) => [{ materialGrade: 'A', outputWeightKg: kg, childLotId: 'X', destinationProcessor: 'Mill' }];
    expect(no(lane.sort(s, env(), b.pet, out(5), 0.5, ''))).toMatch(/0.5 kg is missing/);
    expect(no(lane.sort(s, env(), b.pet, out(6), 0.5, ''))).toMatch(/more than/);
    const sent = ok(lane.dispatch(s, env(), b.pet, 'Mill')).state;
    expect(() => recycle(sent, b.pet, 4, 1)).toThrow(/1.0 kg is missing/);
    expect(() => recycle(sent, b.pet, 0, 6)).toThrow(/usable/);
  });
});

describe('weights that disagree', () => {
  it('holds points, sorting and dispatch until someone signs it off, then pays once', () => {
    const b = collected();
    let s = weigh(weigh(b.s, b.occ, 4), b.pet, 5);
    expect(status(s, b.id)).toBe('QUANTITY_UNDER_REVIEW');
    expect(computePointBalances(s.pointsLedger, 'C1').available).toBe(0);
    no(lane.dispatch(s, env(), b.pet, 'Mill'));
    s = ok(lane.resolveWeight(s, env(), b.pet)).state;
    expect(status(s, b.id)).toBe('QUANTITY_CONFIRMED');
    expect(computePointBalances(s.pointsLedger, 'C1')).toEqual({ available: 405, pending: 0 });
    no(lane.resolveWeight(s, env(), b.pet));
  });
});

describe('who owns a job', () => {
  it('needs the new collector to accept after a reassignment', () => {
    const b = booked();
    expect(lane.needsCollector(b.s.jobs[0])).toBe(true);
    let s = ok(lane.accept(b.s, env(), b.jobId)).state;
    expect(status(s, b.id)).toBe('COLLECTOR_ASSIGNED');
    s = ok(lane.assign(s, env(), b.jobId, KAMRUL)).state;
    expect(s.jobs[0]).toMatchObject({ status: 'PENDING', collectorId: KAMRUL.id });
    expect(lane.needsCollector(s.jobs[0])).toBe(false);
    expect(s.bookings[0].collectorName).toBeUndefined();
  });
});

describe('walk-in drop-off', () => {
  it('is sealed and paid at the drop-off rate', () => {
    const r = ok(
      lane.dropOff(EMPTY, env(), {
        customer: { customerId: 'C1', customerName: 'Test', customerType: 'household', phone: '' },
        point: { name: 'Hub', address: 'Hub', zoneId: 'ZONE-GUL-02', operatorName: 'Op' },
        material: 'PET_BOTTLES',
        kg: 4
      })
    );
    expect(verifyLot(r.lotId, r.state.custodyEvents, r.state.lots)).toMatchObject({ ok: true });
    expect(r.state.custodyEvents).toHaveLength(1);
    expect(computePointBalances(r.state.pointsLedger, 'C1').available).toBe(200);
    // Moving it on later must not pay the doorstep rate on top.
    const s = ok(lane.dispatch(r.state, env(), r.lotId, 'Mill')).state;
    expect(computePointBalances(s.pointsLedger, 'C1').available).toBe(200);
    expect(s.bookings[0].status).toBe('ENTERED_RECOVERY_CHAIN');
  });
});
