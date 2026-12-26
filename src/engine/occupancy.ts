import type { ID, Lesson, Part, Project, Slot } from "../model";

export interface ConflictDetail {
  kind: "teacher" | "class" | "room" | "subject-blocked" | "resource-blocked" | "out-of-bounds";
  resourceName: string;
  slot: Slot;
  blockingLessonId?: ID;
}

/**
 * Uint32Array 2-word bitmask occupancy + Int32Array owner reverse-index.
 * Handles up to 64 slots (e.g., 6 days * 8 periods = 48 slots) with O(1) checks.
 */
export class Occupancy {
  readonly days: number;
  readonly maxPeriods: number;
  readonly slotCount: number;
  readonly words: number;

  private readonly teacherIdx = new Map<ID, number>();
  private readonly classIdx = new Map<ID, number>();
  private readonly roomIdx = new Map<ID, number>();
  private readonly subjectBlocked = new Map<ID, Uint32Array>();
  private readonly resourceNames: string[] = [];
  private readonly resourceKind: ("teacher" | "class" | "room")[] = [];
  private readonly lessonResources = new Map<ID, number[]>();
  private readonly lessonSubjects = new Map<ID, ID[]>();
  private readonly lessonMap = new Map<ID, Lesson>();

  readonly resourceCount: number;
  readonly busy: Uint32Array;
  readonly blocked: Uint32Array;
  readonly owner: Int32Array; // resourceIndex * slotCount + slot -> lessonId (or -1)

  constructor(project: Project) {
    this.days = project.school.days;
    this.maxPeriods = project.school.maxPeriods;
    this.slotCount = this.days * this.maxPeriods;
    this.words = Math.max(1, Math.ceil(this.slotCount / 32));

    let nextIdx = 0;
    for (const tc of project.teachers) {
      this.teacherIdx.set(tc.id, nextIdx++);
      this.resourceNames.push(tc.name);
      this.resourceKind.push("teacher");
    }
    for (const cl of project.classes) {
      this.classIdx.set(cl.id, nextIdx++);
      this.resourceNames.push(`${cl.grade}-${cl.number}`);
      this.resourceKind.push("class");
    }
    for (const rm of project.rooms) {
      this.roomIdx.set(rm.id, nextIdx++);
      this.resourceNames.push(rm.name);
      this.resourceKind.push("room");
    }

    this.resourceCount = nextIdx;
    this.busy = new Uint32Array(this.resourceCount * this.words);
    this.blocked = new Uint32Array(this.resourceCount * this.words);
    this.owner = new Int32Array(this.resourceCount * this.slotCount);
    this.owner.fill(-1);

    const setBlocked = (rIdx: number, slots: Slot[]) => {
      for (const s of slots) {
        if (s >= 0 && s < this.slotCount) {
          this.blocked[rIdx * this.words + (s >>> 5)] |= 1 << (s & 31);
        }
      }
    };
    for (const tc of project.teachers) setBlocked(this.teacherIdx.get(tc.id)!, tc.blocked);
    for (const cl of project.classes) setBlocked(this.classIdx.get(cl.id)!, cl.blocked);
    for (const rm of project.rooms) setBlocked(this.roomIdx.get(rm.id)!, rm.blocked);
    for (const sb of project.subjects) {
      const mask = new Uint32Array(this.words);
      for (const s of sb.blocked) {
        if (s >= 0 && s < this.slotCount) mask[s >>> 5] |= 1 << (s & 31);
      }
      this.subjectBlocked.set(sb.id, mask);
    }

    const assignMap = new Map(project.assignments.map((a) => [a.id, a]));
    for (const lesson of project.lessons) {
      this.lessonMap.set(lesson.id, lesson);
      const a = assignMap.get(lesson.assignment);
      if (!a) continue;
      const resSet = new Set<number>();
      const subSet = new Set<ID>();
      for (const p of a.parts) {
        subSet.add(p.subject);
        for (const id of p.teachers) {
          const idx = this.teacherIdx.get(id);
          if (idx !== undefined) resSet.add(idx);
        }
        for (const id of p.classes) {
          const idx = this.classIdx.get(id);
          if (idx !== undefined) resSet.add(idx);
        }
        for (const id of p.rooms) {
          const idx = this.roomIdx.get(id);
          if (idx !== undefined) resSet.add(idx);
        }
      }
      this.lessonResources.set(lesson.id, [...resSet]);
      this.lessonSubjects.set(lesson.id, [...subSet]);
      if (lesson.slot !== null) this.occupyLesson(lesson.id, lesson.slot, lesson.duration);
    }
  }

