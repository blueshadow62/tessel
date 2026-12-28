import { LIMITS } from "./limits";
import "./tokens.css";
import "./style.css";
import type { ID, ISODate, Project } from "./model";
import { formatDate, formatSlot, getAvailableLocales, getLocale, getLocaleDir, setLocale, t } from "./i18n";
import {
  applyWindowsExeUpdate,
  initShell,
  openBinaryFile,
  openExternalUrl,
  openTextFile,
  printCurrentView,
  saveBinaryFile,
  saveTextFile,
} from "./shell";
import { AppState, createSampleProject } from "./state";
import { Occupancy } from "./engine/occupancy";
import { findSwapChains, type SwapChain } from "./engine/swap";
import { precheckProject } from "./engine/precheck";
import {
  addDays,
  formatChangeNotice,
  getMondayOfWeek,
  getUnresolvedAbsences,
  isoFromDate,
  recommendSubstitutes,
  resolveWeek,
  type DailyCellState,
  type ResolvedCell,
} from "./engine/daily";
import { computeStats } from "./engine/stats";
import { buildProjectFromRows, importXlsxBuffer, parseTabularText } from "./export/import";
import {
  buildChangeFormXlsx,
  buildPaidSettlementXlsx,
  buildTimetableXlsx,
  fillNeisTemplate,
} from "./export/xlsx";
import { renderChangedNoticePng } from "./export/png";
import { buildHandoverBundle, parseHandoverBundle, THEMES, type HandoverBundle, type Theme, type ViewMode } from "./export/handover";
import { buildAnonymizedContext, maskPromptPII, unmaskTextPII } from "./ai/anonymize";
import {
  detectCliInstalled,
  invokeAiProvider,
  isAiProviderReady,
  launchTerminalCommand,
  loadAiSettings,
  saveAiSettings,
  type AiProviderId,
} from "./ai/providers";
import { applyAiProposal, buildAiSystemPrompt, parseAndValidateAiReply, type ParsedAiReply } from "./ai/actions";
import {
  checkGithubUpdate,
  CURRENT_VERSION,
  fetchRecentReleases,
  getSavedUpdateRepo,
  isTrustedReleaseUrl,
  parseSha256Sums,
  setSavedUpdateRepo,
  type ReleaseEntry,
  type UpdateInfo,
} from "./updater";

type Tab = "setup" | "schedule" | "changes" | "reports" | "settings";
type Panel = "inspector" | "ai";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = (tag: string, text = "", className = ""): HTMLElement => {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (className) n.className = className;
  return n;
};
const fact = (label: string, value: string | number) => [el("dt", label), el("dd", String(value))];

const state = new AppState(createSampleProject());
const aiSettings = loadAiSettings();

let tab: Tab = "changes";
let panel: Panel = "inspector";
let viewMode: ViewMode = "class";
let currentMonday: ISODate = getMondayOfWeek(isoFromDate(new Date()));
let searchQuery = "";
let selectedRowId: ID | null = 1;
let selectedSlot: number | null = 0;
let activeChains: SwapChain[] = [];
let statusMsg = "";
let pendingUpdate: UpdateInfo | null = null;
let updateCheckedAt: Date | null = null;
let releases: ReleaseEntry[] | "loading" | "failed" = "loading";
const selectedMeetingTeachers = new Set<ID>();

function say(msg: string): void {
  statusMsg = msg;
  $("message").textContent = msg;
}

function slotLabel(slot: number): string {
  return formatSlot(slot, state.project.school.maxPeriods);
}

function weekLabel(): string {
  if (tab === "schedule") return t("grid.base");
  const end = addDays(currentMonday, state.project.school.days - 1);
  return `${currentMonday} ~ ${end}`;
}

function renderLiveBar(): void {
  const p = state.project;
  const now = new Date();
  const clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const dayIdx = now.getDay() >= 1 && now.getDay() <= p.school.days ? now.getDay() - 1 : 0;
  let periodIdx = p.school.periods.findIndex((b) => clock < b.end);
  if (periodIdx < 0) periodIdx = 2; // fallback example when outside school hours
  const bell = p.school.periods[periodIdx] ?? { start: "11:10", end: "12:00" };
  $("live-now").textContent = t("status.livePeriod", { period: periodIdx + 1, time: `${bell.start}~${bell.end}` });

  const slot = dayIdx * p.school.maxPeriods + periodIdx;
  const occ = new Occupancy(p);
  const freeTc = p.teachers.filter((tc) => occ.isTeacherFree(tc.id, slot)).map((tc) => tc.name);
  const freeRm = p.rooms.filter((rm) => occ.isRoomFree(rm.id, slot)).map((rm) => rm.name);
  const brief = (arr: string[]) => (arr.length <= LIMITS.briefNames ? arr.join(", ") || "-" : `${arr.slice(0, LIMITS.briefNames).join(", ")} 외 ${arr.length - LIMITS.briefNames}`);
  $("live-teachers").textContent = t("status.freeTeachers", { list: brief(freeTc) });
  $("live-rooms").textContent = t("status.freeRooms", { list: brief(freeRm) });
}

