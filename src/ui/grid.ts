import { t } from "../i18n";

export const CLASSES = 30;
export const DAYS = 5;
export const PERIODS = 7;
export const SLOTS = DAYS * PERIODS;

export interface CellLesson {
  subject: string;
  teacher: string;
  room?: string;
}
const STATES = ["normal", "slashed", "paid", "unpaid", "changed"] as const;
export type CellState = (typeof STATES)[number];
export interface Cell {
  base: CellLesson | null; // 기본 시간표
  now: CellLesson | null; // 이번 주 실제 수업
  state: CellState;
  from?: number; // changed: 원래 있던 slot
}
export type GridMode = "base" | "week";
export type Swaps = Map<number, 2 | 3>; // cell index -> 교환에 참여하는 수업 수

export const className = (cell: number): string => {
  const row = Math.floor(cell / SLOTS);
  return `${Math.floor(row / 10) + 1}-${(row % 10) + 1}`;
};
export const slotLabel = (slot: number): string =>
  t("grid.slot", { day: t(`day.${Math.floor(slot / PERIODS)}`), period: (slot % PERIODS) + 1 });

export const BADGES: Partial<Record<CellState, string>> = {
  paid: "cell.paidMakeup",
  unpaid: "cell.unpaidMakeup",
};

/** 같은 학급 안에서 교사가 겹치지 않는 2자 교환 전부와 3자 순환 교환 일부를 찾는다. */
export function findSwaps(lessons: (CellLesson | null)[], cell: number, movable: (i: number) => boolean): Swaps {
  const found: Swaps = new Map();
  const mine = lessons[cell];
  if (!mine || !movable(cell)) return found;
  const row = cell - (cell % SLOTS);
  const free = (teacher: string, i: number): boolean => {
    for (let r = i % SLOTS; r < lessons.length; r += SLOTS) if (lessons[r]?.teacher === teacher) return false;
    return true;
  };
  const targets: number[] = [];
  for (let i = row; i < row + SLOTS; i++) {
    if (i !== cell && lessons[i] && movable(i) && free(mine.teacher, i)) targets.push(i);
  }
  for (const i of targets) if (free(lessons[i]!.teacher, cell)) found.set(i, 2);
  let left = 4; // 3자 후보는 많으므로 화면이 어지럽지 않을 만큼만 표시
  for (const i of targets) {
    if (left === 0) break;
    if (found.has(i)) continue;
    for (let j = row; j < row + SLOTS; j++) {
      const third = lessons[j];
      if (j === i || j === cell || !third || !movable(j)) continue;
      if (free(lessons[i]!.teacher, j) && free(third.teacher, cell)) {
        found.set(i, 3);
        left--;
        break;
      }
    }
  }
  return found;
}

