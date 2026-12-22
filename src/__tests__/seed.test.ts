import { describe, expect, it } from 'vitest';
import { buildSeed, resealLane } from '../data/seed';
import { freeKg } from '../domain/claims';
import { COLLECTORS } from '../domain/collectors';
import { verifyLot } from '../domain/custodyChain';
import { bookingProgress } from '../domain/lifecycle';
import { assessScaleReading, estimateHeldPoints, payoutForWeight, pointsForWeight } from '../domain/rules';
import { pack, unpack } from '../hooks/usePersistentState';
import { evaluateAutomatedReminders } from '../services/notificationService';
import { SEED_ANCHOR_DATE, daysBetween } from '../utils/seedTime';

const seedOn = (day: string) => buildSeed(daysBetween(SEED_ANCHOR_DATE, day));
const { lane } = seedOn('2026-12-22');

describe('the demo data follows its own rules', () => {
  it('has the status, weight, payout and points its lots and rates give', () => {
    for (const b of lane.bookings) {
      if (b.confirmedWeightKg === undefined) {
        expect(b.earnedPoints, b.id).toBe(estimateHeldPoints(b.materials));
        continue;
      }
      const expected = bookingProgress(b, lane.lots);
      expect(expected, b.id).not.toBeNull();
      expect({ status: b.status, level: b.evidenceLevel, kg: b.confirmedWeightKg }, b.id).toEqual({
        status: expected!.status,
        level: expected!.evidenceLevel,
        kg: expected!.confirmedWeightKg
      });
      expect(b.materialPayoutBdt, b.id).toBe(payoutForWeight(b.confirmedWeightKg));
      expect(b.earnedPoints, b.id).toBe(pointsForWeight(b.confirmedWeightKg));
    }
  });

  it('pays each settled booking its points, at most once', () => {
    for (const b of lane.bookings) {
      const credits = lane.pointsLedger.filter((e) => e.linkedBookingId === b.id && e.type === 'CREDIT');
      expect(credits.length, b.id).toBeLessThanOrEqual(1);
      if (credits[0]) expect(credits[0].amount, b.id).toBe(b.earnedPoints);
    }
  });

  it('records the scale difference correctly on every lot', () => {
    for (const l of lane.lots) {
      if (l.discrepancyPercentage === undefined || l.verifiedHubWeightKg === undefined) continue;
      expect(l.discrepancyPercentage, l.id).toBeCloseTo(assessScaleReading(l.initialFieldWeightKg, l.verifiedHubWeightKg).deltaPercent, 1);
    }
  });

  it('backs every claim with recycled lots of the same material', () => {
    for (const p of lane.evidencePackages) {
      expect(p.allocations.reduce((a, x) => a + x.kg, 0)).toBe(p.evidencedWeightKg);
      for (const a of p.allocations) {
        expect(lane.processingDispositions.find((d) => d.id === a.dispositionId)).toMatchObject({ material: p.material, lotId: a.lotId });
      }
    }
    expect(freeKg('PET_BOTTLES', lane.processingDispositions, lane.evidencePackages)).toBe(38.4);
    expect(freeKg('CARDBOARD_OCC', lane.processingDispositions, lane.evidencePackages)).toBe(43.1);
  });

  it('gives every processed lot a real record, and jobs a collector on the roster', () => {
    for (const d of lane.processingDispositions) expect(lane.lots.some((l) => l.id === d.lotId), d.id).toBe(true);
    for (const j of lane.jobs) expect(COLLECTORS.find((c) => c.id === j.collectorId)?.name, j.id).toBe(j.collectorName);
  });
});

describe('opening saved data on a later day', () => {
  const saved = pack(lane, '2026-12-22');

  it('still shows the pickup as today, with every seal valid', () => {
    const next = unpack(saved, '2026-12-23', resealLane);
    const before = lane.bookings.find((b) => b.id === 'CL-BK-2026-101')!;
    const after = next.bookings.find((b) => b.id === 'CL-BK-2026-101')!;
    expect([before.scheduledDate, after.scheduledDate]).toEqual(['2026-12-22', '2026-12-23']);
    expect(next.jobs.find((j) => j.bookingId === after.id)!.scheduledDate).toBe('2026-12-23');
    expect(next.custodyEvents.length).toBeGreaterThan(0);
    for (const l of next.lots) expect(verifyLot(l.id, next.custodyEvents, next.lots).ok, l.id).toBe(verifyLot(l.id, lane.custodyEvents, lane.lots).ok);
  });

  it('changes nothing on the same day', () => {
    expect(unpack(saved, '2026-12-22', resealLane)).toEqual(lane);
  });
});

describe('reminders', () => {
  it('say "today" for a pickup today and match the booking', () => {
    const { newReminders } = evaluateAutomatedReminders(lane.bookings, [], new Date(2026, 11, 22, 8));
    const mine = newReminders.find((n) => n.bookingId === 'CL-BK-2026-101')!;
    expect(mine.title).toMatch(/today/);
    expect(mine.address).toBe(lane.bookings.find((b) => b.id === 'CL-BK-2026-101')!.address);
  });
});
