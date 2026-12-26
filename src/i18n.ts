export type LocaleCode = string;
type Dict = Record<string, string>;

const RTL_LOCALES = new Set(["ar", "he", "fa", "ur"]);

const modules = import.meta.glob<{ default: Dict }>("./locales/*.json", { eager: true });
const locales: Record<string, Dict> = {};
for (const [path, mod] of Object.entries(modules)) {
  const code = path.split("/").pop()!.replace(/\.json$/, "");
  locales[code] = mod.default ?? (mod as unknown as Dict);
}

const PREFERRED_ORDER = ["ko", "en", "ja", "zh-Hans", "zh-Hant", "es", "fr", "de", "pt", "it", "ru", "pl", "tr", "vi", "th", "id", "hi", "ar"];
const STORAGE_KEY = "tessel.locale";

function detectInitialLocale(): LocaleCode {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (saved && locales[saved]) return saved;
  } catch {
    // ignore storage errors
  }
  return "ko";
}

let currentLocale: LocaleCode = detectInitialLocale();

export function setLocale(code: LocaleCode): void {
  if (!locales[code]) return;
  currentLocale = code;
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, code);
  } catch {
    // ignore
  }
}

export function getLocale(): LocaleCode {
  return currentLocale;
}

export function getLocaleDir(code: LocaleCode = currentLocale): "ltr" | "rtl" {
  return RTL_LOCALES.has(code) ? "rtl" : "ltr";
}

export function getAvailableLocales(): { code: string; name: string }[] {
  const codes = Object.keys(locales).sort((a, b) => {
    const ia = PREFERRED_ORDER.indexOf(a);
    const ib = PREFERRED_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
  return codes.map((code) => ({
    code,
    name: locales[code]?.["meta.nativeName"] ?? code,
  }));
}

export function registerLocale(code: string, dict: Dict): void {
  locales[code] = dict;
}

export function t(key: string, params?: Record<string, string | number>): string {
  const raw = locales[currentLocale]?.[key] ?? locales.en?.[key] ?? key;
  if (!params) return raw;
  return raw.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? `{${k}}`));
}

/** Weekday + period label for a 0-based timetable slot. */
export function formatSlot(slot: number, maxPeriods: number): string {
  return t("grid.slot", { day: t(`day.${Math.floor(slot / maxPeriods)}`), period: (slot % maxPeriods) + 1 });
}

export function formatDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  return new Intl.DateTimeFormat(currentLocale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    weekday: "short",
  }).format(new Date(y, m - 1, d));
}
