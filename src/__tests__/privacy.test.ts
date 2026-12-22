import { describe, expect, it } from 'vitest';
import { publicCustodyView, publicPlace } from '../domain/privacy';
import { buildSeed } from '../data/seed';
import { buildLotJourney } from '../verify/journey';

describe('what outsiders see of a custody record', () => {
  it('keeps the neighbourhood and drops the street', () => {
    expect(publicPlace('House 14, Road 52, Gulshan-2, Dhaka', 'E1')).toBe('Gulshan-2');
    expect(publicPlace('Green View Heights, Road 11, Banani', 'E1')).toBe('Banani');
    expect(publicPlace('Flat 3B, 9 Lake View', 'E1')).toBe('Dhaka');
    expect(publicPlace('Gulshan Aggregation Hub #3 (Scale #GW-01)', 'E2')).toBe('Gulshan Aggregation Hub #3 (Scale #GW-01)');
  });
  it('never names a customer, even when the sender is an address or a walk-in', () => {
    expect(publicCustodyView({ sender: 'House 14, Road 52, Gulshan-2', receiver: 'Tariq Hossain', location: 'House 14', evidenceLevelResult: 'E1' }).sender).toBe('Customer');
    expect(publicCustodyView({ sender: 'Nasreen Akhter (walk-in)', receiver: 'Kiosk', location: 'Kiosk', evidenceLevelResult: 'E2' }).sender).toBe('Customer');
  });
  it('holds for every lot on the public page', () => {
    const { lane } = buildSeed();
    const people = lane.bookings.flatMap((b) => [b.customerName, b.address]);
    for (const l of lane.lots) {
      const j = buildLotJourney({ lotId: l.id, lots: lane.lots, events: lane.custodyEvents, sortings: lane.sortingTransformations, dispositions: lane.processingDispositions })!;
      const text = JSON.stringify(j.stops);
      for (const p of people) expect(text, l.id).not.toContain(p);
      expect(text).not.toMatch(/House \d+/);
    }
  });
});
