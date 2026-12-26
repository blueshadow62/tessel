import type { ID, ISODate, Project, Slot } from "../model";
import { Occupancy } from "../engine/occupancy";
import { recommendSubstitutes } from "../engine/daily";
import { canDirectMoveOrSwap } from "../engine/swap";

export type AiAction =
  | { action: "set_blocked"; teacherId: ID; slots: Slot[] }
  | { action: "swap_lessons"; lessonA: ID; targetSlot: Slot }
  | { action: "assign_makeup"; lessonId: ID; date: ISODate; period: number; substituteTeacherId: ID; paid: boolean; reason: string }
  | { action: "find_free_teachers"; date: ISODate; period: number };

export interface ParsedAiReply {
  message: string;
  actions: AiAction[];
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
    "Use anonymized teacher codes/IDs from context only.",
    `Context: ${contextSummary}`,
  ].join("\n");
}

/** Parse and validate AI action JSON against the real engine before previewing to the user. */
export function parseAndValidateAiReply(raw: string, project: Project): ParsedAiReply {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) {
    return { message: raw.trim(), actions: [], validationErrors: [] };
  }
  let parsed: { message?: unknown; actions?: unknown };
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return { message: raw.trim(), actions: [], validationErrors: ["JSON parse failed"] };
  }

  const message = typeof parsed.message === "string" ? parsed.message : "";
  const rawActions = Array.isArray(parsed.actions) ? (parsed.actions as AiAction[]) : [];
  const valid: AiAction[] = [];
  const errors: string[] = [];
  const occ = new Occupancy(project);

  for (const act of rawActions) {
    if (!act || typeof act !== "object") continue;
    if (act.action === "set_blocked") {
      if (project.teachers.some((tc) => tc.id === act.teacherId) && Array.isArray(act.slots)) {
        valid.push(act);
      } else errors.push(`Invalid teacherId in set_blocked`);
    } else if (act.action === "swap_lessons") {
      const chain = canDirectMoveOrSwap(project, occ, act.lessonA, act.targetSlot);
      if (chain) valid.push(act);
      else errors.push(`Swap conflict for lesson #${act.lessonA} -> slot ${act.targetSlot}`);
    } else if (act.action === "assign_makeup") {
      const cands = recommendSubstitutes(project, act.date, act.period);
      if (cands.some((c) => c.teacherId === act.substituteTeacherId)) {
        valid.push(act);
      } else errors.push(`Teacher #${act.substituteTeacherId} is not free at ${act.date} P${act.period + 1}`);
    } else if (act.action === "find_free_teachers") {
      valid.push(act);
    }
  }

  return { message, actions: valid, validationErrors: errors };
}
