import type {
  Booking,
  BookingStatus,
  Bilingual,
  CustodyEvent,
  EvidenceLevel,
  EvidencePackage,
  MaterialCategory,
  MaterialLot,
  PickupFailure,
  PickupJob,
  PointsLedgerEntry,
  ProcessingDisposition,
  SortingTransformation
} from '../types';
import { CLAIM_FOR_MATERIAL, allocate, freeKg, freeToClaim } from './claims';
import type { Collector } from './collectors';
import { sealCustodyEvent } from './custodyChain';
import {
  MASS_TOLERANCE_KG,
  canHandOverToHub,
  isAwaitingHubScale,
  isReadyForProcessing,
  isReadyToDispatch,
  isReadyToSort,
  isSplit,
  isUnderReview,
  lotKg,
  round1
} from './lots';
import { assessScaleReading, estimateHeldPoints, payoutForWeight, pointsForWeight, releasePendingHolds } from './rules';

/**
 * Everything that can happen to a bag, from booking to brand claim.
 *
 * Each step is a pure function: it takes the whole state and returns either the
 * next state or a reason it refused. There is no React, storage or clock in
 * here (time and ids are passed in), so the same rules can run on a server.
 */

export interface LaneState {
  bookings: Booking[];
  jobs: PickupJob[];
  lots: MaterialLot[];
  custodyEvents: CustodyEvent[];
  sortingTransformations: SortingTransformation[];
  processingDispositions: ProcessingDisposition[];
  pointsLedger: PointsLedgerEntry[];
  evidencePackages: EvidencePackage[];
}

export interface Env {
  /** ISO timestamp of this action. */
  now: string;
  /** Local calendar day, YYYY-MM-DD. */
  today: string;
  /** Unique id suffix. */
  id: () => string;
}

export type Outcome<T = object> = ({ ok: true; state: LaneState } & T) | { ok: false; error: Bilingual };

const refuse = (en: string, bn: string): { ok: false; error: Bilingual } => ({ ok: false, error: { en, bn } });

export const RULE_VERSION = 'RULES_V1.2_GULSHAN_CLEANLANE';
export const HUB = {
  name: 'Gulshan Aggregation Hub #3',
  scale: 'Gulshan Aggregation Hub #3 (Scale #GW-01)',
  weighmaster: 'Rahmat Ali (Gulshan Hub #3 Weighmaster)',
  scaleMethod: 'Certified Platform Floor Scale (OIML R76 Class III)'
} as const;

/* ---------- small helpers ---------- */

const patch = <T extends { id: string }>(list: T[], id: string, change: Partial<T>): T[] =>
  list.map((x) => (x.id === id ? { ...x, ...change } : x));

/** Seals a record onto its lot's chain. Child lots must already be in `state.lots`. */
const withCustody = (state: LaneState, env: Env, ev: Omit<CustodyEvent, 'id' | 'timestamp' | 'signatureOrHash' | 'prevHash'>): LaneState => ({
  ...state,
  custodyEvents: [
    sealCustodyEvent({ ...ev, id: `CUST-EV-${env.id()}`, timestamp: env.now, signatureOrHash: '' }, state.custodyEvents, state.lots),
    ...state.custodyEvents
  ]
});

export const OPEN_BOOKING: BookingStatus[] = ['REQUESTED', 'CONFIRMED', 'COLLECTOR_ASSIGNED', 'EN_ROUTE'];
export const OPEN_JOB: PickupJob['status'][] = ['PENDING', 'ACCEPTED', 'EN_ROUTE'];

export const isOpenJob = (j: PickupJob) => OPEN_JOB.includes(j.status);

/** A failed visit worth another try (a cancelled pickup is not). */
export const canRetry = (j: PickupJob) =>
  j.status === 'EXCEPTION' && j.exceptionReason !== 'cancelled_at_door' && j.exceptionReason !== 'cancelled_by_customer';

/** Nobody owns this job yet: it is open and the operator has not handed it out. */
export const needsCollector = (j: PickupJob) => j.status === 'PENDING' && !j.dispatchedAt;

/* ---------- booking status follows its lots ---------- */

const RANK: Record<EvidenceLevel, number> = { E0: 0, E1: 1, E2: 2, E3: 3, E4: 4, E5: 5 };

/**
 * Where a collected booking has got to, worked out from its lots. It moves on
 * only when every lot has, so "Recycled" means all of it was.
 */
