import type { StoredPart } from '../storage/storage.service';

interface UploadPlan {
  declared_size: number;
  part_size: number;
  part_count: number;
}

/** Bytes part `partNumber` must hold: `part_size`, except the last (the remainder). */
export function expectedPartSize(plan: UploadPlan, partNumber: number): number {
  return partNumber < plan.part_count
    ? plan.part_size
    : plan.declared_size - plan.part_size * (plan.part_count - 1);
}

/**
 * Splits the plan's part numbers into the parts storage holds with the
 * planned size and the ones still missing (absent or wrong size).
 */
export function classifyParts(
  plan: UploadPlan,
  stored: StoredPart[],
): { uploaded: StoredPart[]; missing: number[] } {
  const byNumber = new Map(stored.map((part) => [part.partNumber, part]));
  const uploaded: StoredPart[] = [];
  const missing: number[] = [];
  for (let partNumber = 1; partNumber <= plan.part_count; partNumber++) {
    const part = byNumber.get(partNumber);
    if (part && part.size === expectedPartSize(plan, partNumber)) {
      uploaded.push(part);
    } else {
      missing.push(partNumber);
    }
  }
  return { uploaded, missing };
}
