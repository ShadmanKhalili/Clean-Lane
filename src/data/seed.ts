import { sealAll } from '../domain/custodyChain';
import type { LaneState } from '../domain/lifecycle';
import { rebaseSeed, seedDayOffset } from '../utils/seedTime';
import {
  INITIAL_AUDIT_LOGS,
  INITIAL_BOOKINGS,
  INITIAL_BRAND_CAMPAIGNS,
  INITIAL_COMPLAINTS,
  INITIAL_CUSTODY_EVENTS,
  INITIAL_DROP_OFF_POINTS,
  INITIAL_EVIDENCE_PACKAGES,
  INITIAL_JOBS,
  INITIAL_MATERIAL_LOTS,
  INITIAL_ORG_MEMBERS,
  INITIAL_POINTS_LEDGER,
  INITIAL_PROCESSING_DISPOSITIONS,
  INITIAL_REDEMPTIONS,
  INITIAL_REWARDS,
  INITIAL_SAVED_LOCATIONS,
  INITIAL_SERVICE_ZONES,
  INITIAL_SORTING_TRANSFORMATIONS
} from './mockData';

/** Re-seals every custody record; needed whenever dates move, because the seal covers them. */
export const resealLane = (lane: LaneState): LaneState => ({ ...lane, custodyEvents: sealAll(lane.custodyEvents, lane.lots) });

/** The demo's starting data, moved so that its "today" is the real today. */
export const buildSeed = (offsetDays: number = seedDayOffset()) => {
  const { lane, ...rest } = rebaseSeed(
    {
      lane: {
        bookings: INITIAL_BOOKINGS,
        jobs: INITIAL_JOBS,
        lots: INITIAL_MATERIAL_LOTS,
        custodyEvents: INITIAL_CUSTODY_EVENTS,
        sortingTransformations: INITIAL_SORTING_TRANSFORMATIONS,
        processingDispositions: INITIAL_PROCESSING_DISPOSITIONS,
        pointsLedger: INITIAL_POINTS_LEDGER,
        evidencePackages: INITIAL_EVIDENCE_PACKAGES
      } satisfies LaneState as LaneState,
      rewards: INITIAL_REWARDS,
      redemptions: INITIAL_REDEMPTIONS,
      complaints: INITIAL_COMPLAINTS,
      campaigns: INITIAL_BRAND_CAMPAIGNS,
      serviceZones: INITIAL_SERVICE_ZONES,
      auditLogs: INITIAL_AUDIT_LOGS,
      dropOffPoints: INITIAL_DROP_OFF_POINTS,
      savedLocations: INITIAL_SAVED_LOCATIONS,
      orgMembers: INITIAL_ORG_MEMBERS
    },
    offsetDays
  );
  return { lane: resealLane(lane), ...rest };
};
