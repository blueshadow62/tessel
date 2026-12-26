import type { Project } from "../model";
import { validateProject } from "./validate";

export interface PrecheckFinding {
  level: "error" | "warning";
  message: string;
}

/**
 * Fast (<50ms) feasibility pre-check before running auto-scheduling:
 * catches impossible hour totals, blocked-slot overloads, and invalid pinned slots.
 */
export function precheckProject(project: Project): PrecheckFinding[] {
  const findings: PrecheckFinding[] = [];
  const slotCount = project.school.days * project.school.maxPeriods;

  // 1) Existing hard validation errors on pinned/placed lessons & refs
  for (const issue of validateProject(project)) {
    findings.push({ level: "error", message: issue.message });
  }

  // 2) Capacity checks for teachers, classes, and rooms
  const tcHours = new Map<number, number>();
  const clHours = new Map<number, number>();
  const rmHours = new Map<number, number>();

  for (const a of project.assignments) {
    for (const id of new Set(a.parts.flatMap((p) => p.teachers))) {
      tcHours.set(id, (tcHours.get(id) ?? 0) + a.hours);
    }
    for (const id of new Set(a.parts.flatMap((p) => p.classes))) {
      clHours.set(id, (clHours.get(id) ?? 0) + a.hours);
    }
    for (const id of new Set(a.parts.flatMap((p) => p.rooms))) {
      rmHours.set(id, (rmHours.get(id) ?? 0) + a.hours);
    }
  }

  for (const tc of project.teachers) {
    const req = tcHours.get(tc.id) ?? 0;
    const avail = slotCount - new Set(tc.blocked).size;
    if (req > avail) {
      findings.push({ level: "error", message: `교사 ${tc.name}: 배정 시수(${req}) > 가능 시간(${avail})` });
    } else if (avail > 0 && req / avail > 0.92) {
      findings.push({ level: "warning", message: `교사 ${tc.name}: 배정 밀도 높음 (${req}/${avail})` });
    }
  }

  for (const cl of project.classes) {
    const req = clHours.get(cl.id) ?? 0;
    const avail = slotCount - new Set(cl.blocked).size;
    if (req > avail) {
      findings.push({ level: "error", message: `학반 ${cl.grade}-${cl.number}: 배정 시수(${req}) > 가능 시간(${avail})` });
    }
  }

  for (const rm of project.rooms) {
    const req = rmHours.get(rm.id) ?? 0;
    const avail = slotCount - new Set(rm.blocked).size;
    if (req > avail) {
      findings.push({ level: "error", message: `특별실 ${rm.name}: 배정 시수(${req}) > 가능 시간(${avail})` });
    }
  }

  return findings;
}