/** Render the 1,050-cell sticky timetable grid for Class, Teacher, or Room views. */
function renderGrid(): void {
  const p = state.project;
  const days = p.school.days;
  const maxP = p.school.maxPeriods;
  const totalSlots = days * maxP;
  const isWeek = tab === "changes";
  const resolved = isWeek ? resolveWeek(p, currentMonday) : null;
  const assignMap = new Map(p.assignments.map((a) => [a.id, a]));
  const classMap = new Map(p.classes.map((c) => [c.id, `${c.grade}-${c.number}`]));

  const rows: { id: ID; label: string }[] =
    viewMode === "class"
      ? p.classes.map((c) => ({ id: c.id, label: `${c.grade}-${c.number}` }))
      : viewMode === "teacher"
        ? p.teachers.map((tc) => ({ id: tc.id, label: tc.name }))
        : p.rooms.map((rm) => ({ id: rm.id, label: rm.name }));

  // Build quick lookup: `${rowId}:${slot}` -> display info
  interface DisplayCell {
    lessonId: ID | null;
    line1: string;
    line2: string;
    state: DailyCellState;
    resolved?: ResolvedCell;
  }
  const cellLookup = new Map<string, DisplayCell>();

  if (isWeek && resolved) {
    for (const rc of resolved.values()) {
      const day = Math.round((new Date(rc.date).getTime() - new Date(currentMonday).getTime()) / 86_400_000);
      if (day < 0 || day >= days) continue;
      const slot = day * maxP + rc.period;
      const parts = rc.activeParts ?? (rc.state === "slashed" ? rc.baseParts : null);
      if (!parts) continue;
      const sum = Occupancy.partsSummary(parts, p);
      if (viewMode === "class") {
        cellLookup.set(`${rc.classId}:${slot}`, { lessonId: rc.lessonId, line1: sum.subject, line2: sum.teacher, state: rc.state, resolved: rc });
      } else if (viewMode === "teacher") {
        const clLabel = classMap.get(rc.classId) ?? "";
        for (const tid of new Set(parts.flatMap((x) => x.teachers))) {
          cellLookup.set(`${tid}:${slot}`, { lessonId: rc.lessonId, line1: sum.subject, line2: clLabel, state: rc.state, resolved: rc });
        }
      } else {
        const clLabel = classMap.get(rc.classId) ?? "";
        for (const rid of new Set(parts.flatMap((x) => x.rooms))) {
          cellLookup.set(`${rid}:${slot}`, { lessonId: rc.lessonId, line1: sum.subject, line2: clLabel, state: rc.state, resolved: rc });
        }
      }
    }
  } else {
    for (const l of p.lessons) {
      if (l.slot === null) continue;
      const a = assignMap.get(l.assignment);
      if (!a) continue;
      const sum = Occupancy.partsSummary(a.parts, p);
      for (let off = 0; off < l.duration; off++) {
        const slot = l.slot + off;
        if (viewMode === "class") {
          for (const cid of new Set(a.parts.flatMap((x) => x.classes))) {
            cellLookup.set(`${cid}:${slot}`, { lessonId: l.id, line1: sum.subject, line2: sum.teacher, state: "normal" });
          }
        } else if (viewMode === "teacher") {
          const clLabel = a.parts[0]?.classes.map((id) => classMap.get(id) ?? "").join(",") ?? "";
          for (const tid of new Set(a.parts.flatMap((x) => x.teachers))) {
            cellLookup.set(`${tid}:${slot}`, { lessonId: l.id, line1: sum.subject, line2: clLabel, state: "normal" });
          }
        } else {
          const clLabel = a.parts[0]?.classes.map((id) => classMap.get(id) ?? "").join(",") ?? "";
          for (const rid of new Set(a.parts.flatMap((x) => x.rooms))) {
            cellLookup.set(`${rid}:${slot}`, { lessonId: l.id, line1: sum.subject, line2: clLabel, state: "normal" });
          }
        }
      }
    }
  }

  const swapBySlot = new Map<number, SwapChain>();
  for (const ch of activeChains) swapBySlot.set(ch.targetSlot, ch);

  const table = document.createElement("table");
  table.className = "timetable";
  table.setAttribute("role", "grid");

  const thead = table.createTHead();
  const rDay = thead.insertRow();
  const rPer = thead.insertRow();
  const corner = el("th", t(`grid.${viewMode}`), "corner") as HTMLTableCellElement;
  corner.rowSpan = 2;
  rDay.append(corner);

  for (let d = 0; d < days; d++) {
    const dt = addDays(currentMonday, d);
    const label = isWeek ? `${t(`day.${d}`)} ${dt.slice(5)}` : t(`day.${d}`);
    const th = el("th", label) as HTMLTableCellElement;
    th.colSpan = maxP;
    rDay.append(th);
    for (let per = 0; per < maxP; per++) {
      rPer.append(el("th", String(per + 1)));
    }
  }

  const tbody = table.createTBody();
  const q = searchQuery.trim().toLowerCase();

  for (const row of rows) {
    const tr = tbody.insertRow();
    const th = el("th", row.label);
    if (row.id === selectedRowId) th.classList.add("on");
    tr.append(th);

    for (let slot = 0; slot < totalSlots; slot++) {
      const td = tr.insertCell();
      td.dataset.row = String(row.id);
      td.dataset.slot = String(slot);
      td.draggable = true;
      const cell = cellLookup.get(`${row.id}:${slot}`);
      const isSelected = row.id === selectedRowId && slot === selectedSlot;
      if (isSelected) td.setAttribute("aria-selected", "true");

      const swap = row.id === selectedRowId ? swapBySlot.get(slot) : undefined;
      if (swap) {
        td.className = "cell-swap";
        td.append(el("small", swap.ways === 1 ? t("cell.move") : t("cell.ways", { n: swap.ways })));
      } else if (cell && cell.state !== "normal") {
        td.className = `cell-${cell.state}`;
        if (cell.state === "paid") td.append(el("small", t("cell.paidMakeup")));
        if (cell.state === "unpaid") td.append(el("small", t("cell.unpaidMakeup")));
      }

      if (cell) {
        td.append(el("b", cell.line1), el("span", cell.line2));
        if (q && !`${row.label} ${cell.line1} ${cell.line2}`.toLowerCase().includes(q)) {
          td.classList.add("dim");
        }
      } else if (q && !row.label.toLowerCase().includes(q)) {
        td.classList.add("dim");
      }
    }
  }

  // Event delegation for click & drag-and-drop
  table.addEventListener("click", (ev) => {
    const td = (ev.target as Element).closest<HTMLElement>("td[data-row]");
    if (!td) return;
    const rId = Number(td.dataset.row);
    const slot = Number(td.dataset.slot);
    // If clicking a highlighted swap target on the same row, execute swap!
    const swap = rId === selectedRowId ? swapBySlot.get(slot) : undefined;
    if (swap) {
      executeSwap(swap);
      return;
    }
    selectCell(rId, slot);
  });

  table.addEventListener("dragstart", (ev) => {
    const td = (ev.target as Element).closest<HTMLElement>("td[data-row]");
    if (!td) return;
    ev.dataTransfer?.setData("text/plain", `${td.dataset.row}:${td.dataset.slot}`);
    selectCell(Number(td.dataset.row), Number(td.dataset.slot));
  });

  table.addEventListener("dragover", (ev) => {
    const td = (ev.target as Element).closest<HTMLElement>("td[data-row]");
    if (!td) return;
    ev.preventDefault();
    td.classList.add("drag-over");
  });

  table.addEventListener("dragleave", (ev) => {
    const td = (ev.target as Element).closest<HTMLElement>("td[data-row]");
    td?.classList.remove("drag-over");
  });

  table.addEventListener("drop", (ev) => {
    ev.preventDefault();
    const td = (ev.target as Element).closest<HTMLElement>("td[data-row]");
    if (!td) return;
    td.classList.remove("drag-over");
    const targetRow = Number(td.dataset.row);
    const targetSlot = Number(td.dataset.slot);
    if (targetRow === selectedRowId) {
      const swap = activeChains.find((c) => c.targetSlot === targetSlot);
      if (swap) executeSwap(swap);
      else say("충돌이 있어 해당 교시로 바로 옮길 수 없습니다.");
    }
  });

  $("grid").replaceChildren(table);
  $("grid-title").textContent = weekLabel();
  renderUnresolvedTray();
  renderInspector();
}