export const bookingProgress = (booking: Booking, lots: MaterialLot[]): Partial<Booking> | null => {
  const mine = lots.filter((l) => l.sourceBookingId === booking.id);
  const intake = mine.filter((l) => !l.parentLotId);
  if (intake.length === 0) return null;

  const weighed = intake.every((l) => l.verifiedHubWeightKg !== undefined);
  if (!weighed) return { status: 'COLLECTED', evidenceLevel: 'E1', pointsStatus: 'pending' };

  const kg = round1(intake.reduce((a, l) => a + (l.verifiedHubWeightKg ?? 0), 0));
  const weights: Partial<Booking> = { confirmedWeightKg: kg, materialPayoutBdt: payoutForWeight(kg) };
  if (intake.some(isUnderReview)) {
    return { ...weights, status: 'QUANTITY_UNDER_REVIEW', evidenceLevel: 'E2', discrepancyFlag: true, pointsStatus: 'pending' };
  }
  const lowest = Math.min(...mine.filter((l) => !isSplit(l)).map((l) => RANK[l.evidenceLevel]));
  const at: Pick<Booking, 'status' | 'evidenceLevel'> =
    lowest >= RANK.E4
      ? { status: 'PROCESSED', evidenceLevel: 'E4' }
      : lowest >= RANK.E3
      ? { status: 'ENTERED_RECOVERY_CHAIN', evidenceLevel: 'E3' }
      : { status: 'QUANTITY_CONFIRMED', evidenceLevel: 'E2' };
  return { ...weights, ...at, discrepancyFlag: false, pointsStatus: 'available' };
};

/** Brings a booking in line with its lots, and pays its points once when the weight is settled. */
const syncBooking = (state: LaneState, env: Env, bookingId: string | undefined): LaneState => {
  const booking = state.bookings.find((b) => b.id === bookingId);
  if (!booking || booking.status === 'CANCELLED' || booking.status === 'DISPUTED') return state;
  const change = bookingProgress(booking, state.lots);
  if (!change) return state;

  const settled = change.pointsStatus === 'available';
  const paid = state.pointsLedger.find((e) => e.linkedBookingId === booking.id && e.type === 'CREDIT');
  const next: LaneState = { ...state, bookings: patch(state.bookings, booking.id, { ...change, updatedAt: env.now }) };
  if (!settled || paid) return next;

  const kg = change.confirmedWeightKg ?? 0;
  const points = pointsForWeight(kg);
  return {
    ...next,
    bookings: patch(next.bookings, booking.id, { earnedPoints: points }),
    pointsLedger: [
      {
        id: `PTS-${env.id()}`,
        customerId: booking.customerId,
        timestamp: env.now,
        ruleVersion: RULE_VERSION,
        sourceEvent: 'HUB_SCALE_QUANTITY_CONFIRMED',
        description: `Booking ${booking.id}: ${kg} kg confirmed on the hub scale.`,
        type: 'CREDIT',
        amount: points,
        status: 'AVAILABLE',
        linkedBookingId: booking.id
      },
      ...releasePendingHolds(next.pointsLedger, booking.id)
    ]
  };
};

const pendingHold = (env: Env, booking: Pick<Booking, 'id' | 'customerId' | 'materials'>): PointsLedgerEntry => ({
  id: `PTS-${env.id()}`,
  customerId: booking.customerId,
  timestamp: env.now,
  ruleVersion: RULE_VERSION,
  sourceEvent: 'BOOKING_SCHEDULED_AWAITING_VERIFICATION',
  description: `Booking ${booking.id}: estimated points, held until the hub scale confirms the weight.`,
  type: 'PENDING_HOLD',
  amount: estimateHeldPoints(booking.materials),
  status: 'PENDING',
  linkedBookingId: booking.id
});

/* ---------- 1. booking ---------- */

export type NewBooking = Omit<Booking, 'id' | 'createdAt' | 'updatedAt' | 'evidenceLevel' | 'status' | 'pointsStatus'>;

