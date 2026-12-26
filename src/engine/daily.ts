import type { Change, ID, ISODate, Occurrence, Part, Project } from "../model";
import { Occupancy } from "./occupancy";
import { computeStats } from "./stats";

export type DailyCellState = "normal" | "slashed" | "paid" | "unpaid" | "changed";

export interface ResolvedCell {
  date: ISODate;
  period: number;
  classId: ID;
  lessonId: ID | null;
  baseParts: Part[] | null;
  activeParts: Part[] | null;
  state: DailyCellState;
  changeId?: ID;
  reason?: string;
}

export interface SubstituteCandidate {
  teacherId: ID;
  teacherName: string;
  sameSubject: boolean;
  dayHours: number;
  weekHours: number;
  makeupCount: number; // equity metric: cumulative makeups this semester
}

export interface UnresolvedAbsence {
  changeId: ID;
  date: ISODate;
  period: number;
  lessonId: ID;
  className: string;
  subject: string;
  teacher: string;
  reason: string;
}

export function isoFromDate(d: Date): ISODate {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDays(iso: ISODate, delta: number): ISODate {
  const [y, m, d] = iso.split("-").map(Number);
  return isoFromDate(new Date(y!, m! - 1, d! + delta));
}

export function getMondayOfWeek(iso: ISODate): ISODate {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d!);
  const diff = (dt.getDay() + 6) % 7;
  return isoFromDate(new Date(y!, m! - 1, d! - diff));
}

export function dayOfWeek0(iso: ISODate): number {
  const [y, m, d] = iso.split("-").map(Number);
  return (new Date(y!, m! - 1, d!).getDay() + 6) % 7; // 0=Mon..6=Sun
}

/** Filter out changes that have been reversed by a later reverse-change. */
export function activeChanges(project: Project): Change[] {
  const reversedIds = new Set<ID>();
  for (const c of project.changes) {
    if (c.reverses !== undefined) {
      reversedIds.add(c.reverses);
      reversedIds.add(c.id);
    }
  }
  return project.changes.filter((c) => !reversedIds.has(c.id));
}

/**
 * Resolve the actual timetable for a specific week (starting at `mondayIso`) by
 * projecting base lessons onto dates and overlaying active `changes` sequentially.
 * Original replaced/cancelled cells remain visible as `slashed` with `baseParts`.
 */
export function resolveWeek(project: Project, mondayIso: ISODate): Map<string, ResolvedCell> {
  const map = new Map<string, ResolvedCell>(); // `${classId}:${date}:${period}`
  const assignMap = new Map(project.assignments.map((a) => [a.id, a]));
  const weekDates = Array.from({ length: project.school.days }, (_, d) => addDays(mondayIso, d));
  const weekDateSet = new Set(weekDates);

  // 1) Project base timetable onto each day of the week
  for (const lesson of project.lessons) {
    if (lesson.slot === null) continue;
    const a = assignMap.get(lesson.assignment);
    if (!a) continue;
    const day = Math.floor(lesson.slot / project.school.maxPeriods);
    const startP = lesson.slot % project.school.maxPeriods;
    const date = weekDates[day];
    if (!date) continue;
    const classIds = [...new Set(a.parts.flatMap((p) => p.classes))];
    for (let off = 0; off < lesson.duration; off++) {
      const period = startP + off;
      for (const classId of classIds) {
        map.set(`${classId}:${date}:${period}`, {
          date,
          period,
          classId,
          lessonId: lesson.id,
          baseParts: a.parts,
          activeParts: a.parts,
          state: "normal",
        });
      }
    }
  }

  // 2) Overlay active changes that touch dates in this week
  for (const ch of activeChanges(project)) {
    for (const bef of ch.before) {
      if (!weekDateSet.has(bef.date)) continue;
      const classIds = [...new Set(bef.parts.flatMap((p) => p.classes))];
      for (const classId of classIds) {
        const key = `${classId}:${bef.date}:${bef.period}`;
        const prev = map.get(key);
        map.set(key, {
          date: bef.date,
          period: bef.period,
          classId,
          lessonId: bef.lesson,
          baseParts: prev?.baseParts ?? bef.parts,
          activeParts: null,
          state: "slashed",
          changeId: ch.id,
          reason: ch.reason,
        });
      }
    }
    for (const aft of ch.after) {
      if (!weekDateSet.has(aft.date)) continue;
      const classIds = [...new Set(aft.parts.flatMap((p) => p.classes))];
      const state: DailyCellState =
        ch.type === "makeup" || ch.type === "substitute"
          ? ch.paid
            ? "paid"
            : "unpaid"
          : "changed";
      for (const classId of classIds) {
        const key = `${classId}:${aft.date}:${aft.period}`;
        const prev = map.get(key);
        map.set(key, {
          date: aft.date,
          period: aft.period,
          classId,
          lessonId: aft.lesson,
          baseParts: prev?.baseParts ?? null,
          activeParts: aft.parts,
          state,
          changeId: ch.id,
          reason: ch.reason,
        });
      }
    }
  }

  return map;
}

