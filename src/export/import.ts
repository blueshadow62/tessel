import type { Assignment, ID, Lesson, Project, Slot } from "../model";

export interface ImportedRow {
  grade: number;
  classNum: number;
  day: number; // 0=Mon..5=Sat
  period: number; // 0-based
  subject: string;
  teacher: string;
  room?: string;
}

const DAY_MAP: Record<string, number> = {
  월: 0, 월요일: 0, mon: 0, monday: 0, "1": 0,
  화: 1, 화요일: 1, tue: 1, tuesday: 1, "2": 1,
  수: 2, 수요일: 2, wed: 2, wednesday: 2, "3": 2,
  목: 3, 목요일: 3, thu: 3, thursday: 3, "4": 3,
  금: 4, 금요일: 4, fri: 4, friday: 4, "5": 4,
  토: 5, 토요일: 5, sat: 5, saturday: 5, "6": 5,
};

export function parseDay(raw: string): number {
  const key = raw.trim().toLowerCase().replace(/\s+/g, "");
  return DAY_MAP[key] ?? -1;
}

/**
 * Parse TSV/CSV clipboard or flat NEIS-style table rows into ImportedRow[].
 * Auto-detects header columns: 학년, 반, 요일, 교시, 과목명, 교사명, 특별실/강의실.
 */
export function parseTabularText(text: string): ImportedRow[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const delim = lines[0]!.includes("\t") ? "\t" : ",";
  const splitLine = (line: string) => line.split(delim).map((c) => c.trim().replace(/^"|"$/g, ""));
  const headers = splitLine(lines[0]!);

  const findCol = (patterns: RegExp[]) => headers.findIndex((h) => patterns.some((p) => p.test(h)));
  const cGrade = findCol([/학년|grade/i]);
  const cClass = findCol([/^반$|학반|class/i]);
  const cDay = findCol([/요일|day/i]);
  const cPeriod = findCol([/교시|period/i]);
  const cSub = findCol([/과목|교과|subject/i]);
  const cTeacher = findCol([/교사|선생|teacher/i]);
  const cRoom = findCol([/특별실|강의실|교실|room/i]);

  if (cDay < 0 || cPeriod < 0 || cSub < 0) return [];

  const rows: ImportedRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitLine(lines[i]!);
    let grade = cGrade >= 0 ? Number.parseInt(cols[cGrade] ?? "", 10) : 1;
    let classNum = cClass >= 0 ? Number.parseInt(cols[cClass] ?? "", 10) : 1;
    // Support combined "1-2" class format when grade column is absent
    if (cGrade < 0 && cClass >= 0) {
      const m = (cols[cClass] ?? "").match(/(\d+)\s*[-학년반]\s*(\d+)/);
      if (m) {
        grade = Number(m[1]);
        classNum = Number(m[2]);
      }
    }
    const day = parseDay(cols[cDay] ?? "");
    const period = Number.parseInt((cols[cPeriod] ?? "").replace(/[^\d]/g, ""), 10) - 1;
    const subject = (cols[cSub] ?? "").trim();
    const teacher = cTeacher >= 0 ? (cols[cTeacher] ?? "").trim() : "";
    const room = cRoom >= 0 ? (cols[cRoom] ?? "").trim() : "";
    if (!Number.isFinite(grade) || !Number.isFinite(classNum) || day < 0 || period < 0 || !subject) continue;
    rows.push({ grade, classNum, day, period, subject, teacher: teacher || "미지정", room: room || undefined });
  }
  return rows;
}