function getSelectedLessonId(): ID | null {
  if (selectedRowId === null || selectedSlot === null) return null;
  const p = state.project;
  const assignMap = new Map(p.assignments.map((a) => [a.id, a]));
  for (const l of p.lessons) {
    if (l.slot === null) continue;
    if (selectedSlot < l.slot || selectedSlot >= l.slot + l.duration) continue;
    const a = assignMap.get(l.assignment);
    if (!a) continue;
    if (viewMode === "class" && a.parts.some((x) => x.classes.includes(selectedRowId!))) return l.id;
    if (viewMode === "teacher" && a.parts.some((x) => x.teachers.includes(selectedRowId!))) return l.id;
    if (viewMode === "room" && a.parts.some((x) => x.rooms.includes(selectedRowId!))) return l.id;
  }
  return null;
}

function selectCell(rowId: ID | null, slot: number | null): void {
  selectedRowId = rowId;
  selectedSlot = slot;
  const lessonId = getSelectedLessonId();
  activeChains = lessonId !== null ? findSwapChains(state.project, lessonId, 5, 25) : [];
  renderGrid();
}

function executeSwap(chain: SwapChain): void {
  if (tab === "schedule") {
    state.applyBaseSwap(chain.steps, `swap-${chain.ways}`);
    say(`${chain.ways}자 교환을 기본 시간표에 적용했습니다. (Ctrl+Z로 되돌리기 가능)`);
  } else {
    // Weekly swap recorded as Change (base timetable untouched!)
    const p = state.project;
    const maxP = p.school.maxPeriods;
    const assignMap = new Map(p.assignments.map((a) => [a.id, a]));
    const before = chain.steps.map((s) => {
      const l = p.lessons.find((x) => x.id === s.lessonId)!;
      const a = assignMap.get(l.assignment)!;
      return {
        date: addDays(currentMonday, Math.floor(s.fromSlot / maxP)),
        period: s.fromSlot % maxP,
        lesson: l.id,
        offset: 0,
        parts: a.parts,
      };
    });
    const after = chain.steps.map((s) => {
      const l = p.lessons.find((x) => x.id === s.lessonId)!;
      const a = assignMap.get(l.assignment)!;
      return {
        date: addDays(currentMonday, Math.floor(s.toSlot / maxP)),
        period: s.toSlot % maxP,
        lesson: l.id,
        offset: 0,
        parts: a.parts,
      };
    });
    const ch = state.addChange({ type: "swap", before, after, reason: `${chain.ways}자 주간 교환` });
    const notice = formatChangeNotice(state.project, ch, getLocale());
    say(`적용 완료 · ${notice}`);
  }
  activeChains = [];
  refreshAll();
}

function renderUnresolvedTray(): void {
  const bar = $("unresolved-bar");
  const list = getUnresolvedAbsences(state.project);
  if (tab !== "changes" || list.length === 0) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  bar.replaceChildren(el("strong", t("tray.unresolved", { n: list.length })));
  for (const item of list) {
    const pill = el("span", `${item.date.slice(5)} ${item.period + 1}교시 ${item.className} ${item.subject}(${item.teacher})`, "tray-pill");
    bar.append(pill);
  }
}

function renderInspector(): void {
  const box = $("panel-inspector");
  if (selectedRowId === null || selectedSlot === null) {
    box.replaceChildren(el("p", t("inspect.emptyHint")));
    return;
  }

  const p = state.project;
  const maxP = p.school.maxPeriods;
  const lessonId = getSelectedLessonId();
  const day = Math.floor(selectedSlot / maxP);
  const period = selectedSlot % maxP;
  const date = addDays(currentMonday, day);
  const nodes: HTMLElement[] = [el("h2", `${slotLabel(selectedSlot)} (${date.slice(5)})`)];

  if (lessonId === null) {
    nodes.push(el("p", t("inspect.freeSlot")));
    box.replaceChildren(...nodes);
    return;
  }

  const lesson = p.lessons.find((l) => l.id === lessonId)!;
  const assign = p.assignments.find((a) => a.id === lesson.assignment)!;
  const sum = Occupancy.partsSummary(assign.parts, p);

  const dl = el("dl", "", "facts");
  dl.append(...fact("과목", sum.subject), ...fact("교사", sum.teacher));
  if (sum.room) dl.append(...fact("특별실", sum.room));
  nodes.push(dl);

  // Weekly actions: Move to Next Week, Cancel (Slashed), Paid/Unpaid Makeup
  if (tab === "changes") {
    const actBox = el("div", "", "inspector-actions");
    const btnNext = el("button", t("btn.moveNextWeek")) as HTMLButtonElement;
    btnNext.onclick = () => {
      const nextDate = addDays(date, 7);
      const ch = state.addChange({
        type: "swap",
        before: [{ date, period, lesson: lesson.id, offset: 0, parts: assign.parts }],
        after: [{ date: nextDate, period, lesson: lesson.id, offset: 0, parts: assign.parts }],
        reason: "다음 주로 넘기기",
      });
      say(`다음 주(${nextDate})로 넘겼습니다 · ${formatChangeNotice(state.project, ch, getLocale())}`);
      refreshAll();
    };
    const btnCancel = el("button", t("btn.cancelLesson")) as HTMLButtonElement;
    btnCancel.onclick = () => {
      state.addChange({
        type: "cancel",
        before: [{ date, period, lesson: lesson.id, offset: 0, parts: assign.parts }],
        after: [],
        reason: "결강 처리",
      });
      say("결강(빗금 사선) 처리되었습니다.");
      refreshAll();
    };
    actBox.append(btnNext, btnCancel);
    nodes.push(actBox);

    // Equity-sorted substitute recommendations
    const subs = recommendSubstitutes(p, date, period, assign.parts[0]?.subject).slice(0, LIMITS.substitutesShown);
    nodes.push(el("h3", t("inspect.subTitle")));
    const ul = el("ul", "", "sub-list");
    for (const s of subs) {
      const li = el("li", "", "sub-row");
      const label = el("span", `${s.teacherName} (${s.makeupCount} · ${s.weekHours}h)`, "sub-name");
      const bPaid = el("button", t("btn.paidShort"), "orange btn-sm") as HTMLButtonElement;
      bPaid.onclick = () => {
        const ch = state.addChange({
          type: "makeup",
          paid: true,
          before: [{ date, period, lesson: lesson.id, offset: 0, parts: assign.parts }],
          after: [{ date, period, lesson: lesson.id, offset: 0, parts: [{ ...assign.parts[0]!, teachers: [s.teacherId] }] }],
          reason: "유급 보강",
        });
        say(formatChangeNotice(state.project, ch, getLocale()));
        refreshAll();
      };
      const bUnpaid = el("button", t("btn.unpaidShort"), "btn-sm") as HTMLButtonElement;
      bUnpaid.onclick = () => {
        const ch = state.addChange({
          type: "makeup",
          paid: false,
          before: [{ date, period, lesson: lesson.id, offset: 0, parts: assign.parts }],
          after: [{ date, period, lesson: lesson.id, offset: 0, parts: [{ ...assign.parts[0]!, teachers: [s.teacherId] }] }],
          reason: "무급 보강",
        });
        say(formatChangeNotice(state.project, ch, getLocale()));
        refreshAll();
      };
      const btnWrap = el("div", "", "sub-actions");
      btnWrap.append(bPaid, bUnpaid);
      li.append(label, btnWrap);
      ul.append(li);
    }
    nodes.push(ul);
  }

  // 2..5 way swap chain candidates
  if (activeChains.length > 0) {
    nodes.push(el("h3", t("inspect.swapTitle", { n: activeChains.length })));
    const ul = el("ul", "", "swaps");
    for (const ch of activeChains.slice(0, LIMITS.swapChainsShown)) {
      const btn = el("button") as HTMLButtonElement;
      btn.type = "button";
      btn.append(
        el("small", ch.ways === 1 ? t("cell.move") : t("cell.ways", { n: ch.ways })),
        el("span", slotLabel(ch.targetSlot)),
      );
      btn.onclick = () => executeSwap(ch);
      const li = el("li");
      li.append(btn);
      ul.append(li);
    }
    nodes.push(ul);
  }

  box.replaceChildren(...nodes);
}

