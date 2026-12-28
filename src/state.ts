import { LIMITS } from "./limits";
import type { Assignment, Change, ID, Lesson, Project, Slot } from "./model";
import type { SwapStep } from "./engine/swap";

export interface CommandEntry {
  id: string;
  label: string;
  before: Project;
  after: Project;
}

export type NewChange = Omit<Change, "id" | "createdAt">;

export function appendChange(p: Project, change: NewChange): Change {
  const id = p.changes.reduce((m, c) => Math.max(m, c.id), 0) + 1;
  const created = { ...change, id, createdAt: new Date().toISOString() };
  p.changes.push(created);
  return created;
}

/**
 * Central state manager with immutable snapshot Undo/Redo (single Ctrl+Z unit for
 * swaps, AI actions, auto-schedule, and weekly changes) + revision tracking.
 */
export class AppState {
  project: Project;
  dirty = false;
  private undoStack: CommandEntry[] = [];
  private redoStack: CommandEntry[] = [];

  constructor(initial: Project) {
    this.project = initial;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  commit(label: string, mutator: (draft: Project) => void): void {
    const before = structuredClone(this.project);
    const after = structuredClone(this.project);
    mutator(after);
    after.revision = before.revision + 1;
    this.project = after;
    this.dirty = true;
    this.undoStack.push({ id: `cmd_${Date.now()}_${after.revision}`, label, before, after });
    if (this.undoStack.length > LIMITS.undoHistory) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  undo(): string | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.redoStack.push(entry);
    this.project = structuredClone(entry.before);
    this.dirty = true;
    return entry.label;
  }

  redo(): string | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push(entry);
    this.project = structuredClone(entry.after);
    this.dirty = true;
    return entry.label;
  }

  replaceProject(next: Project): void {
    this.project = structuredClone(next);
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.dirty = false;
  }

  applyBaseSwap(steps: SwapStep[], label = "swap"): void {
    this.commit(label, (p) => {
      const map = new Map(p.lessons.map((l) => [l.id, l]));
      for (const s of steps) {
        const l = map.get(s.lessonId);
        if (l) l.slot = s.toSlot;
      }
    });
  }

  addChange(change: NewChange): Change {
    let created!: Change;
    this.commit(`change:${change.type}`, (p) => {
      created = appendChange(p, change);
    });
    return created;
  }

  reverseChange(changeId: ID): Change | null {
    const target = this.project.changes.find((c) => c.id === changeId);
    if (!target || target.reverses) return null;
    return this.addChange({
      type: target.type,
      before: target.after,
      after: target.before,
      paid: target.paid,
      reason: `취소: ${target.reason}`,
      reverses: target.id,
    });
  }
}