export const book = (state: LaneState, env: Env, data: NewBooking, collector: Collector): Outcome<{ booking: Booking }> => {
  const suffix = env.id();
  const booking: Booking = {
    ...data,
    id: `CL-BK-${suffix}`,
    status: 'CONFIRMED',
    evidenceLevel: 'E0',
    createdAt: env.now,
    updatedAt: env.now,
    pointsStatus: 'potential',
    earnedPoints: estimateHeldPoints(data.materials)
  };
  const job: PickupJob = {
    id: `JOB-${suffix}`,
    bookingId: booking.id,
    collectorId: collector.id,
    collectorName: collector.name,
    customerAddress: data.address,
    customerPhone: data.phone,
    accessNotes: data.accessInstructions || 'Standard doorstep collection',
    scheduledDate: data.scheduledDate,
    scheduledWindow: data.scheduledTimeWindow,
    expectedMaterials: data.materials.map((m) => m.category),
    status: 'PENDING'
  };
  return {
    ok: true,
    booking,
    state: {
      ...state,
      bookings: [booking, ...state.bookings],
      jobs: [job, ...state.jobs],
      pointsLedger: [pendingHold(env, booking), ...state.pointsLedger]
    }
  };
};

export const cancel = (state: LaneState, env: Env, bookingId: string, reason: string): Outcome => {
  const booking = state.bookings.find((b) => b.id === bookingId);
  if (!booking || !OPEN_BOOKING.includes(booking.status)) {
    return refuse('This pickup can no longer be cancelled.', 'এই পিকআপ আর বাতিল করা যাবে না।');
  }
  return {
    ok: true,
    state: {
      ...state,
      bookings: patch(state.bookings, bookingId, { status: 'CANCELLED', notes: `Cancelled: ${reason}`, updatedAt: env.now }),
      jobs: state.jobs.map((j) =>
        j.bookingId === bookingId && isOpenJob(j) ? { ...j, status: 'EXCEPTION' as const, exceptionReason: 'cancelled_by_customer' as const } : j
      ),
      pointsLedger: releasePendingHolds(state.pointsLedger, bookingId, 'released: booking cancelled')
    }
  };
};

/* ---------- 2. the collector's visit ---------- */

export const accept = (state: LaneState, env: Env, jobId: string): Outcome => {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job || job.status !== 'PENDING') return refuse('This job is no longer waiting to be accepted.', 'এই কাজটি আর গ্রহণের অপেক্ষায় নেই।');
  return {
    ok: true,
    state: {
      ...state,
      jobs: patch(state.jobs, jobId, { status: 'ACCEPTED' }),
      bookings: patch(state.bookings, job.bookingId, {
        status: 'COLLECTOR_ASSIGNED',
        collectorId: job.collectorId,
        collectorName: job.collectorName,
        updatedAt: env.now
      })
    }
  };
};

/** The operator gives a job to a collector. The collector still has to accept it. */
export const assign = (state: LaneState, env: Env, jobId: string, collector: Collector): Outcome => {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job || !isOpenJob(job)) return refuse('Only an open pickup can change collector.', 'শুধু চলমান পিকআপের সংগ্রাহক বদলানো যায়।');
  const sameOwner = job.collectorId === collector.id;
  return {
    ok: true,
    state: {
      ...state,
      jobs: patch(state.jobs, jobId, {
        collectorId: collector.id,
        collectorName: collector.name,
        dispatchedAt: env.now,
        // Someone else's acceptance does not carry over to the new collector.
        status: sameOwner ? job.status : 'PENDING'
      }),
      bookings: sameOwner
        ? state.bookings
        : patch(state.bookings, job.bookingId, { status: 'CONFIRMED', collectorId: undefined, collectorName: undefined, updatedAt: env.now })
    }
  };
};

/** Re-opens a failed pickup for another visit. */
export const retry = (state: LaneState, env: Env, jobId: string, collector: Collector): Outcome => {
  const job = state.jobs.find((j) => j.id === jobId);
  const booking = state.bookings.find((b) => b.id === job?.bookingId);
  if (!job || !booking || !canRetry(job)) return refuse('This pickup cannot be sent again.', 'এই পিকআপ আবার পাঠানো যাবে না।');
  const date = booking.scheduledDate < env.today ? env.today : booking.scheduledDate;
  return {
    ok: true,
    state: {
      ...state,
      jobs: patch(state.jobs, jobId, {
        status: 'PENDING',
        outcome: undefined,
        exceptionReason: undefined,
        fieldReport: undefined,
        collectorId: collector.id,
        collectorName: collector.name,
        scheduledDate: date,
        dispatchedAt: env.now,
        retries: (job.retries ?? 0) + 1
      }),
      bookings: patch(state.bookings, booking.id, {
        status: 'CONFIRMED',
        scheduledDate: date,
        collectorId: undefined,
        collectorName: undefined,
        pointsStatus: 'potential',
        updatedAt: env.now
      }),
      pointsLedger: [pendingHold(env, booking), ...state.pointsLedger]
    }
  };
};