function renderSetupAndReports(): void {
  const p = state.project;
  $("setup-counts").replaceChildren(
    ...fact("학교명", p.school.name),
    ...fact("학급 수", p.classes.length),
    ...fact("교사 수", p.teachers.length),
    ...fact("과목 수", p.subjects.length),
    ...fact("특별실 수", p.rooms.length),
    ...fact("배정 수업", p.lessons.length),
  );
  $("setup-bells").replaceChildren(...p.school.periods.flatMap((b, i) => fact(`${i + 1}교시`, `${b.start} ~ ${b.end}`)));

  // Meeting intersection teacher chips
  const chips = $("meeting-teachers");
  chips.replaceChildren();
  for (const tc of p.teachers) {
    const b = el("button", tc.name, selectedMeetingTeachers.has(tc.id) ? "chip on" : "chip") as HTMLButtonElement;
    b.type = "button";
    b.onclick = () => {
      if (selectedMeetingTeachers.has(tc.id)) selectedMeetingTeachers.delete(tc.id);
      else selectedMeetingTeachers.add(tc.id);
      renderSetupAndReports();
    };
    chips.append(b);
  }
  const resBox = $("meeting-result");
  if (selectedMeetingTeachers.size === 0) {
    resBox.textContent = t("setup.meetingEmpty");
  } else {
    const occ = new Occupancy(p);
    const freeSlots = occ.findCommonFreeSlots([...selectedMeetingTeachers]);
    resBox.textContent =
      freeSlots.length > 0
        ? t("setup.meetingFound", { n: freeSlots.length, slots: freeSlots.slice(0, LIMITS.meetingSlotsShown).map(slotLabel).join(", ") })
        : t("setup.meetingNone");
  }

  // Reports & stats
  const stats = computeStats(p);
  $("report-counts").replaceChildren(
    ...fact("유급 보강", stats.totalPaidMakeups),
    ...fact("무급 보강", stats.totalUnpaidMakeups),
    ...fact("결강(미보강 포함)", stats.totalCancellations),
    ...fact("교환/이동", stats.totalSwaps),
  );

  const tbl = document.createElement("table");
  tbl.className = "mini-table";
  const hdr = tbl.createTHead().insertRow();
  ["교사", "기본시수", "유급보강", "무급보강", "결강"].forEach((h, idx) => hdr.append(el("th", h, idx > 0 ? "num" : "")));
  const tb = tbl.createTBody();
  for (const st of [...stats.byTeacher.values()].sort((a, b) => b.paidMakeups + b.unpaidMakeups - (a.paidMakeups + a.unpaidMakeups)).slice(0, LIMITS.teacherStatsShown)) {
    const tr = tb.insertRow();
    [st.name, String(st.baseWeeklyHours), String(st.paidMakeups), String(st.unpaidMakeups), String(st.cancellations)].forEach((v, idx) =>
      tr.append(el("td", v, idx > 0 ? "num" : "")),
    );
  }
  $("teacher-stats-table").replaceChildren(tbl);

  // Recent change log with 1-click notice copy & reverse
  const logBox = $("change-log-list");
  logBox.replaceChildren();
  for (const ch of [...p.changes].reverse().slice(0, LIMITS.recentChangesShown)) {
    const row = el("div", "", "notice-box log-row");
    const text = formatChangeNotice(p, ch, getLocale());
    row.append(el("span", text));
    const btns = el("div", "", "actions");
    const copyBtn = el("button", t("btn.copyNotice")) as HTMLButtonElement;
    copyBtn.onclick = async () => {
      await navigator.clipboard.writeText(text);
      say("안내문을 클립보드에 복사했습니다!");
    };
    const revBtn = el("button", t("btn.cancel")) as HTMLButtonElement;
    revBtn.onclick = () => {
      state.reverseChange(ch.id);
      say("변경 기록을 취소했습니다.");
      refreshAll();
    };
    btns.append(copyBtn, revBtn);
    row.append(btns);
    logBox.append(row);
  }
}

function renderAiGate(): void {
  const id = aiSettings.activeProvider;
  const ready = isAiProviderReady(aiSettings, id);
  $<HTMLSelectElement>("ai-active-select").value = id;
  $("ai-gate").hidden = ready;
  $("ai-status").hidden = !ready;
  $("ai-status").textContent = `✓ ${t("ai.connected", { provider: aiSettings.providers[id].label })}`;
  $<HTMLTextAreaElement>("ai-input").disabled = !ready;
  $<HTMLButtonElement>("ai-send").disabled = !ready;
}

function setAiConnected(id: AiProviderId, connected: boolean): void {
  aiSettings.connected[id] = connected;
  renderAiGate();
}

async function detectAiCli(id: AiProviderId): Promise<string> {
  const r = await detectCliInstalled(aiSettings.providers[id]);
  setAiConnected(id, r.installed);
  return r.installed ? `OK: ${r.detail}` : `N/A (${r.detail})`;
}