  private slotFitsDuration(startSlot: Slot, duration: number): boolean {
    if (startSlot < 0 || startSlot + duration > this.slotCount) return false;
    const day = Math.floor(startSlot / this.maxPeriods);
    const endDay = Math.floor((startSlot + duration - 1) / this.maxPeriods);
    return day === endDay;
  }

  isResourceFree(rIdx: number, slot: Slot): boolean {
    const i = rIdx * this.words + (slot >>> 5);
    const bit = 1 << (slot & 31);
    return ((this.busy[i]! | this.blocked[i]!) & bit) === 0;
  }

  canPlaceLesson(lessonId: ID, startSlot: Slot, duration = this.lessonMap.get(lessonId)?.duration ?? 1): boolean {
    if (!this.slotFitsDuration(startSlot, duration)) return false;
    const resources = this.lessonResources.get(lessonId);
    const subjects = this.lessonSubjects.get(lessonId);
    if (!resources) return false;
    for (let d = 0; d < duration; d++) {
      const s = startSlot + d;
      const w = s >>> 5;
      const bit = 1 << (s & 31);
      if (subjects) {
        for (const subId of subjects) {
          const mask = this.subjectBlocked.get(subId);
          if (mask && (mask[w]! & bit) !== 0) return false;
        }
      }
      for (const r of resources) {
        const idx = r * this.words + w;
        if (((this.busy[idx]! | this.blocked[idx]!) & bit) !== 0) return false;
      }
    }
    return true;
  }

  explainConflicts(lessonId: ID, startSlot: Slot, duration = this.lessonMap.get(lessonId)?.duration ?? 1): ConflictDetail[] {
    const out: ConflictDetail[] = [];
    if (!this.slotFitsDuration(startSlot, duration)) {
      out.push({ kind: "out-of-bounds", resourceName: "", slot: startSlot });
      return out;
    }
    const resources = this.lessonResources.get(lessonId) ?? [];
    const subjects = this.lessonSubjects.get(lessonId) ?? [];
    for (let d = 0; d < duration; d++) {
      const s = startSlot + d;
      const w = s >>> 5;
      const bit = 1 << (s & 31);
      for (const subId of subjects) {
        const mask = this.subjectBlocked.get(subId);
        if (mask && (mask[w]! & bit) !== 0) {
          out.push({ kind: "subject-blocked", resourceName: `Subject#${subId}`, slot: s });
        }
      }
      for (const r of resources) {
        const idx = r * this.words + w;
        if ((this.blocked[idx]! & bit) !== 0) {
          out.push({ kind: "resource-blocked", resourceName: this.resourceNames[r]!, slot: s });
        } else if ((this.busy[idx]! & bit) !== 0) {
          const blockingLessonId = this.owner[r * this.slotCount + s]!;
          out.push({
            kind: this.resourceKind[r]!,
            resourceName: this.resourceNames[r]!,
            slot: s,
            blockingLessonId: blockingLessonId >= 0 ? blockingLessonId : undefined,
          });
        }
      }
    }
    return out;
  }

  occupyLesson(lessonId: ID, startSlot: Slot, duration = this.lessonMap.get(lessonId)?.duration ?? 1): void {
    const resources = this.lessonResources.get(lessonId);
    if (!resources) return;
    for (let d = 0; d < duration; d++) {
      const s = startSlot + d;
      const w = s >>> 5;
      const bit = 1 << (s & 31);
      for (const r of resources) {
        this.busy[r * this.words + w] |= bit;
        this.owner[r * this.slotCount + s] = lessonId;
      }
    }
  }

