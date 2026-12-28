import { describe, it, expect } from "vitest";
import { LIMITS } from "../src/limits";
import { AppState, createSampleProject } from "../src/state";
import { Occupancy } from "../src/engine/occupancy";
import { validateProject } from "../src/engine/validate";
import { findSwapChains } from "../src/engine/swap";
import { precheckProject } from "../src/engine/precheck";
import { autoSchedule } from "../src/engine/schedule";
import {
  addDays,
  formatChangeNotice,
  getMondayOfWeek,
  getUnresolvedAbsences,
  isoFromDate,
  recommendSubstitutes,
  resolveWeek,
} from "../src/engine/daily";
import { computeStats } from "../src/engine/stats";
import { buildProjectFromRows, parseTabularText } from "../src/export/import";
import { buildChangeFormXlsx, buildPaidSettlementXlsx, fillNeisTemplate } from "../src/export/xlsx";
import { buildAnonymizedContext, maskPromptPII, unmaskTextPII } from "../src/ai/anonymize";
import { compareSemver } from "../src/updater";

describe("Core Engine: Occupancy, Validation, 2-5 way Swaps, Common Free Slots", () => {
  it("validates the 30-class sample project with zero conflicts", () => {
    const project = createSampleProject();
    expect(project.classes.length).toBe(30);
    expect(project.teachers.length).toBe(72);
    expect(validateProject(project)).toEqual([]);
    expect(precheckProject(project).filter((f) => f.level === "error")).toEqual([]);
  });

  it("finds 1..5 way swap chains that pass independent validation when applied", () => {
    const state = new AppState(createSampleProject());
    const targetLesson = state.project.lessons[10]!;
    const chains = findSwapChains(state.project, targetLesson.id, 5);
    expect(chains.length).toBeGreaterThan(0);

    const swap2 = chains.find((c) => c.ways === 2) ?? chains[0]!;
    state.applyBaseSwap(swap2.steps, "test-swap");
    expect(validateProject(state.project)).toEqual([]);
    expect(state.canUndo).toBe(true);

    state.undo();
    expect(state.project.lessons.find((l) => l.id === targetLesson.id)?.slot).toBe(targetLesson.slot);
  });

  it("finds common free slots for multiple teachers (meeting finder)", () => {
    const project = createSampleProject();
    const occ = new Occupancy(project);
    const common = occ.findCommonFreeSlots([1, 2, 3]);
    expect(common.length).toBeGreaterThan(0);
    for (const s of common) {
      expect(occ.isTeacherFree(1, s)).toBe(true);
      expect(occ.isTeacherFree(2, s)).toBe(true);
      expect(occ.isTeacherFree(3, s)).toBe(true);
    }
  });
});

describe("Weekly Changes: Paid/Unpaid Makeup, Slashed Cells, Next Week Move, Stats", () => {
  it("preserves base timetable, resolves paid/unpaid/slashed states, and computes equity stats", () => {
    const project = createSampleProject();
    const mon = getMondayOfWeek(isoFromDate(new Date()));
    const week = resolveWeek(project, mon);

    expect(week.get(`1:${mon}:0`)?.state).toBe("paid");
    expect(week.get(`2:${mon}:1`)?.state).toBe("unpaid");
    expect(week.get(`3:${mon}:2`)?.state).toBe("slashed");

    const unresolved = getUnresolvedAbsences(project);
    expect(unresolved.length).toBe(1);

    const stats = computeStats(project);
    expect(stats.totalPaidMakeups).toBe(1);
    expect(stats.totalUnpaidMakeups).toBe(1);
    expect(stats.totalCancellations).toBe(1);

    const subs = recommendSubstitutes(project, mon, 2, 1);
    expect(subs.length).toBeGreaterThan(0);

    const notice = formatChangeNotice(project, project.changes[0]!, "ko");
    expect(notice).toContain("유급 보강");
  });

  it("supports moving a lesson to next week as a single Change transaction", () => {
    const state = new AppState(createSampleProject());
    const mon = getMondayOfWeek(isoFromDate(new Date()));
    const nextMon = addDays(mon, 7);
    const l = state.project.lessons[5]!;
    const a = state.project.assignments.find((x) => x.id === l.assignment)!;

    state.addChange({
      type: "swap",
      before: [{ date: mon, period: 5, lesson: l.id, offset: 0, parts: a.parts }],
      after: [{ date: nextMon, period: 6, lesson: l.id, offset: 0, parts: a.parts }],
      reason: "다음 주로 넘기기",
    });

    const clId = a.parts[0]!.classes[0]!;
    const thisWeek = resolveWeek(state.project, mon);
    const nextWeek = resolveWeek(state.project, nextMon);
    expect(thisWeek.get(`${clId}:${mon}:5`)?.state).toBe("slashed");
    expect(nextWeek.get(`${clId}:${nextMon}:6`)?.state).toBe("changed");
  });
});