export interface PickupReport {
  outcome: NonNullable<PickupJob['outcome']>;
  materialWeights: { category: MaterialCategory; weightKg: number; bagCount: number }[];
  weightMethod: 'field_scale' | 'estimate' | 'not_measured';
  photoEvidenceRecorded: boolean;
  uncollectedNotes?: string;
  contaminationObservation?: string;
}

export const fail = (state: LaneState, env: Env, jobId: string, reason: PickupFailure): Outcome => {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job || !isOpenJob(job)) return refuse('This pickup is already closed.', 'এই পিকআপ ইতিমধ্যে শেষ হয়েছে।');
  const cancelled = reason === 'cancelled_at_door' || reason === 'cancelled_by_customer';
  return {
    ok: true,
    state: {
      ...state,
      jobs: patch(state.jobs, jobId, { status: 'EXCEPTION', exceptionReason: reason }),
      bookings: patch(state.bookings, job.bookingId, {
        status: cancelled ? 'CANCELLED' : 'MISSED',
        notes: `Not collected: ${reason.replace(/_/g, ' ')}.`,
        updatedAt: env.now
      }),
      pointsLedger: releasePendingHolds(state.pointsLedger, job.bookingId, 'released: pickup did not happen')
    }
  };
};

const FAILURE_FOR: Partial<Record<PickupReport['outcome'], PickupFailure>> = {
  CUSTOMER_UNAVAILABLE: 'customer_unavailable',
  CANNOT_ACCESS: 'inaccessible',
  MATERIAL_UNSUITABLE: 'contaminated_stream'
};
const FIELD_METHOD: Record<PickupReport['weightMethod'], string> = {
  field_scale: 'Certified Portable Scale',
  estimate: 'Field Visual Estimate',
  not_measured: 'Not measured at doorstep'
};

/** Records a pickup: one lot per material, so cardboard is never logged as PET. */
export const collect = (
  state: LaneState,
  env: Env,
  jobId: string,
  report: PickupReport,
  offline = false
): Outcome<{ lotIds: string[]; totalKg: number }> => {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job || !isOpenJob(job)) return refuse('This pickup is already closed.', 'এই পিকআপ ইতিমধ্যে শেষ হয়েছে।');
  const failure = FAILURE_FOR[report.outcome];
  if (failure) {
    const r = fail(state, env, jobId, failure);
    return r.ok ? { ...r, lotIds: [], totalKg: 0 } : r;
  }

  const byMaterial = new Map<MaterialCategory, { weightKg: number; bagCount: number }>();
  for (const w of report.materialWeights) {
    if (!(w.weightKg > 0)) continue;
    const cur = byMaterial.get(w.category) ?? { weightKg: 0, bagCount: 0 };
    byMaterial.set(w.category, { weightKg: round1(cur.weightKg + w.weightKg), bagCount: cur.bagCount + w.bagCount });
  }
  if (byMaterial.size === 0) return refuse('Enter a weight for at least one material.', 'অন্তত একটি উপাদানের ওজন লিখুন।');

  const ack = `ACK-${env.id()}`;
  const newLots: MaterialLot[] = [...byMaterial].map(([material, w]) => ({
    id: `LOT-${jobId.replace('JOB-', '')}-${material}`,
    sourceBookingId: job.bookingId,
    sourceJobId: jobId,
    material,
    primaryCollector: job.collectorName,
    initialFieldWeightKg: w.weightKg,
    currentCustodian: 'COLLECTOR',
    location: `In transit with ${job.collectorName}`,
    evidenceLevel: 'E1',
    createdAt: env.now,
    updatedAt: env.now
  }));
  const totalKg = round1(newLots.reduce((a, l) => a + l.initialFieldWeightKg, 0));

  let next: LaneState = {
    ...state,
    lots: [...newLots, ...state.lots],
    jobs: patch(state.jobs, jobId, {
      status: 'COMPLETED',
      outcome: report.outcome,
      exceptionReason: undefined,
      fieldReport: {
        completedAt: env.now,
        materialWeights: [...byMaterial].map(([category, w]) => ({ category, ...w })),
        totalWeightKg: totalKg,
        weightMethod: report.weightMethod,
        customerAckCode: ack,
        lotIds: newLots.map((l) => l.id),
        photoEvidenceRecorded: report.photoEvidenceRecorded,
        syncStatus: offline ? 'pending_sync_offline' : 'synced',
        uncollectedNotes: report.uncollectedNotes,
        contaminationObservation: report.contaminationObservation
      }
    }),
    bookings: patch(state.bookings, job.bookingId, {
      fieldWeightKg: totalKg,
      collectorId: job.collectorId,
      collectorName: job.collectorName,
      notes: `Collected by ${job.collectorName}: ${totalKg} kg at the door.${report.uncollectedNotes ? ` Left behind: ${report.uncollectedNotes}` : ''}`
    })
  };
  for (const lot of newLots) {
    next = withCustody(next, env, {
      lotId: lot.id,
      sender: job.customerAddress,
      receiver: job.collectorName,
      location: job.customerAddress,
      quantityKg: lot.initialFieldWeightKg,
      measurementMethod: FIELD_METHOD[report.weightMethod],
      evidenceLevelResult: 'E1',
      verifiedBy: `${job.collectorName} (${ack})`
    });
  }
  return { ok: true, state: syncBooking(next, env, job.bookingId), lotIds: newLots.map((l) => l.id), totalKg };
};

