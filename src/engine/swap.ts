import { LIMITS } from "../limits";
import type { ID, Lesson, Project, Slot } from "../model";
import { Occupancy } from "./occupancy";

export interface SwapStep {
  lessonId: ID;
  fromSlot: Slot;
  toSlot: Slot;
}

export interface SwapChain {
  /** Number of lessons participating (1 = move to empty, 2 = 1:1 swap, 3..5 = chain swap) */
  ways: number;
  targetSlot: Slot;
  steps: SwapStep[];
}

/**
 * Check if moving `lessonId` to `targetSlot` (with optional 1:1 swap) is valid.
 */
export function canDirectMoveOrSwap(project: Project, occ: Occupancy, lessonId: ID, targetSlot: Slot): SwapChain | null {
  const lessons = new Map(project.lessons.map((l) => [l.id, l]));
  const a = lessons.get(lessonId);
  if (!a || a.pinned || a.slot === null || a.slot === targetSlot) return null;
  const origA = a.slot;

  occ.releaseLesson(a.id, origA, a.duration);
  try {
    if (occ.canPlaceLesson(a.id, targetSlot, a.duration)) {
      return { ways: 1, targetSlot, steps: [{ lessonId: a.id, fromSlot: origA, toSlot: targetSlot }] };
    }
    const blockers = occ.getBlockingLessonIds(a.id, targetSlot, a.duration);
    if (blockers.length === 1) {
      const b = lessons.get(blockers[0]!);
      if (b && !b.pinned && b.slot !== null && b.duration === a.duration) {
        const origB = b.slot;
        occ.releaseLesson(b.id, origB, b.duration);
        const ok = occ.canPlaceLesson(a.id, targetSlot, a.duration) && occ.canPlaceLesson(b.id, origA, b.duration);
        occ.occupyLesson(b.id, origB, b.duration);
        if (ok) {
          return {
            ways: 2,
            targetSlot,
            steps: [
              { lessonId: a.id, fromSlot: origA, toSlot: targetSlot },
              { lessonId: b.id, fromSlot: origB, toSlot: origA },
            ],
          };
        }
      }
    }
    return null;
  } finally {
    occ.occupyLesson(a.id, origA, a.duration);
  }
}

/**
 * BFS shortest-chain swap finder (supports 1 = empty move, 2 = 1:1 swap, 3..5 = N-way chain swaps).
 * Explores same-class (or same-resource) slots using Occupancy's owner reverse-index.
 * Always prefers shorter chains (fewer teachers to coordinate).
 */
