import type { MaterialLot, ProcessingDisposition } from '../types';

/**
 * Lot lifecycle guards. Sorting splits a parent lot into child lots, so the
 * parent's mass must never be counted, sorted or processed again alongside its
 * children.
 */

/** Rounding slack allowed when kilograms in and out are compared. */
export const MASS_TOLERANCE_KG = 0.1;

export const round1 = (n: number) => Number(n.toFixed(1));

export const isSplit = (lot: MaterialLot) => (lot.childLotIds?.length ?? 0) > 0;

/** Best weight we have: the hub scale once it exists, else the doorstep reading. */
export const lotKg = (lot: MaterialLot) => lot.verifiedHubWeightKg ?? lot.initialFieldWeightKg;

/** Lots that represent original intake (not sorting outputs) — used for intake KPIs. */
export const intakeLots = (lots: MaterialLot[]) => lots.filter((l) => !l.parentLotId);

/** A collector may hand a lot to the hub only while it is still in their custody. */
export const canHandOverToHub = (lot: MaterialLot) =>
  lot.currentCustodian === 'COLLECTOR' && lot.verifiedHubWeightKg === undefined;

/** Handed over, not weighed yet. The hub weighs a lot exactly once. */
export const isAwaitingHubScale = (lot: MaterialLot) =>
  lot.currentCustodian === 'AGGREGATION_HUB' && lot.verifiedHubWeightKg === undefined;

/** The two scales disagreed and nobody has signed it off. */
export const isUnderReview = (lot: MaterialLot) => lot.verifiedHubWeightKg !== undefined && lot.discrepancyResolved === false;

const isCleanAtHub = (lot: MaterialLot) =>
  lot.currentCustodian === 'AGGREGATION_HUB' && lot.evidenceLevel === 'E2' && !isSplit(lot) && !isUnderReview(lot);

/** Hub-verified original lots that have not been sorted yet. */
export const isReadyToSort = (lot: MaterialLot) => isCleanAtHub(lot) && !lot.parentLotId;

/** Leaf lots at the hub that can leave for a recycler. */
export const isReadyToDispatch = (lot: MaterialLot) => isCleanAtHub(lot);

/** Leaf lots that were dispatched to a recycler (E3) and have no outcome yet. */
export const isReadyForProcessing = (lot: MaterialLot, dispositions: ProcessingDisposition[]) =>
  !isSplit(lot) &&
  lot.evidenceLevel === 'E3' &&
  lot.currentCustodian === 'PROCESSOR_FACILITY' &&
  !dispositions.some((d) => d.lotId === lot.id);