/** 가상의 30학급 시간표. 교사와 특별실이 같은 교시에 겹치지 않는다. */
export function sampleCells(): Cell[] {
  const subjects = ["국어", "수학", "영어", "사회", "과학", "체육", "음악", "미술", "기가", "정보", "역사", "진로"];
  const rooms: Record<string, string> = { 과학: "과학실", 음악: "음악실", 미술: "미술실", 정보: "컴퓨터실" };
  const family = [..."김이박최정강조윤장임한오"];
  const given = ["민준", "서연", "도윤", "지우", "하은", "준서", "수아", "현우", "지민", "예린", "성훈", "은지", "태영", "소희", "재현", "미경", "동하", "유진"];
  const teacher = (id: number): string => family[id % 12]! + given[(id * 7 + Math.floor(id / 12)) % 18]!;

  const cells: Cell[] = [];
  for (let row = 0; row < CLASSES; row++) {
    const grade = Math.floor(row / 10);
    const k = row % 10;
    for (let slot = 0; slot < SLOTS; slot++) {
      const day = Math.floor(slot / PERIODS);
      const p = slot % PERIODS;
      // 7과 5는 12와 서로소: 한 교시에 학급별 과목이, 하루에 교시별 과목이 겹치지 않는다.
      const s = (7 * k + 5 * p + 3 * day + 4 * grade) % 12;
      const subject = subjects[s]!;
      const empty = p === 6 && (day === 2 || day === 4);
      const base: CellLesson | null = empty ? null : { subject, teacher: teacher(grade * 24 + s * 2 + (k < 5 ? 0 : 1)) };
      if (base && rooms[subject]) base.room = `${rooms[subject]}${grade + 1}`;
      cells.push({ base, now: base, state: "normal" });
    }
  }

  // 결근 교사의 월요일 수업: 유급 보강, 무급 보강, 아직 보강을 못 구한 수업
  const absent = cells[SLOTS + 1]!.base!.teacher;
  const cover: CellState[] = ["paid", "unpaid", "slashed"];
  let n = 0;
  cells.forEach((c, i) => {
    if (i % SLOTS >= PERIODS || c.base?.teacher !== absent) return;
    c.state = cover[n++ % cover.length]!;
    // 같은 학년·과목의 짝 교사는 이 교시에 항상 비어 있다.
    const mate = cells.find((x, j) => j < 10 * SLOTS && x.base?.subject === c.base!.subject && x.base.teacher !== absent)!;
    c.now = c.state === "slashed" ? null : { ...c.base, teacher: mate.base!.teacher };
  });

  // 빈 교시로 옮긴 수업: 원자리는 빗금, 새 자리는 이동 표시
  for (const [row, from, to] of [[4, 2, 20], [6, 10, 20]] as const) {
    const a = cells[row * SLOTS + from]!;
    if (a.state !== "normal") continue;
    Object.assign(cells[row * SLOTS + to]!, { now: a.base, state: "changed", from });
    Object.assign(a, { now: null, state: "slashed" });
  }

  // 맞교환한 수업
  for (const i of [3 * SLOTS + 4, 8 * SLOTS + 8]) {
    const two = [...findSwaps(cells.map((c) => c.now), i, (x) => cells[x]!.state === "normal")].find(([, ways]) => ways === 2);
    if (!two) continue;
    const a = cells[i]!;
    const b = cells[two[0]]!;
    Object.assign(a, { now: b.base, state: "changed", from: two[0] % SLOTS });
    Object.assign(b, { now: a.base, state: "changed", from: i % SLOTS });
  }
  return cells;
}

const isLesson = (v: unknown): v is CellLesson | null => {
  if (v === null) return true;
  if (typeof v !== "object") return false;
  const l = v as Partial<CellLesson>;
  return typeof l.subject === "string" && typeof l.teacher === "string" && (l.room === undefined || typeof l.room === "string");
};
export const isCells = (v: unknown): v is Cell[] =>
  Array.isArray(v) &&
  v.length === CLASSES * SLOTS &&
  v.every((c: Partial<Cell> | null) => {
    if (!c || !isLesson(c.base) || !isLesson(c.now) || !STATES.includes(c.state as CellState)) return false;
    return c.from === undefined || (Number.isInteger(c.from) && c.from >= 0 && c.from < SLOTS);
  });

export interface Grid {
  readonly cells: Cell[];
  readonly mode: GridMode;
  load(cells: Cell[]): void;
  setMode(mode: GridMode): void;
  /** 언어·날짜가 바뀌었을 때 모든 글자를 다시 쓴다. */
  relabel(dates: string[]): void;
  setNow(slot: number | null): void;
  select(cell: number | null, withSwaps?: boolean): void;
}