/* ---------- 3. the hub ---------- */

/** The collector gives the bag to the hub. No weight is recorded here: that is the hub's job. */
export const handOver = (state: LaneState, env: Env, lotId: string): Outcome => {
  const lot = state.lots.find((l) => l.id === lotId);
  if (!lot || !canHandOverToHub(lot)) return refuse('This lot has already been handed over.', 'এই লটটি ইতিমধ্যে হস্তান্তর করা হয়েছে।');
  return {
    ok: true,
    state: {
      ...state,
      lots: patch(state.lots, lotId, {
        currentCustodian: 'AGGREGATION_HUB',
        location: `${HUB.name}, waiting for the scale`,
        handedOverAt: env.now,
        updatedAt: env.now
      })
    }
  };
};

export const weighAtHub = (
  state: LaneState,
  env: Env,
  lotId: string,
  hubKg: number
): Outcome<{ fieldKg: number; deltaKg: number; deltaPercent: number; isDiscrepant: boolean }> => {
  const lot = state.lots.find((l) => l.id === lotId);
  if (!lot || !isAwaitingHubScale(lot)) return refuse('This lot is not waiting for the scale.', 'এই লটটি স্কেলের অপেক্ষায় নেই।');
  if (!(hubKg > 0)) return refuse('Enter the weight shown on the scale.', 'স্কেলে দেখানো ওজন লিখুন।');
  const assessment = assessScaleReading(lot.initialFieldWeightKg, hubKg);
  const next = withCustody(
    {
      ...state,
      lots: patch(state.lots, lotId, {
        verifiedHubWeightKg: hubKg,
        location: HUB.scale,
        evidenceLevel: 'E2',
        discrepancyPercentage: assessment.deltaPercent,
        discrepancyResolved: !assessment.isDiscrepant,
        updatedAt: env.now
      })
    },
    env,
    {
      lotId,
      sender: lot.primaryCollector,
      receiver: HUB.weighmaster,
      location: HUB.scale,
      quantityKg: hubKg,
      measurementMethod: HUB.scaleMethod,
      evidenceLevelResult: 'E2',
      verifiedBy: 'Rahmat Ali (Weighmaster)'
    }
  );
  return { ok: true, state: syncBooking(next, env, lot.sourceBookingId), fieldKg: lot.initialFieldWeightKg, ...assessment };
};

export const resolveWeight = (state: LaneState, env: Env, lotId: string): Outcome => {
  const lot = state.lots.find((l) => l.id === lotId);
  if (!lot || !isUnderReview(lot)) return refuse('This lot is not under review.', 'এই লটটি পর্যালোচনায় নেই।');
  const next = { ...state, lots: patch(state.lots, lotId, { discrepancyResolved: true, updatedAt: env.now }) };
  return { ok: true, state: syncBooking(next, env, lot.sourceBookingId) };
};

export interface SortOutput {
  materialGrade: string;
  outputWeightKg: number;
  childLotId: string;
  destinationProcessor: string;
}