/**
 * Recommend free teachers for a given date & period, sorted by:
 * 1) Same subject first, 2) Lowest cumulative makeup count (equity!), 3) Lowest day/week load.
 */
export function recommendSubstitutes(
  project: Project,
  date: ISODate,
  period: number,
  subjectId?: ID,
): SubstituteCandidate[] {
  const monday = getMondayOfWeek(date);
  const week = resolveWeek(project, monday);
  const stats = computeStats(project);
  const day = dayOfWeek0(date);
  const slot = day * project.school.maxPeriods + period;

  const busyTeachers = new Set<ID>();
  const dayLoad = new Map<ID, number>();
  const weekLoad = new Map<ID, number>();
  const subjectTeachers = new Set<ID>();

  for (const a of project.assignments) {
    for (const p of a.parts) {
      if (subjectId && p.subject === subjectId) p.teachers.forEach((id) => subjectTeachers.add(id));
    }
  }

  for (const cell of week.values()) {
    if (!cell.activeParts) continue;
    for (const p of cell.activeParts) {
      for (const tid of p.teachers) {
        weekLoad.set(tid, (weekLoad.get(tid) ?? 0) + 1);
        if (cell.date === date) {
          dayLoad.set(tid, (dayLoad.get(tid) ?? 0) + 1);
          if (cell.period === period) busyTeachers.add(tid);
        }
      }
    }
  }

  const out: SubstituteCandidate[] = [];
  for (const tc of project.teachers) {
    if (busyTeachers.has(tc.id)) continue;
    if (tc.blocked.includes(slot)) continue;
    const st = stats.byTeacher.get(tc.id);
    out.push({
      teacherId: tc.id,
      teacherName: tc.name,
      sameSubject: subjectTeachers.has(tc.id),
      dayHours: dayLoad.get(tc.id) ?? 0,
      weekHours: weekLoad.get(tc.id) ?? 0,
      makeupCount: (st?.paidMakeups ?? 0) + (st?.unpaidMakeups ?? 0),
    });
  }

  return out.sort(
    (a, b) =>
      Number(b.sameSubject) - Number(a.sameSubject) ||
      a.makeupCount - b.makeupCount ||
      a.dayHours - b.dayHours ||
      a.weekHours - b.weekHours,
  );
}

/** Collect all unresolved cancellations (cancel changes with empty `after`). */
export function getUnresolvedAbsences(project: Project): UnresolvedAbsence[] {
  const classMap = new Map(project.classes.map((c) => [c.id, `${c.grade}-${c.number}`]));
  const out: UnresolvedAbsence[] = [];
  for (const ch of activeChanges(project)) {
    if (ch.type !== "cancel" || ch.after.length > 0) continue;
    for (const bef of ch.before) {
      const sum = Occupancy.partsSummary(bef.parts, project);
      const clId = bef.parts[0]?.classes[0];
      out.push({
        changeId: ch.id,
        date: bef.date,
        period: bef.period,
        lessonId: bef.lesson,
        className: clId ? (classMap.get(clId) ?? "") : "",
        subject: sum.subject,
        teacher: sum.teacher,
        reason: ch.reason,
      });
    }
  }
  return out;
}

/** Build a 1-click messenger notice text (Korean or English) for a Change record. */
export function formatChangeNotice(project: Project, change: Change, locale: string = "ko"): string {
  const classMap = new Map(project.classes.map((c) => [c.id, `${c.grade}-${c.number}`]));
  const fmtOcc = (o: Occurrence) => {
    const sum = Occupancy.partsSummary(o.parts, project);
    const cl = o.parts[0]?.classes[0] ? classMap.get(o.parts[0].classes[0]) : "";
    return locale === "ko"
      ? `${o.date} ${o.period + 1}교시 ${cl} ${sum.subject}(${sum.teacher})`
      : `${o.date} P${o.period + 1} ${cl} ${sum.subject} (${sum.teacher})`;
  };
  const beforeTxt = change.before.map(fmtOcc).join(", ");
  const afterTxt = change.after.map(fmtOcc).join(", ");
  const paidTag =
    change.type === "makeup" || change.type === "substitute"
      ? locale === "ko"
        ? change.paid
          ? " [유급 보강]"
          : " [무급 보강]"
        : change.paid
          ? " [Paid Makeup]"
          : " [Unpaid Makeup]"
      : "";

  if (locale === "ko") {
    if (change.type === "cancel") return `[수업 결강 안내] ${beforeTxt} (${change.reason || "결강"})`;
    return `[수업 변경 안내${paidTag}] ${beforeTxt} → ${afterTxt}${change.reason ? ` (${change.reason})` : ""}`;
  }
  if (change.type === "cancel") return `[Class Cancelled] ${beforeTxt} (${change.reason || "Cancelled"})`;
  return `[Class Change${paidTag}] ${beforeTxt} -> ${afterTxt}${change.reason ? ` (${change.reason})` : ""}`;
}
