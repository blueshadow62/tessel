import { describe, it, expect } from "vitest";
import { t, setLocale, getLocale, getLocaleDir, getAvailableLocales, registerLocale, formatDate } from "../src/i18n";
import { compareSemver, isTrustedReleaseUrl, parseSha256Sums } from "../src/updater";
import { buildHandoverBundle, parseHandoverBundle } from "../src/export/handover";
import { defaultAiSettings } from "../src/ai/providers";
import { createSampleProject } from "../src/state";

describe("i18n multi-language support", () => {
  it("loads 18 built-in languages with RTL support for Arabic", () => {
    const list = getAvailableLocales();
    expect(list.length).toBeGreaterThanOrEqual(15);
    expect(getLocaleDir("ko")).toBe("ltr");
    expect(getLocaleDir("ar")).toBe("rtl");
    for (const loc of list) {
      setLocale(loc.code);
      expect(t("nav.changes")).not.toBe("nav.changes");
      expect(t("btn.moveNextWeek")).not.toBe("btn.moveNextWeek");
    }
    setLocale("ko");
  });

  it("switches between ko and en and interpolates params", () => {
    setLocale("ko");
    expect(getLocale()).toBe("ko");
    expect(t("app.name")).toBe("차곡");
    expect(t("status.livePeriod", { period: 3, time: "11:10" })).toContain("3교시");

    setLocale("en");
    expect(t("app.name")).toBe("Tessel");
    expect(t("status.livePeriod", { period: 3, time: "11:10" })).toContain("Period 3");
  });

  it("supports registering custom language packs with en fallback", () => {
    registerLocale("ja", { "app.name": "Tessel JP" });
    setLocale("ja");
    expect(t("app.name")).toBe("Tessel JP");
    expect(t("nav.setup")).toBe("Setup"); // fallback to en
    setLocale("ko");
  });

  it("formats ISO dates via Intl", () => {
    setLocale("ko");
    expect(formatDate("2026-03-16")).toContain("2026");
  });
});

describe("Uint32Array 2-word occupancy bitmask boundaries", () => {
  it("handles slots 0, 31, 32, and 47 independently", () => {
    const words = 2;
    const busy = new Uint32Array(10 * words);
    const set = (r: number, slot: number) => {
      busy[r * words + (slot >>> 5)] |= 1 << (slot & 31);
    };
    const isBusy = (r: number, slot: number) =>
      (busy[r * words + (slot >>> 5)] & (1 << (slot & 31))) !== 0;

    for (const s of [0, 31, 32, 47]) {
      expect(isBusy(2, s)).toBe(false);
      set(2, s);
      expect(isBusy(2, s)).toBe(true);
    }
    expect(isBusy(2, 30)).toBe(false);
    expect(isBusy(2, 33)).toBe(false);
    expect(isBusy(3, 31)).toBe(false);
  });
});

describe("1-click GitHub Releases updater helpers", () => {
  it("parses SHA256SUMS.txt and validates trusted release URLs", () => {
    const hash = "a".repeat(64);
    const other = "b".repeat(64);
    const sums = `${other}  other.zip\n${hash}  Tessel-win_x64.exe\n`;
    expect(parseSha256Sums(sums, "Tessel-win_x64.exe")).toBe(hash);
    expect(parseSha256Sums(hash, "Tessel-win_x64.exe")).toBe(hash);
    expect(parseSha256Sums("not-a-hash", "Tessel-win_x64.exe")).toBeNull();

    expect(compareSemver("0.2.1", "0.2.0")).toBeGreaterThan(0);
    expect(compareSemver("0.2.0", "0.2.0")).toBe(0);
    expect(isTrustedReleaseUrl("https://github.com/blueshadow62/tessel/releases/download/v0.2.1/Tessel-win_x64.exe")).toBe(true);
    expect(isTrustedReleaseUrl("http://evil.example/Tessel.exe")).toBe(false);
  });
});

describe("handover bundle", () => {
  const input = () => {
    const aiProviders = defaultAiSettings().providers;
    aiProviders.claude.apiKey = "sk-secret";
    return {
      project: createSampleProject(),
      handoverNote: "3월 첫 주 보강 확인",
      preferences: {
        locale: "en",
        theme: "dark" as const,
        updateRepo: "owner/repo",
        viewMode: "teacher" as const,
        currentMonday: "2026-03-16",
        aiProviders,
      },
    };
  };

  it("round-trips project, note, summary and preferences", () => {
    const src = input();
    const bundle = buildHandoverBundle(src);
    const parsed = parseHandoverBundle(`\uFEFF${JSON.stringify(bundle)}`);
    expect(parsed).toEqual(bundle);
    expect(parsed.project).toEqual(src.project);
    expect(parsed.summary).toMatchObject({ classCount: 30, teacherCount: 72, changeCount: 3, unresolvedAbsenceCount: 1 });
  });

  it("strips API keys by default without touching the live settings", () => {
    const src = input();
    expect(JSON.stringify(buildHandoverBundle(src))).not.toMatch(/apiKey|sk-secret/);
    expect(src.preferences.aiProviders.claude.apiKey).toBe("sk-secret");
  });

  it("includes API keys only on explicit opt-in", () => {
    const text = JSON.stringify(buildHandoverBundle({ ...input(), includeApiKeys: true }));
    expect(parseHandoverBundle(text).preferences.aiProviders.claude.apiKey).toBe("sk-secret");
  });

  it("rejects invalid input", () => {
    const good = buildHandoverBundle(input());
    const bad = [
      null,
      good.project,
      { ...good, format: "other" },
      { ...good, schemaVersion: 2 },
      { ...good, project: { ...good.project, lessons: undefined } },
      { ...good, project: { ...good.project, assignments: [{}] } },
      { ...good, preferences: { ...good.preferences, theme: "neon" } },
      { ...good, preferences: { ...good.preferences, currentMonday: "2026-03-17" } },
    ];
    for (const text of ["not json", ...bad.map((b) => JSON.stringify(b))]) {
      expect(() => parseHandoverBundle(text)).toThrow("인수인계 파일");
    }
  });
});
