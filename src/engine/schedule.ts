import type { ID, Project, Slot } from "../model";
import { Occupancy } from "./occupancy";
import { validateProject } from "./validate";

export interface ScheduleResult {
  complete: boolean;
  placedCount: number;
  totalCount: number;
  unplacedIds: ID[];
  elapsedMs: number;
  lessons: { id: ID; slot: Slot | null }[];
}

/**
 * Constraint-based MRV + backtracking + random-restart auto-scheduler.
 * Preserves pinned lessons, respects blocked times / co-teaching / block-time,
 * and returns the best conflict-free placement within `budgetMs`.
 */
export function autoSchedule(project: Project, budgetMs = 2000): ScheduleResult {
  const t0 = performance.now();
  const draft = structuredClone(project);

  // Release all non-pinned lessons
  for (const l of draft.lessons) {
    if (!l.pinned) l.slot = null;
  }

  const unplacedAll = draft.lessons.filter((l) => !l.pinned);
  const slotCount = draft.school.days * draft.school.maxPeriods;

  let bestPlacement = new Map<ID, Slot | null>(draft.lessons.map((l) => [l.id, l.slot]));
  let bestPlaced = draft.lessons.filter((l) => l.slot !== null).length;
  const totalCount = draft.lessons.length;

  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  const tryPass = (passDeadline: number): boolean => {
    const occ = new Occupancy(draft);
    const remaining = [...unplacedAll];
    const current = new Map<ID, Slot>();
    const placedInitial = totalCount - remaining.length;

    const candidateSlots = (lessonId: ID, duration: number): Slot[] => {
      const out: Slot[] = [];
      for (let s = 0; s < slotCount; s++) {
        if (occ.canPlaceLesson(lessonId, s, duration)) out.push(s);
      }
      return out;
    };

    let nodes = 0;
    const solve = (): boolean => {
      if (remaining.length === 0) return true;
      if ((++nodes & 63) === 0 && performance.now() > passDeadline) return false;

      // MRV: pick lesson with fewest valid slots (tie-break by duration desc, then small jitter)
      let bestIdx = -1;
      let bestSlots: Slot[] | null = null;
      for (let i = 0; i < remaining.length; i++) {
        const l = remaining[i]!;
        const cands = candidateSlots(l.id, l.duration);
        if (cands.length === 0) return false; // forward-check fail!
        if (
          bestSlots === null ||
          cands.length < bestSlots.length ||
          (cands.length === bestSlots.length && l.duration > remaining[bestIdx]!.duration)
        ) {
          bestIdx = i;
          bestSlots = cands;
          if (cands.length === 1) break;
        }
      }

      const chosen = remaining[bestIdx]!;
      remaining.splice(bestIdx, 1);

      // Shuffle candidate order slightly for restarts
      for (let i = bestSlots!.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [bestSlots![i], bestSlots![j]] = [bestSlots![j]!, bestSlots![i]!];
      }

      for (const slot of bestSlots!) {
        occ.occupyLesson(chosen.id, slot, chosen.duration);
        current.set(chosen.id, slot);

        if (placedInitial + current.size > bestPlaced) {
          bestPlaced = placedInitial + current.size;
          bestPlacement = new Map(draft.lessons.map((l) => [l.id, l.pinned ? l.slot : (current.get(l.id) ?? null)]));
        }

        if (solve()) return true;

        current.delete(chosen.id);
        occ.releaseLesson(chosen.id, slot, chosen.duration);
        if (performance.now() > passDeadline) break;
      }

      remaining.splice(bestIdx, 0, chosen);
      return false;
    };

    return solve();
  };

  const hardDeadline = t0 + budgetMs;
  let complete = false;
  while (performance.now() < hardDeadline && !complete) {
    const slice = Math.min(hardDeadline, performance.now() + Math.max(200, budgetMs / 4));
    complete = tryPass(slice);
  }

  // Apply best found placement and verify independently
  for (const l of draft.lessons) {
    l.slot = bestPlacement.get(l.id) ?? null;
  }
  const issues = validateProject(draft);
  if (issues.length > 0) {
    // Safety fallback: never return an invalid schedule
    for (const l of draft.lessons) {
      if (!l.pinned) l.slot = null;
    }
    complete = false;
  }

  const unplacedIds = draft.lessons.filter((l) => l.slot === null).map((l) => l.id);
  return {
    complete: unplacedIds.length === 0 && issues.length === 0,
    placedCount: totalCount - unplacedIds.length,
    totalCount,
    unplacedIds,
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
    lessons: draft.lessons.map((l) => ({ id: l.id, slot: l.slot })),
  };
}