export function mountGrid(host: HTMLElement, initial: Cell[], onSelect: (cell: number | null, swaps: Swaps | null) => void): Grid {
  let cells = initial;
  let mode: GridMode = "week";
  let selected: number | null = null;
  let swaps: Swaps = new Map();
  let searched = false;

  const table = document.createElement("table");
  table.className = "timetable";
  table.setAttribute("role", "grid");
  const head = table.createTHead();
  const dayRow = head.insertRow();
  const periodRow = head.insertRow();
  const corner = document.createElement("th");
  corner.rowSpan = 2;
  corner.className = "corner";
  dayRow.append(corner);
  const dayHeads = Array.from({ length: DAYS }, () => {
    const th = document.createElement("th");
    th.colSpan = PERIODS;
    th.scope = "colgroup";
    dayRow.append(th);
    return th;
  });
  const slotHeads = Array.from({ length: SLOTS }, (_, slot) => {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = String((slot % PERIODS) + 1);
    periodRow.append(th);
    return th;
  });
  const body = table.createTBody();
  const rowHeads: HTMLTableCellElement[] = [];
  const tds: HTMLTableCellElement[] = [];
  for (let row = 0; row < CLASSES; row++) {
    const tr = body.insertRow();
    const th = document.createElement("th");
    th.scope = "row";
    th.textContent = className(row * SLOTS);
    tr.append(th);
    rowHeads.push(th);
    for (let slot = 0; slot < SLOTS; slot++) {
      const td = tr.insertCell();
      td.dataset.i = String(tds.length);
      td.tabIndex = -1;
      td.setAttribute("role", "gridcell");
      tds.push(td);
    }
  }
  tds[0]!.tabIndex = 0;

  const lessonAt = (i: number): CellLesson | null => (mode === "week" ? cells[i]!.now : cells[i]!.base);
  const stateAt = (i: number): CellState => (mode === "week" ? cells[i]!.state : "normal");

  function paint(i: number): void {
    const td = tds[i]!;
    const state = stateAt(i);
    const lesson = lessonAt(i) ?? (state === "slashed" ? cells[i]!.base : null);
    const ways = swaps.get(i);
    td.className = ways ? "cell-swap" : state === "normal" ? "" : `cell-${state}`;
    const badge = ways ? t("cell.ways", { n: ways }) : BADGES[state] ? t(BADGES[state]) : "";
    const parts: HTMLElement[] = [];
    const add = (tag: string, text: string): void => {
      const el = document.createElement(tag);
      el.textContent = text;
      parts.push(el);
    };
    if (badge) add("small", badge);
    if (lesson) {
      add("b", lesson.subject);
      add("span", lesson.teacher);
    }
    td.replaceChildren(...parts);
    // 빗금·모서리 표시는 글자가 아니므로 화면 낭독기에 따로 알린다.
    if (state === "slashed" || state === "changed") td.setAttribute("aria-description", t(`cell.${state}`));
    else td.removeAttribute("aria-description");
  }

  function mark(cell: number, on: boolean): void {
    const td = tds[cell]!;
    if (on) td.setAttribute("aria-selected", "true");
    else td.removeAttribute("aria-selected");
    rowHeads[Math.floor(cell / SLOTS)]!.classList.toggle("on", on);
    slotHeads[cell % SLOTS]!.classList.toggle("on", on);
  }

  function select(cell: number | null, withSwaps = false): void {
    const stale = swaps;
    searched = withSwaps;
    swaps =
      cell !== null && withSwaps
        ? findSwaps(cells.map((_, i) => lessonAt(i)), cell, (i) => stateAt(i) === "normal")
        : new Map();
    for (const i of new Set([...stale.keys(), ...swaps.keys()])) if (stale.get(i) !== swaps.get(i)) paint(i);
    if (cell !== selected) {
      if (selected !== null) mark(selected, false);
      if (cell !== null) {
        mark(cell, true);
        for (const td of table.querySelectorAll<HTMLElement>("td[tabindex='0']")) td.tabIndex = -1;
        tds[cell]!.tabIndex = 0;
      }
      selected = cell;
    }
    if (cell !== null) {
      tds[cell]!.focus({ preventScroll: true });
      tds[cell]!.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    onSelect(cell, searched ? swaps : null);
  }

  table.addEventListener("click", (ev) => {
    const td = (ev.target as Element).closest<HTMLElement>("td[data-i]");
    if (td) select(Number(td.dataset.i), true);
  });
  table.addEventListener("keydown", (ev) => {
    if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
    const td = (ev.target as Element).closest<HTMLElement>("td[data-i]");
    if (!td) return;
    const cell = Number(td.dataset.i);
    const row = Math.floor(cell / SLOTS);
    const slot = cell % SLOTS;
    if (ev.key === "ArrowLeft") select(slot > 0 ? cell - 1 : cell);
    else if (ev.key === "ArrowRight") select(slot < SLOTS - 1 ? cell + 1 : cell);
    else if (ev.key === "ArrowUp") select(row > 0 ? cell - SLOTS : cell);
    else if (ev.key === "ArrowDown") select(row < CLASSES - 1 ? cell + SLOTS : cell);
    else if (ev.key === "Enter") select(cell, true);
    else if (ev.key === "Escape") select(null);
    else return;
    ev.preventDefault();
  });

  const repaint = (): void => tds.forEach((_, i) => paint(i));
  host.replaceChildren(table);
  repaint();

  return {
    get cells() {
      return cells;
    },
    get mode() {
      return mode;
    },
    load(next) {
      select(null);
      cells = next;
      repaint();
    },
    setMode(next) {
      if (next === mode) return;
      select(null);
      mode = next;
      repaint();
    },
    relabel(dates) {
      corner.textContent = t("grid.class");
      dayHeads.forEach((th, d) => (th.textContent = dates[d] ?? t(`day.${d}`)));
      repaint();
      onSelect(selected, searched ? swaps : null);
    },
    setNow(slot) {
      slotHeads.forEach((th, s) => th.classList.toggle("now", s === slot));
    },
    select,
  };
}