function detectAllAiClis(): void {
  for (const cfg of Object.values(aiSettings.providers)) {
    if (cfg.mode === "cli") void detectAiCli(cfg.id).catch(() => setAiConnected(cfg.id, false));
  }
}

function renderUpdateInfo(): void {
  const checked = updateCheckedAt
    ? new Intl.DateTimeFormat(getLocale(), { dateStyle: "medium", timeStyle: "short" }).format(updateCheckedAt)
    : t("update.never");
  $("update-facts").replaceChildren(...fact(t("update.current"), `v${CURRENT_VERSION}`), ...fact(t("update.lastChecked"), checked));

  const history = $("update-history");
  if (typeof releases === "string" || releases.length === 0) {
    const key = releases === "loading" ? "update.loading" : releases === "failed" ? "update.historyError" : "update.historyEmpty";
    history.replaceChildren(el("p", t(key)));
    return;
  }
  history.replaceChildren(
    ...releases.map((r) => {
      const item = el("article", "", "notice-box release");
      const head = el("div", "", "release-head");
      head.append(el("h4", `v${r.version}`));
      if (r.publishedAt) head.append(el("time", formatDate(isoFromDate(new Date(r.publishedAt)))));
      item.append(head);
      if (r.title.replace(/^v/, "") !== r.version) item.append(el("strong", r.title));
      // Notes are untrusted Markdown: shown as plain text with the common marks removed.
      if (r.notes) item.append(el("p", r.notes.replace(/^#+\s*|\*\*|`/gm, "")));
      return item;
    }),
  );
}

async function loadReleaseHistory(): Promise<void> {
  const repo = getSavedUpdateRepo();
  releases = "loading";
  renderUpdateInfo();
  const list = await fetchRecentReleases(repo);
  if (repo !== getSavedUpdateRepo()) return; // a newer request for another repo is running
  releases = list ?? "failed";
  renderUpdateInfo();
}

function renderSettings(): void {
  renderUpdateInfo();
  const container = $("ai-provider-cards");
  container.replaceChildren();
  for (const id of ["claude", "codex", "gemini"] as AiProviderId[]) {
    const cfg = aiSettings.providers[id];
    const card = el("div", "", "ai-card");
    card.append(el("strong", cfg.label));

    const statusText = () => t(isAiProviderReady(aiSettings, id) ? "ai.connected" : "ai.notConnected", { provider: cfg.label });
    const statusLine = el("div", statusText(), "notice-box");
    // A changed connection setting makes the earlier detection or test result invalid.
    // The card is not re-rendered: that would swallow the button click that triggered this change event.
    const onConfigChange = async () => {
      saveAiSettings(aiSettings);
      setAiConnected(id, false);
      if (cfg.mode === "cli") await detectAiCli(id);
      statusLine.textContent = statusText();
    };
    const modeSel = document.createElement("select");
    modeSel.append(new Option("CLI 연동 (구독 사용)", "cli"), new Option("HTTP API 연동", "api"));
    modeSel.value = cfg.mode;
    modeSel.onchange = () => {
      cfg.mode = modeSel.value as "cli" | "api";
      void onConfigChange();
    };

    const cmdInput = document.createElement("input");
    cmdInput.type = "text";
    cmdInput.value = cfg.cliCommand;
    cmdInput.onchange = () => {
      cfg.cliCommand = cmdInput.value;
      void onConfigChange();
    };

    const keyInput = document.createElement("input");
    keyInput.type = "password";
    keyInput.placeholder = "API Key (로컬 전용 보관)";
    keyInput.value = cfg.apiKey;
    keyInput.onchange = () => {
      cfg.apiKey = keyInput.value;
      renderAiGate();
      statusLine.textContent = statusText();
    };

    const btns = el("div", "", "actions");
    const bDetect = el("button", t("btn.detect")) as HTMLButtonElement;
    bDetect.onclick = async () => {
      statusLine.textContent = await detectAiCli(id);
    };
    const bInstall = el("button", t("btn.cliInstall")) as HTMLButtonElement;
    bInstall.onclick = () => launchTerminalCommand(cfg.installCommand);
    const bLogin = el("button", t("btn.cliLogin")) as HTMLButtonElement;
    bLogin.onclick = () => launchTerminalCommand(cfg.loginCommand);
    const bTest = el("button", t("btn.testConn")) as HTMLButtonElement;
    bTest.onclick = async () => {
      statusLine.textContent = "테스트 중...";
      try {
        const out = await invokeAiProvider(cfg, 'Reply with {"message":"OK","actions":[]}');
        setAiConnected(id, true);
        statusLine.textContent = `연결 성공: ${out.slice(0, 80)}`;
      } catch (e) {
        setAiConnected(id, false);
        statusLine.textContent = `실패: ${(e as Error).message}`;
      }
    };
    btns.append(bDetect, bInstall, bLogin, bTest);

    const links = el("div", "", "ai-links");
    const lInstall = el("button", `${t("btn.installGuide")} ↗`, "link-btn") as HTMLButtonElement;
    lInstall.type = "button";
    lInstall.onclick = () => void openExternalUrl(cfg.installUrl);
    const lLogin = el("button", `${t("btn.loginGuide")} ↗`, "link-btn") as HTMLButtonElement;
    lLogin.type = "button";
    lLogin.onclick = () => void openExternalUrl(cfg.loginUrl);
    links.append(lInstall, lLogin);

    card.append(statusLine, modeSel, cmdInput, keyInput, btns, links);
    container.append(card);
  }
}

function initLangSelector(): void {
  const sel = $<HTMLSelectElement>("lang-select");
  sel.replaceChildren();
  for (const loc of getAvailableLocales()) {
    sel.append(new Option(loc.name, loc.code));
  }
  sel.value = getLocale();
  sel.onchange = () => {
    setLocale(sel.value);
    refreshAll();
  };
}

function applyTheme(saved: string | null): void {
  const theme = THEMES.find((x) => x === saved) ?? "light";
  document.documentElement.dataset.theme = theme;
  $<HTMLSelectElement>("theme-select").value = theme;
  try {
    localStorage.setItem("tessel.theme", theme);
  } catch {
    // ignore storage errors
  }
}

function initThemeSelector(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem("tessel.theme");
  } catch {
    // ignore storage errors
  }
  applyTheme(saved);
  const sel = $<HTMLSelectElement>("theme-select");
  sel.onchange = () => applyTheme(sel.value);
}

function showHandoverStatus(msg: string): void {
  $("handover-status").hidden = false;
  $("handover-status").textContent = msg;
}

function restorePreferences(pref: HandoverBundle["preferences"]): void {
  setLocale(pref.locale);
  applyTheme(pref.theme);
  viewMode = pref.viewMode;
  $<HTMLSelectElement>("view-mode").value = viewMode;
  currentMonday = pref.currentMonday;

  const providers = Object.values(aiSettings.providers);
  for (const cfg of providers) {
    const { mode, apiModel, apiKey } = pref.aiProviders[cfg.id];
    Object.assign(cfg, { mode, apiModel, apiKey: apiKey ?? cfg.apiKey });
  }
  saveAiSettings(aiSettings);
  detectAllAiClis();

  // These two can run programs on this PC, so a file from someone else must not change them silently.
  const commands = providers.filter((cfg) => pref.aiProviders[cfg.id].cliCommand !== cfg.cliCommand);
  const repoChanged = pref.updateRepo !== getSavedUpdateRepo();
  const risky = commands.map((cfg) => `${cfg.label}: ${pref.aiProviders[cfg.id].cliCommand}`);
  if (repoChanged) risky.push(`GitHub: ${pref.updateRepo}`);
  if (risky.length === 0 || !confirm(`${t("handover.confirmRisky")}\n\n${risky.join("\n")}`)) return;
  for (const cfg of commands) cfg.cliCommand = pref.aiProviders[cfg.id].cliCommand;
  saveAiSettings(aiSettings);
  detectAllAiClis();
  if (repoChanged) {
    setSavedUpdateRepo(pref.updateRepo);
    $<HTMLInputElement>("update-repo").value = getSavedUpdateRepo();
    void loadReleaseHistory();
  }
}

function renderI18n(): void {
  document.documentElement.lang = getLocale();
  document.documentElement.dir = getLocaleDir();
  document.title = t("app.fullName");
  for (const n of document.querySelectorAll<HTMLElement>("[data-t]")) n.textContent = t(n.dataset.t!);
  for (const n of document.querySelectorAll<HTMLElement>("[data-t-label]")) n.setAttribute("aria-label", t(n.dataset.tLabel!));
  for (const n of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-t-placeholder]")) {
    n.placeholder = t(n.dataset.tPlaceholder!);
  }
  $<HTMLSelectElement>("lang-select").value = getLocale();
  $("saved").textContent = state.dirty ? `${t("status.saved")}*` : `${t("status.saved")} ✓`;
}

function showTab(next: Tab): void {
  tab = next;
  for (const b of document.querySelectorAll<HTMLElement>("[data-tab]")) {
    if (b.dataset.tab === tab) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  const onGrid = tab === "schedule" || tab === "changes";
  $("view-grid").hidden = !onGrid;
  $("view-setup").hidden = tab !== "setup";
  $("view-reports").hidden = tab !== "reports";
  $("view-settings").hidden = tab !== "settings";
  $("week-nav").hidden = tab !== "changes";
  $("legend").hidden = tab !== "changes";
  $("btn-precheck").hidden = tab !== "schedule";
  $("btn-autosched").hidden = tab !== "schedule";
  refreshAll();
  if (tab === "settings" && (typeof releases === "string" || releases.length === 0)) void loadReleaseHistory();
}

function showPanel(next: Panel): void {
  panel = next;
  for (const b of document.querySelectorAll<HTMLElement>("[data-panel]")) {
    b.setAttribute("aria-pressed", String(b.dataset.panel === panel));
  }
  $("panel-inspector").hidden = panel !== "inspector";
  $("panel-ai").hidden = panel !== "ai";
  renderAiGate();
}

function setDrawerOpen(open: boolean): void {
  const d = $("drawer");
  d.hidden = !open;
  $("drawer-toggle").setAttribute("aria-expanded", String(open));
  $("drawer-backdrop").hidden = !open || window.innerWidth >= 1024;
}

function toggleDrawer(): void {
  setDrawerOpen($("drawer").hidden);
}

function refreshAll(): void {
  renderI18n();
  renderAiGate();
  renderLiveBar();
  if (tab === "schedule" || tab === "changes") renderGrid();
  if (tab === "setup" || tab === "reports") renderSetupAndReports();
  if (tab === "settings") renderSettings();
  if (statusMsg) $("message").textContent = statusMsg;
}

const actions: Record<string, () => Promise<void> | void> = {
  prevWeek: () => {
    currentMonday = addDays(currentMonday, -7);
    refreshAll();
  },
  thisWeek: () => {
    currentMonday = getMondayOfWeek(isoFromDate(new Date()));
    refreshAll();
  },
  nextWeek: () => {
    currentMonday = addDays(currentMonday, 7);
    refreshAll();
  },
  undo: () => {
    const lbl = state.undo();
    say(lbl ? `되돌리기 완료 (${lbl})` : "되돌릴 내역이 없습니다.");
    refreshAll();
  },
  redo: () => {
    const lbl = state.redo();
    say(lbl ? `다시 실행 완료 (${lbl})` : "다시 실행할 내역이 없습니다.");
    refreshAll();
  },
  precheck: () => {
    const f = precheckProject(state.project);
    const errs = f.filter((x) => x.level === "error").length;
    const warns = f.filter((x) => x.level === "warning").length;
    say(errs === 0 ? `사전 진단 통과 (경고 ${warns}건)` : `사전 진단 오류 ${errs}건: ${f[0]?.message}`);
  },
  autoSchedule: async () => {
    say("Web Worker에서 자동 편성 중...");
    const worker = new Worker(new URL("./engine/worker.ts", import.meta.url), { type: "module" });
    const rev = state.project.revision;
    try {
      const res = await new Promise<{ complete: boolean; placedCount: number; totalCount: number; elapsedMs: number; lessons: { id: ID; slot: number | null }[] }>((resolve, reject) => {
        worker.onmessage = (ev) => {
          if (ev.data.type === "schedule-result") resolve(ev.data.result);
        };
        worker.onerror = (ev) => reject(new Error(ev.message));
        worker.postMessage({ type: "schedule", project: state.project, budgetMs: 2500, revision: rev });
      });
      if (state.project.revision !== rev) return;
      state.commit("auto-schedule", (p) => {
        const m = new Map(res.lessons.map((l) => [l.id, l.slot]));
        for (const l of p.lessons) l.slot = m.get(l.id) ?? null;
      });
      say(`자동 편성 완료: ${res.placedCount}/${res.totalCount}교시 (${res.elapsedMs}ms)`);
      refreshAll();
    } finally {
      worker.terminate();
    }
  },
  saveJson: async () => {
    const path = await saveTextFile(`${state.project.school.name}_시간표.json`, JSON.stringify(state.project, null, 2));
    if (path) {
      state.dirty = false;
      say(`저장 완료: ${path}`);
      refreshAll();
    }
  },
  openJson: async () => {
    const file = await openTextFile("json");
    if (!file) return;
    const parsed = JSON.parse(file.content.replace(/^\uFEFF/, "")) as Project;
    if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.lessons)) {
      say("차곡/Tessel 프로젝트 JSON 형식이 아닙니다.");
      return;
    }
    state.replaceProject(parsed);
    say(`열기 완료: ${file.path}`);
    refreshAll();
  },
  exportHandover: async () => {
    const includeApiKeys = $<HTMLInputElement>("handover-include-keys").checked;
    const bundle = buildHandoverBundle({
      project: state.project,
      handoverNote: $<HTMLTextAreaElement>("handover-note").value.trim(),
      includeApiKeys,
      preferences: {
        locale: getLocale(),
        theme: document.documentElement.dataset.theme as Theme,
        updateRepo: getSavedUpdateRepo(),
        viewMode,
        currentMonday,
        aiProviders: aiSettings.providers,
      },
    });
    const path = await saveTextFile(`${state.project.school.name}_인수인계.tessel-handover.json`, JSON.stringify(bundle, null, 2));
    if (!path) return;
    const msg = `인수인계 파일 저장 완료 (API 키 ${includeApiKeys ? "포함" : "제외"}): ${path}`;
    showHandoverStatus(msg);
    say(msg);
  },
  importHandover: async () => {
    const file = await openTextFile("json");
    if (!file) return;
    let bundle: HandoverBundle;
    try {
      bundle = parseHandoverBundle(file.content);
    } catch (err) {
      showHandoverStatus((err as Error).message);
      throw err;
    }
    state.replaceProject(bundle.project);
    selectedRowId = null;
    selectedSlot = null;
    activeChains = [];
    restorePreferences(bundle.preferences);
    renderInspector(); // the drawer stays visible on this tab; drop buttons bound to the old project
    const s = bundle.summary;
    const msg = `인수인계 가져오기 완료: ${s.schoolName} · 학급 ${s.classCount} · 교사 ${s.teacherCount} · 수업 ${s.lessonCount} · 변경 ${s.changeCount} · 미보강 결강 ${s.unresolvedAbsenceCount}`;
    showHandoverStatus(bundle.handoverNote ? `${msg}\n\n${bundle.handoverNote}` : msg);
    say(bundle.handoverNote ? `${msg} | ${bundle.handoverNote}` : msg);
    refreshAll();
  },
  importXlsx: async () => {
    const file = await openBinaryFile("xlsx");
    if (!file) return;
    const proj = await importXlsxBuffer(file.data);
    state.replaceProject(proj);
    say(`Excel 시간표 가져오기 완료 (${proj.classes.length}학급, ${proj.lessons.length}수업)`);
    showTab("changes");
  },
  importPaste: () => {
    const txt = ($("paste-box") as HTMLTextAreaElement).value;
    const rows = parseTabularText(txt);
    if (rows.length === 0) {
      say("인식 가능한 표(학년/반/요일/교시/과목/교사)가 없습니다.");
      return;
    }
    const proj = buildProjectFromRows(rows);
    state.replaceProject(proj);
    say(`붙여넣기 가져오기 완료 (${rows.length}건)`);
    showTab("changes");
  },
  exportXlsx: async () => {
    const buf = await buildTimetableXlsx(state.project, tab === "changes" ? currentMonday : undefined);
    const path = await saveBinaryFile(`${state.project.school.name}_시간표.xlsx`, buf, "xlsx");
    if (path) say(`Excel 저장 완료: ${path}`);
  },
  exportForm: async () => {
    const buf = await buildChangeFormXlsx(state.project, state.project.changes);
    const path = await saveBinaryFile(`수업변경신청서_${currentMonday}.xlsx`, buf, "xlsx");
    if (path) say(`수업변경 신청서 저장 완료: ${path}`);
  },
  exportSettlement: async () => {
    const ym = currentMonday.slice(0, 7);
    const buf = await buildPaidSettlementXlsx(state.project, ym);
    const path = await saveBinaryFile(`유급보강정산표_${ym}.xlsx`, buf, "xlsx");
    if (path) say(`월말 정산표 저장 완료: ${path}`);
  },
  exportNeis: async () => {
    const tpl = await openBinaryFile("xlsx");
    const buf = await fillNeisTemplate(state.project, tpl?.data ?? null);
    const path = await saveBinaryFile(`NEIS_기초시간표_${state.project.school.year}.xlsx`, buf, "xlsx");
    if (path) say(`NEIS 일괄파일 저장 완료: ${path}`);
  },
  exportChangedPng: async () => {
    const buf = await renderChangedNoticePng(state.project, weekLabel(), getLocale());
    const path = await saveBinaryFile(`주간수업변경_${currentMonday}.png`, buf, "png");
    if (path) say(`변경 안내 이미지 저장 완료: ${path}`);
  },
  print: () => printCurrentView(),
  checkUpdate: async () => {
    const input = $("update-repo") as HTMLInputElement;
    const slug = (input.value.trim() || getSavedUpdateRepo()).trim();
    input.value = slug;
    setSavedUpdateRepo(slug);
    void loadReleaseHistory();
    const box = $("update-status");
    const applyBtn = $("btn-settings-apply-update");
    applyBtn.hidden = true;
    box.textContent = "GitHub Releases 확인 중...";
    const info = await checkGithubUpdate(slug);
    if (!info) {
      box.textContent = `확인 불가 (오프라인 또는 릴리스 없음) · 현재 v${CURRENT_VERSION}`;
      return;
    }
    updateCheckedAt = new Date();
    renderUpdateInfo();
    if (info.hasUpdate) {
      pendingUpdate = info;
      showUpdateBanner(info);
      applyBtn.hidden = false;
      box.textContent = `새 버전 v${info.latestVersion} 출시!`;
    } else {
      pendingUpdate = null;
      $("update-banner").hidden = true;
      box.textContent = `최신 버전입니다 (v${CURRENT_VERSION})`;
    }
  },
  applyUpdate: async () => {
    if (!pendingUpdate) return;
    const info = pendingUpdate;
    if (!isTrustedReleaseUrl(info.downloadUrl)) {
      say("신뢰할 수 없는 다운로드 주소여서 업데이트를 중단했습니다.");
      return;
    }
    const statusBox = $("update-status");
    const setProgress = (msg: string) => {
      say(msg);
      statusBox.textContent = msg;
    };
    if (!info.sha256Url || !isTrustedReleaseUrl(info.sha256Url)) {
      setProgress("SHA-256 체크섬 파일이 없어 릴리스 페이지를 엽니다.");
      await openExternalUrl(info.releasePageUrl);
      return;
    }
    setProgress(`v${info.latestVersion} SHA-256 체크섬 확인 중...`);
    let expectedHash: string | null = null;
    try {
      const res = await fetch(info.sha256Url);
      if (res.ok) expectedHash = parseSha256Sums(await res.text(), info.assetName);
    } catch {
      expectedHash = null;
    }
    if (!expectedHash) {
      setProgress("SHA-256 체크섬 검증 정보를 읽을 수 없어 업데이트를 중단했습니다.");
      return;
    }
    const res = await applyWindowsExeUpdate(info.downloadUrl, expectedHash, info.latestVersion, setProgress);
    setProgress(res.message);
  },
  openReleases: () => openExternalUrl(`https://github.com/${getSavedUpdateRepo()}/releases`),
  openAiSettings: () => {
    if (!$("drawer-backdrop").hidden) setDrawerOpen(false); // the overlay drawer would cover the settings
    showTab("settings");
    $("ai-provider-cards").scrollIntoView({ block: "center" });
    $("ai-provider-cards").focus({ preventScroll: true });
  },
  dismissUpdate: () => {
    $("update-banner").hidden = true;
  },
};

