import type { Project } from "../model";

export interface AnonymizedContext {
  idToName: Map<string, string>;
  nameToId: Map<string, string>;
  summary: string;
}

/**
 * Strip real teacher names before sending timetable context to external AI providers.
 * Replaces names with stable anonymous IDs (T01, T02...) and restores them locally.
 */
export function buildAnonymizedContext(project: Project): AnonymizedContext {
  const idToName = new Map<string, string>();
  const nameToId = new Map<string, string>();

  project.teachers.forEach((tc, idx) => {
    const code = `T${String(idx + 1).padStart(2, "0")}`;
    idToName.set(code, tc.name);
    nameToId.set(tc.name, code);
  });

  const summary = JSON.stringify({
    school: { name: "School", days: project.school.days, maxPeriods: project.school.maxPeriods },
    teacherCount: project.teachers.length,
    classCount: project.classes.length,
    subjects: project.subjects.map((s) => ({ id: s.id, short: s.short })),
    rooms: project.rooms.map((r) => ({ id: r.id, name: r.name })),
    teachers: project.teachers.slice(0, 80).map((tc) => ({
      id: tc.id,
      code: nameToId.get(tc.name),
      blocked: tc.blocked,
    })),
  });

  return { idToName, nameToId, summary };
}

export function maskPromptPII(prompt: string, ctx: AnonymizedContext): string {
  let masked = prompt;
  for (const [name, code] of ctx.nameToId.entries()) {
    if (name.length >= 2) masked = masked.split(name).join(code);
  }
  return masked;
}

export function unmaskTextPII(text: string, ctx: AnonymizedContext): string {
  let out = text;
  for (const [code, name] of ctx.idToName.entries()) {
    out = out.split(code).join(name);
  }
  return out;
}