describe("Auto-Scheduler (M3) & Importers/Exporters (M1/M5) & AI Privacy (M6)", () => {
  it("auto-schedules a realistic 6-class timetable cleanly and passes validateProject", () => {
    const rows = parseTabularText([
      "학년\t반\t요일\t교시\t과목명\t교사명",
      "1\t1\t월\t1\t국어\t김민준",
      "1\t1\t월\t2\t수학\t이서연",
      "1\t1\t화\t1\t영어\t박도윤",
      "1\t2\t월\t1\t수학\t이서연",
      "1\t2\t월\t2\t영어\t박도윤",
      "1\t2\t화\t1\t국어\t김민준",
    ].join("\n"));
    const proj = buildProjectFromRows(rows, "테스트중");
    const res = autoSchedule(proj, 1000);
    expect(res.complete).toBe(true);
    expect(res.placedCount).toBe(6);
    for (const item of res.lessons) {
      const l = proj.lessons.find((x) => x.id === item.id)!;
      l.slot = item.slot;
    }
    expect(validateProject(proj)).toEqual([]);
  });

  it("generates Excel change form, monthly paid settlement, and NEIS workbook", async () => {
    const proj = createSampleProject();
    const formBuf = await buildChangeFormXlsx(proj, proj.changes, "김민준");
    const settleBuf = await buildPaidSettlementXlsx(proj, proj.changes[0]!.before[0]!.date.slice(0, 7));
    const neisBuf = await fillNeisTemplate(proj, null);
    expect(formBuf.byteLength).toBeGreaterThan(2000);
    expect(settleBuf.byteLength).toBeGreaterThan(2000);
    expect(neisBuf.byteLength).toBeGreaterThan(5000);
  }, 30_000);

  it("anonymizes teacher real names before AI prompts and restores them locally", () => {
    const proj = createSampleProject();
    const ctx = buildAnonymizedContext(proj);
    const tc0 = proj.teachers[0]!.name;
    const masked = maskPromptPII(`${tc0} 선생님 화요일 배정금지`, ctx);
    expect(masked).not.toContain(tc0);
    expect(masked).toContain("T01");
    expect(unmaskTextPII(masked, ctx)).toContain(tc0);
  });

  // 80 was the old cut-off; codes grow from two to three digits at 100.
  it.each([79, 80, 81, 99, 100, 101])("sends all %i teachers to the AI as codes only", (n) => {
    const proj = createSampleProject();
    proj.teachers = Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `김교사${String(i + 1).padStart(3, "0")}`, blocked: [] }));
    const ctx = buildAnonymizedContext(proj);
    const sent = JSON.parse(ctx.summary) as { teachers: { id: number; code: string }[] };
    expect(sent.teachers.map((tc) => tc.id)).toEqual(proj.teachers.map((tc) => tc.id));
    expect(new Set(sent.teachers.map((tc) => tc.code)).size).toBe(n);

    const names = proj.teachers.map((tc) => tc.name).join(", ");
    const masked = maskPromptPII(names, ctx);
    expect(ctx.summary + masked).not.toContain("김교사");
    expect(unmaskTextPII(masked, ctx)).toBe(names);
  });

  it.each([-1, 0, 1])("keeps undo history within its limit (%i from the limit)", (delta) => {
    const state = new AppState(createSampleProject());
    const edits = LIMITS.undoHistory + delta;
    for (let i = 0; i < edits; i++) state.commit("edit", () => {});
    let undone = 0;
    while (state.undo() !== null) undone++;
    expect(undone).toBe(Math.min(edits, LIMITS.undoHistory));
  });

  it("compares semver versions cleanly for GitHub updater", () => {
    expect(compareSemver("0.3.0", "0.2.0")).toBeGreaterThan(0);
    expect(compareSemver("0.2.0", "0.2.0")).toBe(0);
    expect(compareSemver("0.1.9", "0.2.0")).toBeLessThan(0);
  });
});