/** Splits a lot into clean grades. Every kilogram in must come out as a grade or as residue. */
export const sort = (
  state: LaneState,
  env: Env,
  lotId: string,
  outputs: SortOutput[],
  residueKg: number,
  residueDisposition: string
): Outcome<{ transformationId: string; childLotIds: string[] }> => {
  const parent = state.lots.find((l) => l.id === lotId);
  if (!parent || !isReadyToSort(parent)) return refuse('This lot is not ready to sort.', 'এই লটটি বাছাইয়ের জন্য প্রস্তুত নয়।');
  const kept = outputs.filter((o) => o.outputWeightKg > 0);
  if (kept.length === 0 || residueKg < 0 || outputs.some((o) => o.outputWeightKg < 0)) {
    return refuse('Enter a weight for at least one grade.', 'অন্তত একটি গ্রেডের ওজন লিখুন।');
  }
  if (new Set(kept.map((o) => o.childLotId)).size !== kept.length || kept.some((o) => state.lots.some((l) => l.id === o.childLotId))) {
    return refuse('A sorted lot with this number already exists.', 'এই নম্বরের বাছাই করা লট আগে থেকেই আছে।');
  }
  const inputKg = lotKg(parent);
  const gap = inputKg - residueKg - kept.reduce((a, o) => a + o.outputWeightKg, 0);
  if (Math.abs(gap) > MASS_TOLERANCE_KG + 1e-9) {
    return gap < 0
      ? refuse(`Grades and residue add up to more than the ${inputKg} kg that went in.`, `গ্রেড ও অবশিষ্টের যোগফল ${inputKg} কেজির বেশি।`)
      : refuse(`${gap.toFixed(1)} kg is missing. Add it to a grade or to residue.`, `${gap.toFixed(1)} কেজির হিসাব নেই। কোনো গ্রেড বা অবশিষ্টে যোগ করুন।`);
  }

  const transformationId = `SORT-TR-${env.id()}`;
  const children: MaterialLot[] = kept.map((o) => ({
    id: o.childLotId,
    sourceBookingId: parent.sourceBookingId,
    sourceJobId: parent.sourceJobId,
    material: parent.material,
    primaryCollector: parent.primaryCollector,
    initialFieldWeightKg: o.outputWeightKg,
    verifiedHubWeightKg: o.outputWeightKg,
    currentCustodian: 'AGGREGATION_HUB',
    location: `Baled at Gulshan Hub #3 -> Ready for ${o.destinationProcessor}`,
    evidenceLevel: 'E2',
    parentLotId: lotId,
    createdAt: env.now,
    updatedAt: env.now
  }));
  let next: LaneState = {
    ...state,
    sortingTransformations: [
      {
        id: transformationId,
        inputLotId: lotId,
        timestamp: env.now,
        facility: 'Gulshan Hub #3 Manual & Air Sorting Line',
        operator: 'Rahmat Ali (Senior Sorter)',
        inputWeightKg: inputKg,
        outputs: kept,
        residueContaminationKg: residueKg,
        residueDisposition
      },
      ...state.sortingTransformations
    ],
    lots: [
      ...children,
      ...patch(state.lots, lotId, { childLotIds: children.map((c) => c.id), sortingLossResidueKg: residueKg, updatedAt: env.now })
    ]
  };
  for (const c of children) {
    next = withCustody(next, env, {
      lotId: c.id,
      sender: 'Gulshan Hub #3 Sorting Line',
      receiver: 'Gulshan Hub #3 Bale Store',
      location: 'Gulshan Aggregation Hub #3 (Bale Store)',
      quantityKg: c.initialFieldWeightKg,
      measurementMethod: HUB.scaleMethod,
      evidenceLevelResult: 'E2',
      verifiedBy: 'Rahmat Ali (Senior Sorter)'
    });
  }
  return { ok: true, state: syncBooking(next, env, parent.sourceBookingId), transformationId, childLotIds: children.map((c) => c.id) };
};

export const dispatch = (state: LaneState, env: Env, lotId: string, processorName: string): Outcome<{ kg: number }> => {
  const lot = state.lots.find((l) => l.id === lotId);
  if (!lot || !isReadyToDispatch(lot)) return refuse('This lot is not ready to send on.', 'এই লটটি পাঠানোর জন্য প্রস্তুত নয়।');
  const kg = lotKg(lot);
  const next = withCustody(
    {
      ...state,
      lots: patch(state.lots, lotId, {
        currentCustodian: 'PROCESSOR_FACILITY',
        evidenceLevel: 'E3',
        location: `In transit to ${processorName}`,
        updatedAt: env.now
      })
    },
    env,
    {
      lotId,
      sender: HUB.name,
      receiver: processorName,
      location: `${HUB.name} (Dispatch Bay)`,
      quantityKg: kg,
      measurementMethod: 'Dispatch manifest against certified hub weight',
      evidenceLevelResult: 'E3',
      verifiedBy: 'Rahmat Ali (Weighmaster)'
    }
  );
  return { ok: true, state: syncBooking(next, env, lot.sourceBookingId), kg };
};