export function findSwapChains(
  project: Project,
  lessonId: ID,
  maxDepth = 5,
  maxResults: number = LIMITS.swapResults,
): SwapChain[] {
  const occ = new Occupancy(project);
  const lessons = new Map(project.lessons.map((l) => [l.id, l]));
  const startLesson = lessons.get(lessonId);
  if (!startLesson || startLesson.pinned || startLesson.slot === null) return [];

  const results = new Map<Slot, SwapChain>(); // targetSlot -> shortest SwapChain

  // 1) Collect all 1-way (empty) and 2-way (direct swap) candidates first
  for (let slot = 0; slot < occ.slotCount; slot++) {
    if (slot === startLesson.slot) continue;
    const direct = canDirectMoveOrSwap(project, occ, lessonId, slot);
    if (direct) results.set(slot, direct);
  }

  if (maxDepth < 3) {
    return [...results.values()].sort((a, b) => a.ways - b.ways || a.targetSlot - b.targetSlot).slice(0, maxResults);
  }

  // 2) BFS for 3..maxDepth cyclic chains (A -> slotB, B -> slotC, ..., Z -> slotA)
  // Restricted to single-blocker transitions for crisp teacher-friendly swaps.
  const startSlot = startLesson.slot;
  let explored = 0;

  interface Node {
    path: { lesson: Lesson; targetSlot: Slot }[];
    visitedLessons: Set<ID>;
    firstTargetSlot: Slot;
  }

  const queue: Node[] = [];
  // Seed BFS from every slot where placing startLesson has exactly 1 movable blocker B
  occ.releaseLesson(startLesson.id, startSlot, startLesson.duration);
  for (let slot = 0; slot < occ.slotCount; slot++) {
    if (slot === startSlot || results.has(slot)) continue;
    const blockers = occ.getBlockingLessonIds(startLesson.id, slot, startLesson.duration);
    if (blockers.length !== 1) continue;
    const b = lessons.get(blockers[0]!);
    if (!b || b.pinned || b.slot === null || b.duration !== startLesson.duration) continue;
    queue.push({
      path: [{ lesson: startLesson, targetSlot: slot }],
      visitedLessons: new Set([startLesson.id, b.id]),
      firstTargetSlot: slot,
    });
  }
  occ.occupyLesson(startLesson.id, startSlot, startLesson.duration);

  while (queue.length > 0 && explored < LIMITS.swapSearchNodes && results.size < maxResults) {
    const node = queue.shift()!;
    explored++;
    if (results.has(node.firstTargetSlot)) continue;
    const depth = node.path.length; // number of moves already queued; last blocker still needs a home
    if (depth >= maxDepth) continue;

    // Identify the displaced lesson at the end of node.path
    const lastMove = node.path[depth - 1]!;
    // Find which lesson was occupying lastMove.targetSlot originally
    const displacedId = [...node.visitedLessons][node.visitedLessons.size - 1]!;
    const displaced = lessons.get(displacedId)!;
    if (displaced.slot === null) continue;

    // Apply all moves in node.path temporarily (releasing all involved lessons first)
    const released: Lesson[] = [];
    for (const step of node.path) {
      occ.releaseLesson(step.lesson.id, step.lesson.slot!, step.lesson.duration);
      released.push(step.lesson);
    }
    occ.releaseLesson(displaced.id, displaced.slot, displaced.duration);
    released.push(displaced);

    let chainValidSoFar = true;
    const placed: { id: ID; slot: Slot; dur: number }[] = [];
    for (const step of node.path) {
      if (!occ.canPlaceLesson(step.lesson.id, step.targetSlot, step.lesson.duration)) {
        chainValidSoFar = false;
        break;
      }
      occ.occupyLesson(step.lesson.id, step.targetSlot, step.lesson.duration);
      placed.push({ id: step.lesson.id, slot: step.targetSlot, dur: step.lesson.duration });
    }

    if (chainValidSoFar) {
      // Can displaced close the cycle into startSlot (or an empty slot)?
      if (occ.canPlaceLesson(displaced.id, startSlot, displaced.duration)) {
        const steps: SwapStep[] = [
          ...node.path.map((s) => ({ lessonId: s.lesson.id, fromSlot: s.lesson.slot!, toSlot: s.targetSlot })),
          { lessonId: displaced.id, fromSlot: displaced.slot, toSlot: startSlot },
        ];
        results.set(node.firstTargetSlot, {
          ways: steps.length,
          targetSlot: node.firstTargetSlot,
          steps,
        });
      } else if (depth + 1 < maxDepth) {
        // Expand one more hop if displaced has a single movable blocker in another slot
        let added = 0;
        for (let nextSlot = 0; nextSlot < occ.slotCount && added < 6; nextSlot++) {
          if (nextSlot === displaced.slot || nextSlot === startSlot) continue;
          const nextBlockers = occ.getBlockingLessonIds(displaced.id, nextSlot, displaced.duration);
          if (nextBlockers.length !== 1) continue;
          const nextId = nextBlockers[0]!;
          if (node.visitedLessons.has(nextId)) continue;
          const nextLesson = lessons.get(nextId);
          if (!nextLesson || nextLesson.pinned || nextLesson.slot === null || nextLesson.duration !== displaced.duration) continue;
          const nextVisited = new Set(node.visitedLessons);
          nextVisited.add(nextId);
          queue.push({
            path: [...node.path, { lesson: displaced, targetSlot: nextSlot }],
            visitedLessons: nextVisited,
            firstTargetSlot: node.firstTargetSlot,
          });
          added++;
        }
      }
    }

    // Rollback occupancy cleanly
    for (const p of placed) occ.releaseLesson(p.id, p.slot, p.dur);
    for (const r of released) occ.occupyLesson(r.id, r.slot!, r.duration);
  }

  return [...results.values()]
    .sort((a, b) => a.ways - b.ways || a.targetSlot - b.targetSlot)
    .slice(0, maxResults);
}
