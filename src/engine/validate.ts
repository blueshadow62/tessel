import type { ID, Project } from "../model";

export interface ValidationIssue {
  code:
    | "ref-missing"
    | "hours-mismatch"
    | "slot-out-of-bounds"
    | "teacher-overlap"
    | "class-overlap"
    | "room-overlap"
    | "blocked-slot";
  message: string;
  lessonIds?: ID[];
  slot?: number;
}

/**
 * Independent full-project validator: never uses Occupancy bitmasks so it can
 * cross-verify both manual edits and auto-scheduler results.
 */
export function validateProject(project: Project): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const slotCount = project.school.days * project.school.maxPeriods;

  const teachers = new Map(project.teachers.map((x) => [x.id, x]));
  const classes = new Map(project.classes.map((x) => [x.id, x]));
  const subjects = new Map(project.subjects.map((x) => [x.id, x]));
  const rooms = new Map(project.rooms.map((x) => [x.id, x]));
  const assignments = new Map(project.assignments.map((x) => [x.id, x]));

  for (const a of project.assignments) {
    const sum = a.blocks.reduce((acc, b) => acc + b, 0);
    if (sum !== a.hours) {
      issues.push({ code: "hours-mismatch", message: `Assignment #${a.id}: sum(blocks)=${sum} !== hours=${a.hours}` });
    }
    for (const p of a.parts) {
      if (!subjects.has(p.subject)) issues.push({ code: "ref-missing", message: `Missing subject #${p.subject}` });
      for (const id of p.teachers) if (!teachers.has(id)) issues.push({ code: "ref-missing", message: `Missing teacher #${id}` });
      for (const id of p.classes) if (!classes.has(id)) issues.push({ code: "ref-missing", message: `Missing class #${id}` });
      for (const id of p.rooms) if (!rooms.has(id)) issues.push({ code: "ref-missing", message: `Missing room #${id}` });
    }
  }

  const teacherSlot = new Map<string, ID>();
  const classSlot = new Map<string, ID>();
  const roomSlot = new Map<string, ID>();

  for (const lesson of project.lessons) {
    const a = assignments.get(lesson.assignment);
    if (!a) {
      issues.push({ code: "ref-missing", message: `Lesson #${lesson.id} references missing assignment #${lesson.assignment}`, lessonIds: [lesson.id] });
      continue;
    }
    if (lesson.slot === null) continue;
    const startDay = Math.floor(lesson.slot / project.school.maxPeriods);
    const endDay = Math.floor((lesson.slot + lesson.duration - 1) / project.school.maxPeriods);
    if (lesson.slot < 0 || lesson.slot + lesson.duration > slotCount || startDay !== endDay) {
      issues.push({ code: "slot-out-of-bounds", message: `Lesson #${lesson.id} slot ${lesson.slot} out of bounds`, lessonIds: [lesson.id], slot: lesson.slot });
      continue;
    }

    const tcIds = new Set<ID>();
    const clIds = new Set<ID>();
    const rmIds = new Set<ID>();
    const sbIds = new Set<ID>();
    for (const p of a.parts) {
      sbIds.add(p.subject);
      p.teachers.forEach((id) => tcIds.add(id));
      p.classes.forEach((id) => clIds.add(id));
      p.rooms.forEach((id) => rmIds.add(id));
    }

    for (let d = 0; d < lesson.duration; d++) {
      const s = lesson.slot + d;
      for (const id of sbIds) {
        if (subjects.get(id)?.blocked.includes(s)) {
          issues.push({ code: "blocked-slot", message: `Subject #${id} blocked at slot ${s}`, lessonIds: [lesson.id], slot: s });
        }
      }
      for (const id of tcIds) {
        if (teachers.get(id)?.blocked.includes(s)) {
          issues.push({ code: "blocked-slot", message: `Teacher ${teachers.get(id)?.name} blocked at slot ${s}`, lessonIds: [lesson.id], slot: s });
        }
        const key = `${id}:${s}`;
        const prev = teacherSlot.get(key);
        if (prev !== undefined) {
          issues.push({ code: "teacher-overlap", message: `Teacher ${teachers.get(id)?.name} overlap at slot ${s}`, lessonIds: [prev, lesson.id], slot: s });
        } else teacherSlot.set(key, lesson.id);
      }
      for (const id of clIds) {
        if (classes.get(id)?.blocked.includes(s)) {
          issues.push({ code: "blocked-slot", message: `Class #${id} blocked at slot ${s}`, lessonIds: [lesson.id], slot: s });
        }
        const key = `${id}:${s}`;
        const prev = classSlot.get(key);
        if (prev !== undefined) {
          issues.push({ code: "class-overlap", message: `Class #${id} overlap at slot ${s}`, lessonIds: [prev, lesson.id], slot: s });
        } else classSlot.set(key, lesson.id);
      }
      for (const id of rmIds) {
        if (rooms.get(id)?.blocked.includes(s)) {
          issues.push({ code: "blocked-slot", message: `Room ${rooms.get(id)?.name} blocked at slot ${s}`, lessonIds: [lesson.id], slot: s });
        }
        const key = `${id}:${s}`;
        const prev = roomSlot.get(key);
        if (prev !== undefined) {
          issues.push({ code: "room-overlap", message: `Room ${rooms.get(id)?.name} overlap at slot ${s}`, lessonIds: [prev, lesson.id], slot: s });
        } else roomSlot.set(key, lesson.id);
      }
    }
  }
  return issues;
}