  releaseLesson(lessonId: ID, startSlot: Slot, duration = this.lessonMap.get(lessonId)?.duration ?? 1): void {
    const resources = this.lessonResources.get(lessonId);
    if (!resources) return;
    for (let d = 0; d < duration; d++) {
      const s = startSlot + d;
      const w = s >>> 5;
      const bit = 1 << (s & 31);
      for (const r of resources) {
        this.busy[r * this.words + w] &= ~bit;
        if (this.owner[r * this.slotCount + s] === lessonId) {
          this.owner[r * this.slotCount + s] = -1;
        }
      }
    }
  }

  getBlockingLessonIds(lessonId: ID, startSlot: Slot, duration = this.lessonMap.get(lessonId)?.duration ?? 1): ID[] {
    if (!this.slotFitsDuration(startSlot, duration)) return [];
    const resources = this.lessonResources.get(lessonId) ?? [];
    const blockers = new Set<ID>();
    for (let d = 0; d < duration; d++) {
      const s = startSlot + d;
      const w = s >>> 5;
      const bit = 1 << (s & 31);
      for (const r of resources) {
        if ((this.blocked[r * this.words + w]! & bit) !== 0) return []; // hard blocked, cannot unblock by moving
        if ((this.busy[r * this.words + w]! & bit) !== 0) {
          const bid = this.owner[r * this.slotCount + s]!;
          if (bid >= 0 && bid !== lessonId) blockers.add(bid);
        }
      }
    }
    return [...blockers];
  }

  /** Find slots where ALL specified teachers are simultaneously free (for meetings). */
  findCommonFreeSlots(teacherIds: ID[]): Slot[] {
    if (teacherIds.length === 0) return [];
    const indices = teacherIds
      .map((id) => this.teacherIdx.get(id))
      .filter((idx): idx is number => idx !== undefined);
    if (indices.length !== teacherIds.length) return [];
    const out: Slot[] = [];
    for (let s = 0; s < this.slotCount; s++) {
      if (indices.every((rIdx) => this.isResourceFree(rIdx, s))) out.push(s);
    }
    return out;
  }

  /** Check if a teacher (by ID) is free at a single slot. */
  isTeacherFree(teacherId: ID, slot: Slot): boolean {
    const idx = this.teacherIdx.get(teacherId);
    return idx !== undefined ? this.isResourceFree(idx, slot) : false;
  }

  isRoomFree(roomId: ID, slot: Slot): boolean {
    const idx = this.roomIdx.get(roomId);
    return idx !== undefined ? this.isResourceFree(idx, slot) : false;
  }

  getLessonResources(lessonId: ID): number[] {
    return this.lessonResources.get(lessonId) ?? [];
  }

  /** Helper: collect unique parts for a lesson */
  static partsSummary(parts: Part[], project: Project): { subject: string; teacher: string; room?: string } {
    const subMap = new Map(project.subjects.map((s) => [s.id, s.short]));
    const tcMap = new Map(project.teachers.map((tc) => [tc.id, tc.name]));
    const rmMap = new Map(project.rooms.map((r) => [r.id, r.name]));
    const first = parts[0];
    if (!first) return { subject: "", teacher: "" };
    const subject = [...new Set(parts.map((p) => subMap.get(p.subject) ?? ""))].filter(Boolean).join("/");
    const teacher = [...new Set(parts.flatMap((p) => p.teachers.map((id) => tcMap.get(id) ?? "")))].filter(Boolean).join(",");
    const room = [...new Set(parts.flatMap((p) => p.rooms.map((id) => rmMap.get(id) ?? "")))].filter(Boolean).join(",");
    return room ? { subject, teacher, room } : { subject, teacher };
  }
}