/* ---------- 4. the recycler ---------- */

export interface ProcessingInput {
  processorName: string;
  facilityLocation: string;
  processType: ProcessingDisposition['processType'];
  outputYieldKg: number;
  processLossKg: number;
  certificateId: string;
}

export const process = (state: LaneState, env: Env, lotId: string, input: ProcessingInput): Outcome<{ dispositionId: string }> => {
  const lot = state.lots.find((l) => l.id === lotId);
  if (!lot || !isReadyForProcessing(lot, state.processingDispositions)) {
    return refuse('Only a lot the hub has sent on can be processed, and only once.', 'হাব থেকে পাঠানো লটই কেবল একবার প্রক্রিয়া করা যায়।');
  }
  const { outputYieldKg: out, processLossKg: loss } = input;
  const inKg = lotKg(lot);
  if (!(out > 0) || loss < 0) return refuse('Enter how much usable material came out.', 'কতটা ব্যবহারযোগ্য উপাদান বের হলো লিখুন।');
  const gap = inKg - out - loss;
  if (Math.abs(gap) > MASS_TOLERANCE_KG + 1e-9) {
    return gap < 0
      ? refuse(`Output and loss add up to more than the ${inKg} kg received.`, `আউটপুট ও ক্ষতির যোগফল প্রাপ্ত ${inKg} কেজির বেশি।`)
      : refuse(`${gap.toFixed(1)} kg is missing. Add it to the loss.`, `${gap.toFixed(1)} কেজির হিসাব নেই। ক্ষতিতে যোগ করুন।`);
  }
  if (state.processingDispositions.some((d) => d.dispositionCertificateId === input.certificateId)) {
    return refuse('This certificate number has already been used.', 'এই সনদ নম্বরটি আগে ব্যবহার করা হয়েছে।');
  }
  const dispositionId = `PROC-DISP-${env.id()}`;
  const next = withCustody(
    {
      ...state,
      processingDispositions: [
        {
          id: dispositionId,
          lotId,
          material: lot.material,
          processorName: input.processorName,
          facilityLocation: input.facilityLocation,
          intakeTimestamp: env.now,
          processType: input.processType,
          outputYieldKg: out,
          processLossKg: loss,
          dispositionCertificateId: input.certificateId,
          completedAt: env.now,
          evidenceLevel: 'E4'
        },
        ...state.processingDispositions
      ],
      lots: patch(state.lots, lotId, {
        currentCustodian: 'FINISHED_RECOVERED',
        location: `${input.processorName} (Batch Complete)`,
        evidenceLevel: 'E4',
        updatedAt: env.now
      })
    },
    env,
    {
      lotId,
      sender: input.processorName,
      receiver: 'Finished goods (recycled material)',
      location: input.facilityLocation,
      quantityKg: out,
      measurementMethod: `Output yield per disposition certificate ${input.certificateId}`,
      evidenceLevelResult: 'E4',
      verifiedBy: `${input.processorName} QA (certificate ${input.certificateId})`
    }
  );
  return { ok: true, state: syncBooking(next, env, lot.sourceBookingId), dispositionId };
};

/* ---------- 5. walk-in drop-off ---------- */

export interface DropOffInput {
  customer: Pick<Booking, 'customerId' | 'customerName' | 'customerType' | 'phone'>;
  point: { name: string; address: string; zoneId: string; operatorName: string };
  material: MaterialCategory;
  kg: number;
}