/** Generate a conflict-free 30-class, 72-teacher sample Project for M1–M7 testing & demo. */
export function createSampleProject(): Project {
  const subjectsData = [
    ["국어", "국어"],
    ["수학", "수학"],
    ["영어", "영어"],
    ["사회", "통합사회"],
    ["과학", "통합과학"],
    ["체육", "체육"],
    ["음악", "음악"],
    ["미술", "미술"],
    ["기가", "기술·가정"],
    ["정보", "정보"],
    ["역사", "한국사"],
    ["진로", "진로와 직업"],
  ] as const;
  const roomSubject: Record<number, string> = { 5: "과학실", 7: "음악실", 8: "미술실", 10: "컴퓨터실" };
  const family = [..."김이박최정강조윤장임한오"];
  const given = ["민준", "서연", "도윤", "지우", "하은", "준서", "수아", "현우", "지민", "예린", "성훈", "은지", "태영", "소희", "재현", "미경", "동하", "유진"];
  const tcName = (id: number) => family[id % 12]! + given[(id * 7 + Math.floor(id / 12)) % 18]!;

  const subjects = subjectsData.map(([short, official], i) => ({
    id: i + 1,
    short,
    official,
    blocked: [] as Slot[],
  }));

  const teachers = Array.from({ length: 72 }, (_, i) => ({
    id: i + 1,
    name: tcName(i),
    blocked: [] as Slot[],
  }));

  const rooms: Project["rooms"] = [];
  let roomId = 1;
  const roomLookup = new Map<string, ID>();
  for (let grade = 1; grade <= 3; grade++) {
    for (const [subIdStr, baseName] of Object.entries(roomSubject)) {
      const name = `${baseName}${grade}`;
      rooms.push({ id: roomId, name, blocked: [] });
      roomLookup.set(`${grade}:${subIdStr}`, roomId);
      roomId++;
    }
  }

  const classes: Project["classes"] = [];
  for (let row = 0; row < 30; row++) {
    const grade = Math.floor(row / 10) + 1;
    const num = (row % 10) + 1;
    classes.push({ id: row + 1, grade, number: num, blocked: [] });
  }

  const assignments: Assignment[] = [];
  const lessons: Lesson[] = [];
  const assignKey = new Map<string, Assignment>();
  let nextAssignId = 1;
  let nextLessonId = 1;

  for (let row = 0; row < 30; row++) {
    const grade = Math.floor(row / 10);
    const k = row % 10;
    const classId = row + 1;
    for (let slot = 0; slot < 35; slot++) {
      const day = Math.floor(slot / 7);
      const p = slot % 7;
      if (p === 6 && (day === 2 || day === 4)) continue; // Wed/Fri 7th free
      const sIdx = (7 * k + 5 * p + 3 * day + 4 * grade) % 12;
      const subjectId = sIdx + 1;
      const teacherId = grade * 24 + sIdx * 2 + (k < 5 ? 0 : 1) + 1;
      const rmId = roomLookup.get(`${grade + 1}:${subjectId}`);
      const key = `${classId}:${subjectId}:${teacherId}`;
      let a = assignKey.get(key);
      if (!a) {
        a = {
          id: nextAssignId++,
          parts: [{ subject: subjectId, teachers: [teacherId], classes: [classId], rooms: rmId ? [rmId] : [] }],
          hours: 0,
          blocks: [],
        };
        assignKey.set(key, a);
        assignments.push(a);
      }
      a.hours += 1;
      a.blocks.push(1);
      lessons.push({
        id: nextLessonId++,
        assignment: a.id,
        duration: 1,
        slot,
        pinned: false,
      });
    }
  }

  // Add realistic sample weekly changes (paid makeup, unpaid makeup, slashed un-covered, moved)
  const today = new Date();
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  const iso = (offsetDays: number) => {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + offsetDays);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const monDate = iso(0);
  const changes: Change[] = [];
  const l1 = lessons.find((l) => l.slot === 0 && assignments.find((a) => a.id === l.assignment)?.parts[0]?.classes[0] === 1);
  const l2 = lessons.find((l) => l.slot === 1 && assignments.find((a) => a.id === l.assignment)?.parts[0]?.classes[0] === 2);
  const l3 = lessons.find((l) => l.slot === 2 && assignments.find((a) => a.id === l.assignment)?.parts[0]?.classes[0] === 3);

  if (l1) {
    const p1 = assignments.find((a) => a.id === l1.assignment)!.parts;
    changes.push({
      id: 1,
      type: "makeup",
      paid: true,
      before: [{ date: monDate, period: 0, lesson: l1.id, offset: 0, parts: p1 }],
      after: [{ date: monDate, period: 0, lesson: l1.id, offset: 0, parts: [{ ...p1[0]!, teachers: [2] }] }],
      reason: "출장 유급 보강",
      createdAt: new Date().toISOString(),
    });
  }
  if (l2) {
    const p2 = assignments.find((a) => a.id === l2.assignment)!.parts;
    changes.push({
      id: 2,
      type: "makeup",
      paid: false,
      before: [{ date: monDate, period: 1, lesson: l2.id, offset: 0, parts: p2 }],
      after: [{ date: monDate, period: 1, lesson: l2.id, offset: 0, parts: [{ ...p2[0]!, teachers: [4] }] }],
      reason: "동교과 무급 보강",
      createdAt: new Date().toISOString(),
    });
  }
  if (l3) {
    const p3 = assignments.find((a) => a.id === l3.assignment)!.parts;
    changes.push({
      id: 3,
      type: "cancel",
      before: [{ date: monDate, period: 2, lesson: l3.id, offset: 0, parts: p3 }],
      after: [],
      reason: "연가 결강 (미보강)",
      createdAt: new Date().toISOString(),
    });
  }

  return {
    schemaVersion: 1,
    revision: 1,
    effectiveFrom: `${today.getFullYear()}-03-02`,
    school: {
      name: "차곡중학교",
      year: today.getFullYear(),
      semester: 1,
      start: `${today.getFullYear()}-03-02`,
      end: `${today.getFullYear()}-07-20`,
      days: 5,
      maxPeriods: 7,
      lunchAfter: 4,
      periods: [
        { start: "09:10", end: "10:00" },
        { start: "10:10", end: "11:00" },
        { start: "11:10", end: "12:00" },
        { start: "12:10", end: "13:00" },
        { start: "14:00", end: "14:50" },
        { start: "15:00", end: "15:50" },
        { start: "16:00", end: "16:50" },
      ],
      holidays: [],
    },
    teachers,
    classes,
    subjects,
    rooms,
    assignments,
    lessons,
    changes,
  };
}