/** Build a complete clean Project from ImportedRow[]. */
export function buildProjectFromRows(rows: ImportedRow[], schoolName = "우리학교"): Project {
  const maxDay = Math.max(4, ...rows.map((r) => r.day));
  const maxPeriod = Math.max(6, ...rows.map((r) => r.period)) + 1;
  const days: 5 | 6 = maxDay >= 5 ? 6 : 5;

  const teacherMap = new Map<string, ID>();
  const classMap = new Map<string, ID>();
  const subjectMap = new Map<string, ID>();
  const roomMap = new Map<string, ID>();

  const teachers: Project["teachers"] = [];
  const classes: Project["classes"] = [];
  const subjects: Project["subjects"] = [];
  const rooms: Project["rooms"] = [];

  const getTeacher = (name: string): ID => {
    let id = teacherMap.get(name);
    if (!id) {
      id = teachers.length + 1;
      teacherMap.set(name, id);
      teachers.push({ id, name, blocked: [] });
    }
    return id;
  };
  const getClass = (grade: number, num: number): ID => {
    const key = `${grade}-${num}`;
    let id = classMap.get(key);
    if (!id) {
      id = classes.length + 1;
      classMap.set(key, id);
      classes.push({ id, grade, number: num, blocked: [] });
    }
    return id;
  };
  const getSubject = (name: string): ID => {
    let id = subjectMap.get(name);
    if (!id) {
      id = subjects.length + 1;
      subjectMap.set(name, id);
      subjects.push({ id, short: name.slice(0, 4), official: name, blocked: [] });
    }
    return id;
  };
  const getRoom = (name: string): ID => {
    let id = roomMap.get(name);
    if (!id) {
      id = rooms.length + 1;
      roomMap.set(name, id);
      rooms.push({ id, name, blocked: [] });
    }
    return id;
  };

  const assignments: Assignment[] = [];
  const lessons: Lesson[] = [];
  const assignLookup = new Map<string, Assignment>();

  for (const r of rows) {
    const clId = getClass(r.grade, r.classNum);
    const tcId = getTeacher(r.teacher);
    const sbId = getSubject(r.subject);
    const rmId = r.room ? getRoom(r.room) : undefined;
    const slot: Slot = r.day * maxPeriod + r.period;

    const aKey = `${clId}:${sbId}:${tcId}:${rmId ?? 0}`;
    let a = assignLookup.get(aKey);
    if (!a) {
      a = {
        id: assignments.length + 1,
        parts: [{ subject: sbId, teachers: [tcId], classes: [clId], rooms: rmId ? [rmId] : [] }],
        hours: 0,
        blocks: [],
      };
      assignLookup.set(aKey, a);
      assignments.push(a);
    }
    a.hours += 1;
    a.blocks.push(1);
    lessons.push({
      id: lessons.length + 1,
      assignment: a.id,
      duration: 1,
      slot,
      pinned: false,
    });
  }

  classes.sort((a, b) => a.grade - b.grade || a.number - b.number);
  const year = new Date().getFullYear();
  return {
    schemaVersion: 1,
    revision: 1,
    effectiveFrom: `${year}-03-02`,
    school: {
      name: schoolName,
      year,
      semester: 1,
      start: `${year}-03-02`,
      end: `${year}-07-20`,
      days,
      maxPeriods: maxPeriod,
      lunchAfter: 4,
      periods: Array.from({ length: maxPeriod }, (_, i) => ({
        start: `${String(9 + i).padStart(2, "0")}:00`,
        end: `${String(9 + i).padStart(2, "0")}:50`,
      })),
      holidays: [],
    },
    teachers,
    classes,
    subjects,
    rooms,
    assignments,
    lessons,
    changes: [],
  };
}

/** Lazy-loaded ExcelJS reader for NEIS or flat timetable .xlsx files. */
export async function importXlsxBuffer(buffer: ArrayBuffer, schoolName?: string): Promise<Project> {
  const mod = await import("exceljs");
  const { Workbook } = (mod as unknown as { default?: typeof mod }).default ?? mod;
  const wb = new Workbook();
  await wb.xlsx.load(buffer);
  const sheet = wb.worksheets[0];
  if (!sheet) throw new Error("Empty workbook");

  const lines: string[] = [];
  sheet.eachRow((row) => {
    const vals = (row.values as unknown[]).slice(1).map((v) => String(v ?? "").replace(/\r?\n/g, " ").trim());
    if (vals.some(Boolean)) lines.push(vals.join("\t"));
  });
  const rows = parseTabularText(lines.join("\n"));
  if (rows.length === 0) throw new Error("No recognizable timetable rows (학년/반/요일/교시/과목/교사)");
  return buildProjectFromRows(rows, schoolName ?? sheet.name);
}