function showUpdateBanner(info: UpdateInfo): void {
  $("update-banner-title").textContent = `새 버전 v${info.latestVersion} 출시 (현재 v${CURRENT_VERSION})`;
  $("update-banner-notes").textContent = info.releaseNotes
    ? info.releaseNotes.split(/\r?\n/)[0]!.slice(0, 100)
    : "SHA-256 무결성 검증 후 자동으로 교체·재실행됩니다.";
  $("update-banner").hidden = false;
}

async function runStartupUpdateCheck(): Promise<void> {
  const repo = getSavedUpdateRepo();
  ($("update-repo") as HTMLInputElement).value = repo;
  const info = await checkGithubUpdate(repo);
  if (!info) return;
  updateCheckedAt = new Date();
  renderUpdateInfo();
  if (info.hasUpdate) {
    pendingUpdate = info;
    showUpdateBanner(info);
    $("btn-settings-apply-update").hidden = false;
    $("update-status").textContent = `새 버전 v${info.latestVersion} 사용 가능`;
  }
}

/** Preview card for validated AI actions; the button applies all mutating ones as a single undo unit. */
function buildAiActionCard(reply: ParsedAiReply): HTMLElement {
  const card = el("div", "", "ai-actions");
  const list = el("ul");
  list.append(...reply.previews.map((text) => el("li", text)));
  card.append(el("strong", t("ai.previewTitle")), list);
  if (reply.actions.every((a) => a.action === "find_free_teachers")) return card;

  const btn = el("button", t("ai.apply"), "primary btn-sm") as HTMLButtonElement;
  btn.type = "button";
  const result = el("p");
  result.setAttribute("role", "status");
  btn.onclick = () => {
    let msg: string;
    try {
      msg = t("ai.applyDone", { n: applyAiProposal(state, reply) });
      btn.disabled = true;
      btn.textContent = `✓ ${t("ai.applied")}`;
      activeChains = []; // computed from the timetable before this change
    } catch {
      msg = t("ai.stale");
    }
    result.textContent = msg;
    say(msg);
    refreshAll();
  };
  card.append(btn, result);
  return card;
}

