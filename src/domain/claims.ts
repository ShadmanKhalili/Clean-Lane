import type { EvidencePackage, MaterialCategory, ProcessingDisposition } from '../types';

/**
 * What a brand may claim. Recycled kilograms are tracked per material, and each
 * package records exactly which recycled lots it used, so cardboard can never be
 * claimed as PET and no kilogram can be claimed twice.
 */

export type ClaimType = EvidencePackage['claimType'];

export const CLAIM_FOR_MATERIAL: Partial<Record<MaterialCategory, ClaimType>> = {
  PET_BOTTLES: 'RECOVERED_POST_CONSUMER_PET',
  HDPE_RIGID: 'RIGID_CIRCULAR_PACKAGING',
  CARDBOARD_OCC: 'RESIDENTIAL_SEGREGATION_PILOT'
};

/** Work in whole grams so repeated subtraction cannot leave stray fractions. */
const g = (kg: number) => Math.round(kg * 1000);

export interface FreeLot {
  dispositionId: string;
  lotId: string;
  kg: number;
}

/** Recycled kilograms of one material that no package has used yet, oldest first. */
export const freeToClaim = (
  material: MaterialCategory,
  dispositions: ProcessingDisposition[],
  packages: EvidencePackage[]
): FreeLot[] => {
  const used = new Map<string, number>();
  for (const p of packages) for (const a of p.allocations) used.set(a.dispositionId, (used.get(a.dispositionId) ?? 0) + g(a.kg));
  return dispositions
    .filter((d) => d.material === material)
    .sort((a, b) => a.completedAt.localeCompare(b.completedAt))
    .map((d) => ({ dispositionId: d.id, lotId: d.lotId, kg: (g(d.outputYieldKg) - (used.get(d.id) ?? 0)) / 1000 }))
    .filter((f) => f.kg > 0);
};

export const freeKg = (material: MaterialCategory, dispositions: ProcessingDisposition[], packages: EvidencePackage[]): number =>
  freeToClaim(material, dispositions, packages).reduce((a, f) => a + g(f.kg), 0) / 1000;

/** Picks lots oldest first until `kg` is covered, or null when there is not enough. */
export const allocate = (kg: number, free: FreeLot[]): EvidencePackage['allocations'] | null => {
  let need = g(kg);
  if (!(need > 0)) return null;
  const out: EvidencePackage['allocations'] = [];
  for (const f of free) {
    if (need <= 0) break;
    const take = Math.min(need, g(f.kg));
    out.push({ dispositionId: f.dispositionId, lotId: f.lotId, kg: take / 1000 });
    need -= take;
  }
  return need > 0 ? null : out;
};
