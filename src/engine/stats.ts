import type { ID, Project } from "../model";
import { activeChanges } from "./daily";

export interface TeacherStats {
  teacherId: ID;
  name: string;
  baseWeeklyHours: number;
  cancellations: number;
  paidMakeups: number;
  unpaidMakeups: number;
  swaps: number;
}

export interface ProjectStats {
  byTeacher: Map<ID, TeacherStats>;
  totalPaidMakeups: number;
  totalUnpaidMakeups: number;
  totalCancellations: number;
  totalSwaps: number;
}

/**
 * Pure computed statistics (never persisted as separate counters, always derived
 * from base assignments + active `changes`).
 */
export function computeStats(project: Project): ProjectStats {
  const byTeacher = new Map<ID, TeacherStats>();
  for (const tc of project.teachers) {
    byTeacher.set(tc.id, {
      teacherId: tc.id,
      name: tc.name,
      baseWeeklyHours: 0,
      cancellations: 0,
      paidMakeups: 0,
      unpaidMakeups: 0,
      swaps: 0,
    });
  }

  for (const a of project.assignments) {
    const tcIds = new Set(a.parts.flatMap((p) => p.teachers));
    for (const tid of tcIds) {
      const st = byTeacher.get(tid);
      if (st) st.baseWeeklyHours += a.hours;
    }
  }

  let totalPaidMakeups = 0;
  let totalUnpaidMakeups = 0;
  let totalCancellations = 0;
  let totalSwaps = 0;

  for (const ch of activeChanges(project)) {
    if (ch.type === "cancel") {
      totalCancellations += ch.before.length;
      for (const b of ch.before) {
        for (const tid of new Set(b.parts.flatMap((p) => p.teachers))) {
          const st = byTeacher.get(tid);
          if (st) st.cancellations += 1;
        }
      }
    } else if (ch.type === "makeup" || ch.type === "substitute") {
      if (ch.paid) totalPaidMakeups += ch.after.length;
      else totalUnpaidMakeups += ch.after.length;
      for (const a of ch.after) {
        for (const tid of new Set(a.parts.flatMap((p) => p.teachers))) {
          const st = byTeacher.get(tid);
          if (st) {
            if (ch.paid) st.paidMakeups += 1;
            else st.unpaidMakeups += 1;
          }
        }
      }
    } else if (ch.type === "swap") {
      totalSwaps += 1;
      for (const a of ch.after) {
        for (const tid of new Set(a.parts.flatMap((p) => p.teachers))) {
          const st = byTeacher.get(tid);
          if (st) st.swaps += 1;
        }
      }
    }
  }

  return { byTeacher, totalPaidMakeups, totalUnpaidMakeups, totalCancellations, totalSwaps };
}