$("ai-active-select").addEventListener("change", (ev) => {
  aiSettings.activeProvider = (ev.target as HTMLSelectElement).value as AiProviderId;
  saveAiSettings(aiSettings);
  renderAiGate();
});

// AI Chat form submission (with PII anonymization + engine validation preview)
$("ai-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const input = $("ai-input") as HTMLTextAreaElement;
  const userText = input.value.trim();
  if (!userText) return;
  input.value = "";

  const feed = $("ai-messages");
  feed.append(el("div", userText, "ai-msg user"));

  const cfg = aiSettings.providers[aiSettings.activeProvider];
  const ctx = buildAnonymizedContext(state.project);
  const fullPrompt = `${buildAiSystemPrompt(ctx.summary)}\nUser: ${maskPromptPII(userText, ctx)}`;

  const pending = el("div", `${cfg.label} 응답 대기 중...`, "ai-msg bot");
  feed.append(pending);
  try {
    const raw = unmaskTextPII(await invokeAiProvider(cfg, fullPrompt), ctx);
    const parsed = parseAndValidateAiReply(raw, state.project);
    pending.textContent = parsed.message || (parsed.actions.length > 0 ? "" : raw);
    if (parsed.validationErrors.length > 0) {
      pending.textContent += `\n(검증 경고: ${parsed.validationErrors.join(", ")})`;
    }
    if (parsed.actions.length > 0) pending.append(buildAiActionCard(parsed));
  } catch (err) {
    pending.textContent = `오류: ${(err as Error).message}\n(설정 탭에서 CLI 설치·로그인 또는 API 키를 확인하세요.)`;
  }
});