export const dropOff = (state: LaneState, env: Env, { customer, point, material, kg }: DropOffInput): Outcome<{ lotId: string; points: number }> => {
  if (!(kg > 0)) return refuse('Enter the weight shown on the scale.', 'স্কেলে দেখানো ওজন লিখুন।');
  const suffix = env.id();
  const bookingId = `CL-DROP-${suffix}`;
  const lotId = `LOT-DROP-${suffix}-${material}`;
  const points = pointsForWeight(kg, 'dropOff');
  const next = withCustody(
    {
      ...state,
      bookings: [
        {
          id: bookingId,
          ...customer,
          address: point.address,
          zoneId: point.zoneId,
          scheduledDate: env.today,
          scheduledTimeWindow: 'Walk-in Drop-off',
          isRecurring: false,
          serviceType: 'DOORSTEP_RECOVERY',
          materials: [{ category: material, approximateBandKg: `${kg} kg` }],
          status: 'QUANTITY_CONFIRMED',
          evidenceLevel: 'E2',
          confirmedWeightKg: kg,
          serviceFeeBdt: 0,
          materialPayoutBdt: payoutForWeight(kg),
          earnedPoints: points,
          pointsStatus: 'available',
          notes: `Walk-in drop-off weighed at ${point.name} by ${point.operatorName}.`,
          createdAt: env.now,
          updatedAt: env.now
        },
        ...state.bookings
      ],
      pointsLedger: [
        {
          id: `PTS-${env.id()}`,
          customerId: customer.customerId,
          timestamp: env.now,
          ruleVersion: RULE_VERSION,
          sourceEvent: 'DROPOFF_SCALE_VERIFIED',
          description: `Drop-off at ${point.name}: ${kg} kg weighed on the station scale.`,
          type: 'CREDIT',
          amount: points,
          status: 'AVAILABLE',
          linkedBookingId: bookingId
        },
        ...state.pointsLedger
      ],
      lots: [
        {
          id: lotId,
          sourceBookingId: bookingId,
          material,
          primaryCollector: point.operatorName,
          initialFieldWeightKg: kg,
          verifiedHubWeightKg: kg,
          currentCustodian: 'AGGREGATION_HUB',
          location: point.name,
          evidenceLevel: 'E2',
          createdAt: env.now,
          updatedAt: env.now
        },
        ...state.lots
      ]
    },
    env,
    {
      lotId,
      sender: `${customer.customerName} (walk-in)`,
      receiver: point.operatorName,
      location: point.name,
      quantityKg: kg,
      measurementMethod: 'Certified station scale at drop-off',
      evidenceLevelResult: 'E2',
      verifiedBy: point.operatorName
    }
  );
  return { ok: true, state: next, lotId, points };
};

/* ---------- 6. the brand's claim ---------- */

export type ClaimInput = Pick<
  EvidencePackage,
  'campaignId' | 'sponsorName' | 'title' | 'material' | 'period' | 'evidencedWeightKg' | 'exclusionsDisclosed' | 'reviewerName' | 'regulatoryCitation'
>;

/** Lots, bookings and weight reviews behind a set of recycled lots. */
export const provenanceOf = (state: Pick<LaneState, 'lots'>, allocations: EvidencePackage['allocations']) => {
  const bookings = new Set<string>();
  const reviewed = new Set<string>();
  for (const a of allocations) {
    const lot = state.lots.find((l) => l.id === a.lotId);
    const root = lot?.parentLotId ? state.lots.find((l) => l.id === lot.parentLotId) : lot;
    if (lot?.sourceBookingId) bookings.add(lot.sourceBookingId);
    if (root && assessScaleReading(root.initialFieldWeightKg, lotKg(root)).isDiscrepant) reviewed.add(root.id);
  }
  return { lotCount: allocations.length, bookingCount: bookings.size, reviewedCount: reviewed.size };
};

export const claim = (state: LaneState, env: Env, input: ClaimInput): Outcome<{ package: EvidencePackage }> => {
  const claimType = CLAIM_FOR_MATERIAL[input.material];
  if (!claimType) return refuse('This material cannot be claimed yet.', 'এই উপাদান এখনো দাবি করা যায় না।');
  if (!(input.evidencedWeightKg > 0)) return refuse('Enter how many kilograms to claim.', 'কত কেজি দাবি করবেন লিখুন।');
  const allocations = allocate(input.evidencedWeightKg, freeToClaim(input.material, state.processingDispositions, state.evidencePackages));
  if (!allocations) {
    const left = freeKg(input.material, state.processingDispositions, state.evidencePackages);
    return refuse(
      `Only ${left} kg of this material is recycled and still free to claim.`,
      `এই উপাদানের মাত্র ${left} কেজি রিসাইকেল হয়ে দাবির জন্য বাকি আছে।`
    );
  }
  const from = provenanceOf(state, allocations);
  const pkg: EvidencePackage = {
    ...input,
    id: `EVP-${env.id()}`,
    claimType,
    allocations,
    includedLotCount: from.lotCount,
    includedTransactionCount: from.bookingCount,
    discrepanciesAudited: from.reviewedCount,
    evidenceLevelsCovered: ['E1', 'E2', 'E3', 'E4'],
    approvedDate: env.today
  };
  return { ok: true, state: { ...state, evidencePackages: [pkg, ...state.evidencePackages] }, package: pkg };
};
