import type { ISODate, Project } from "../model";
import type { AiProviderConfig, AiProviderId } from "../ai/providers";
import { getMondayOfWeek, getUnresolvedAbsences } from "../engine/daily";
import { validateProject } from "../engine/validate";
import { CURRENT_VERSION } from "../updater";

export const THEMES = ["light", "dark", "invert"] as const;
export type Theme = (typeof THEMES)[number];
export const VIEW_MODES = ["class", "teacher", "room"] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

export type HandoverProvider = Omit<AiProviderConfig, "apiKey"> & { apiKey?: string };

export interface HandoverPreferences {
  locale: string;
  theme: Theme;
  updateRepo: string;
  viewMode: ViewMode;
  currentMonday: ISODate;
  aiProviders: Record<AiProviderId, HandoverProvider>;
}

export interface HandoverBundle {
  format: "tessel-handover";
  schemaVersion: 1;
  appVersion: string;
  exportedAt: string;
  handoverNote: string;
  summary: {
    schoolName: string;
    classCount: number;
    teacherCount: number;
    lessonCount: number;
    changeCount: number;
    unresolvedAbsenceCount: number;
  };
  project: Project;
  preferences: HandoverPreferences;
}

function summarize(p: Project): HandoverBundle["summary"] {
  return {
    schoolName: p.school.name,
    classCount: p.classes.length,
    teacherCount: p.teachers.length,
    lessonCount: p.lessons.length,
    changeCount: p.changes.length,
    unresolvedAbsenceCount: getUnresolvedAbsences(p).length,
  };
}

export function buildHandoverBundle(input: {
  project: Project;
  preferences: HandoverPreferences;
  handoverNote?: string;
  includeApiKeys?: boolean;
}): HandoverBundle {
  const { project, handoverNote = "", includeApiKeys = false } = input;
  const preferences = structuredClone(input.preferences);
  if (includeApiKeys !== true) {
    for (const cfg of Object.values(preferences.aiProviders)) delete cfg.apiKey;
  }
  return {
    format: "tessel-handover",
    schemaVersion: 1,
    appVersion: CURRENT_VERSION,
    exportedAt: new Date().toISOString(),
    handoverNote,
    summary: summarize(project),
    project: structuredClone(project),
    preferences,
  };
}

const isText = (...values: unknown[]) => values.every((v) => typeof v === "string");

function isValidProject(p: Project): boolean {
  const { school } = p;
  return (
    p.schemaVersion === 1 &&
    [p.teachers, p.classes, p.subjects, p.rooms, p.assignments, p.lessons, p.changes, school.periods, school.holidays].every(Array.isArray) &&
    isText(school.name) &&
    (school.days === 5 || school.days === 6) &&
    Number.isInteger(school.maxPeriods) &&
    school.maxPeriods > 0
  );
}

function isValidPreferences(f: HandoverPreferences): boolean {
  return (
    isText(f.locale, f.updateRepo, f.currentMonday) &&
    THEMES.includes(f.theme) &&
    VIEW_MODES.includes(f.viewMode) &&
    getMondayOfWeek(f.currentMonday) === f.currentMonday &&
    (["claude", "codex", "gemini"] as const).every((id) => {
      const c = f.aiProviders[id];
      return (c.mode === "cli" || c.mode === "api") && isText(c.cliCommand, c.apiModel, c.apiKey ?? "");
    })
  );
}

/** Parse untrusted file text; throws before any app state is touched. */
export function parseHandoverBundle(text: string): HandoverBundle {
  try {
    const b = JSON.parse(text.replace(/^\uFEFF/, "")) as HandoverBundle;
    if (
      b.format === "tessel-handover" &&
      b.schemaVersion === 1 &&
      isText(b.appVersion, b.exportedAt, b.handoverNote) &&
      isValidProject(b.project) &&
      isValidPreferences(b.preferences)
    ) {
      // Throws on malformed nested records; ordinary timetable conflicts are allowed through.
      validateProject(b.project);
      return { ...b, summary: summarize(b.project) };
    }
  } catch {
    // broken JSON or missing nested fields: same message as below
  }
  throw new Error("차곡/Tessel 인수인계 파일 형식이 아니거나 내용이 손상되었습니다.");
}