$("view-mode").addEventListener("change", (ev) => {
  viewMode = (ev.target as HTMLSelectElement).value as ViewMode;
  selectedRowId = null;
  selectedSlot = null;
  activeChains = [];
  renderGrid();
});

$("grid-search").addEventListener("input", (ev) => {
  searchQuery = (ev.target as HTMLInputElement).value;
  renderGrid();
});

document.addEventListener("click", async (ev) => {
  const btn = (ev.target as Element).closest<HTMLElement>("button");
  if (!btn) return;
  const { tab: nextTab, panel: nextPanel, action } = btn.dataset;
  if (nextTab) showTab(nextTab as Tab);
  else if (nextPanel) showPanel(nextPanel as Panel);
  else if (btn.id === "drawer-toggle") toggleDrawer();
  else if (action && actions[action]) {
    try {
      await actions[action]();
    } catch (err) {
      say(`오류: ${(err as { message?: string })?.message ?? String(err)}`);
    }
  }
});

document.addEventListener("keydown", (ev) => {
  if (ev.ctrlKey && ev.shiftKey && ev.code === "KeyA") {
    ev.preventDefault();
    toggleDrawer();
  } else if (ev.ctrlKey && !ev.shiftKey && ev.code === "KeyZ") {
    ev.preventDefault();
    actions.undo?.();
  } else if (ev.ctrlKey && !ev.shiftKey && ev.code === "KeyY") {
    ev.preventDefault();
    actions.redo?.();
  } else if (ev.ctrlKey && ev.code === "KeyF") {
    ev.preventDefault();
    ($("grid-search") as HTMLInputElement).focus();
  }
});

$("drawer-backdrop").addEventListener("click", () => setDrawerOpen(false));

initShell();
initLangSelector();
initThemeSelector();
showPanel("inspector");
setDrawerOpen(false);
showTab("changes");
setInterval(renderLiveBar, 30_000);
detectAllAiClis();
void runStartupUpdateCheck();
