import type { ID, ISODate, Project, Slot } from "../model";
import { formatSlot, t } from "../i18n";
import { appendChange, type AppState } from "../state";
import { Occupancy } from "../engine/occupancy";
import { addDays, dayOfWeek0, recommendSubstitutes } from "../engine/daily";
import { canDirectMoveOrSwap } from "../engine/swap";

export type AiAction =
  | { action: "set_blocked"; teacherId: ID; slots: Slot[] }
  | { action: "swap_lessons"; lessonA: ID; targetSlot: Slot }
  | { action: "assign_makeup"; lessonId: ID; date: ISODate; period: number; substituteTeacherId: ID; paid: boolean; reason: string }
  | { action: "find_free_teachers"; date: ISODate; period: number };

export interface ParsedAiReply {
  message: string;
  actions: AiAction[];
  /** Readable text for each action, same order as `actions`. */
  previews: string[];
  validationErrors: string[];
}

export function buildAiSystemPrompt(contextSummary: string): string {
  return [
    "You are the assistant inside Tessel (차곡), a school timetable desktop app.",
    "Respond ONLY with JSON in this schema: {\"message\": \"short reply\", \"actions\": [...]}",
    "Allowed actions:",
    "- {\"action\":\"set_blocked\",\"teacherId\":1,\"slots\":[0,1]}",
    "- {\"action\":\"swap_lessons\",\"lessonA\":12,\"targetSlot\":5}",
    "- {\"action\":\"assign_makeup\",\"lessonId\":12,\"date\":\"2026-03-16\",\"period\":1,\"substituteTeacherId\":2,\"paid\":true,\"reason\":\"...\"}",
    "- {\"action\":\"find_free_teachers\",\"date\":\"2026-03-16\",\"period\":1}",
    "Slots are 0-based: day * maxPeriods + period. set_blocked replaces the teacher's whole blocked list.",
    "Use anonymized teacher codes/IDs from context only.",
    `Context: ${contextSummary}`,
  ].join("\n");
}

/** Slot index of a real calendar date + period, or null when it is outside the timetable. */
function dateSlot(p: Project, date: ISODate, period: number): Slot | null {
  const { days, maxPeriods } = p.school;
  if (typeof date !== "string" || addDays(date, 0) !== date || dayOfWeek0(date) >= days) return null;
  if (!Number.isInteger(period) || period < 0 || period >= maxPeriods) return null;
  return dayOfWeek0(date) * maxPeriods + period;
}

/**
 * Apply one untrusted AI action to `p` and return its readable text.
 * Throws before touching `p` when the action is invalid.
 */
function applyAiAction(p: Project, act: AiAction): string {
  const { days, maxPeriods } = p.school;
  const slotText = (slot: Slot) => formatSlot(slot, maxPeriods);
  const lessonParts = (id: ID) => {
    const lesson = p.lessons.find((l) => l.id === id);
    return p.assignments.find((a) => a.id === lesson?.assignment)?.parts ?? [];
  };
  const lessonText = (id: ID) => {
    const parts = lessonParts(id);
    const sum = Occupancy.partsSummary(parts, p);
    const classIds = new Set(parts.flatMap((x) => x.classes));
    const classes = p.classes.filter((c) => classIds.has(c.id)).map((c) => `${c.grade}-${c.number}`);
    return `${classes.join(",")} ${sum.subject}(${sum.teacher})`;
  };

  switch (act.action) {
    case "set_blocked": {
      const teacher = p.teachers.find((tc) => tc.id === act.teacherId);
      if (!teacher) throw new Error("Invalid teacherId in set_blocked");
      const valid = Array.isArray(act.slots) && act.slots.every((s) => Number.isInteger(s) && s >= 0 && s < days * maxPeriods);
      if (!valid) throw new Error("Invalid slots in set_blocked");
      teacher.blocked = [...new Set(act.slots)].sort((a, b) => a - b);
      return t("ai.actBlocked", { teacher: teacher.name, slots: teacher.blocked.map(slotText).join(", ") || "-" });
    }
    case "swap_lessons": {
      const chain = Number.isInteger(act.targetSlot) ? canDirectMoveOrSwap(p, new Occupancy(p), act.lessonA, act.targetSlot) : null;
      if (!chain) throw new Error(`Swap conflict for lesson #${act.lessonA} -> slot ${act.targetSlot}`);
      for (const s of chain.steps) p.lessons.find((l) => l.id === s.lessonId)!.slot = s.toSlot;
      const moves = chain.steps.map((s) => `${lessonText(s.lessonId)} ${slotText(s.fromSlot)} → ${slotText(s.toSlot)}`);
      return t("ai.actSwap", { moves: moves.join(", ") });
    }
    case "assign_makeup": {
      const { date, period, substituteTeacherId } = act;
      const slot = dateSlot(p, date, period);
      const lesson = p.lessons.find((l) => l.id === act.lessonId);
      const offset = slot === null || !lesson || lesson.slot === null ? -1 : slot - lesson.slot;
      if (slot === null || !lesson || offset < 0 || offset >= lesson.duration) {
        throw new Error(`Lesson #${act.lessonId} is not at ${date} P${period + 1}`);
      }
      const sub = recommendSubstitutes(p, date, period).find((c) => c.teacherId === substituteTeacherId);
      if (!sub) throw new Error(`Teacher #${substituteTeacherId} is not free at ${date} P${period + 1}`);
      const parts = lessonParts(lesson.id);
      const paid = act.paid === true;
      const at = { date, period, lesson: lesson.id, offset };
      appendChange(p, {
        type: "makeup",
        paid,
        before: [{ ...at, parts }],
        after: [{ ...at, parts: [{ ...parts[0]!, teachers: [sub.teacherId] }] }],
        reason: typeof act.reason === "string" ? act.reason : "",
      });
      return t("ai.actMakeup", {
        when: `${date} ${slotText(slot)}`,
        lesson: lessonText(lesson.id),
        teacher: sub.teacherName,
        paid: t(paid ? "btn.paidShort" : "btn.unpaidShort"),
      });
    }
    case "find_free_teachers": {
      const slot = dateSlot(p, act.date, act.period);
      if (slot === null) throw new Error(`Invalid date or period in find_free_teachers`);
      const names = recommendSubstitutes(p, act.date, act.period).map((c) => c.teacherName);
      return t("ai.actFree", { when: `${act.date} ${slotText(slot)}`, n: names.length, names: names.join(", ") || "-" });
    }
    default:
      throw new Error("Unknown action");
  }
}

/** Commit every mutating action as one undo unit. Throws, committing nothing, if the result would differ from the preview. */
export function applyAiProposal(state: AppState, { actions, previews }: ParsedAiReply): number {
  const mutating = actions.flatMap((act, i) => (act.action === "find_free_teachers" ? [] : [{ act, preview: previews[i] }]));
  if (mutating.length === 0) return 0;
  state.commit("ai-apply", (p) => {
    for (const { act, preview } of mutating) {
      if (applyAiAction(p, act) !== preview) throw new Error("Project changed since the preview");
    }
  });
  return mutating.length;
}

/** Parse and validate AI action JSON against the real engine before previewing to the user. */
export function parseAndValidateAiReply(raw: string, project: Project): ParsedAiReply {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) {
    return { message: raw.trim(), actions: [], previews: [], validationErrors: [] };
  }
  let parsed: { message?: unknown; actions?: unknown };
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return { message: raw.trim(), actions: [], previews: [], validationErrors: ["JSON parse failed"] };
  }

  const message = typeof parsed.message === "string" ? parsed.message : "";
  const rawActions = Array.isArray(parsed.actions) ? (parsed.actions as AiAction[]) : [];
  const valid: AiAction[] = [];
  const errors: string[] = [];
  const previews: string[] = [];
  const draft = structuredClone(project); // each action is checked on top of the ones before it

  for (const act of rawActions) {
    if (!act || typeof act !== "object") continue;
    try {
      previews.push(applyAiAction(draft, act));
      valid.push(act);
    } catch (err) {
      errors.push((err as Error).message);
    }
  }

  return { message, actions: valid, previews, validationErrors: errors };
}
