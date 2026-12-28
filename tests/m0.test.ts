import { afterEach, describe, it, expect, vi } from "vitest";
import { t, setLocale, getLocale, getLocaleDir, getAvailableLocales, registerLocale, formatDate } from "../src/i18n";
import { compareSemver, fetchRecentReleases, isTrustedReleaseUrl, parseSha256Sums } from "../src/updater";
import { buildHandoverBundle, parseHandoverBundle } from "../src/export/handover";
import { defaultAiSettings, isAiProviderReady, loadAiSettings, saveAiSettings } from "../src/ai/providers";
import { applyAiProposal, parseAndValidateAiReply } from "../src/ai/actions";
import { addDays, getMondayOfWeek, isoFromDate, recommendSubstitutes } from "../src/engine/daily";
import { AppState, createSampleProject } from "../src/state";

afterEach(() => vi.unstubAllGlobals());

describe("i18n multi-language support", () => {
  it("keeps the same keys in all 18 locale files", () => {
    const files = Object.values(import.meta.glob<{ default: object }>("../src/locales/*.json", { eager: true }));
    expect(files.length).toBe(18);
    const keys = files.map((f) => Object.keys(f.default).sort());
    for (const k of keys) expect(k).toEqual(keys[0]);
  });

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

describe("release history", () => {
  it("parses recent releases and returns null only when loading fails", async () => {
    const body = [
      { tag_name: "v0.2.1", name: "Theme update", published_at: "2026-12-20T01:00:00Z", body: " notes ", html_url: "https://github.com/o/r/releases/tag/v0.2.1" },
      { tag_name: "v0.2.0", name: null, published_at: null, body: null, html_url: "https://github.com/o/r/releases/tag/v0.2.0" },
    ];
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body)));
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchRecentReleases("o/r")).toEqual([
      { version: "0.2.1", title: "Theme update", publishedAt: "2026-12-20T01:00:00Z", notes: "notes", url: body[0]!.html_url },
      { version: "0.2.0", title: "v0.2.0", publishedAt: "", notes: "", url: body[1]!.html_url },
    ]);
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.github.com/repos/o/r/releases?per_page=5");

    fetchMock.mockResolvedValue(new Response("[]"));
    expect(await fetchRecentReleases("o/r")).toEqual([]);

    fetchMock.mockResolvedValue(new Response("{}", { status: 404 }));
    expect(await fetchRecentReleases("o/r")).toBeNull();
    fetchMock.mockRejectedValue(new TypeError("offline"));
    expect(await fetchRecentReleases("o/r")).toBeNull();
    expect(await fetchRecentReleases("no-slash")).toBeNull();
  });
});

describe("AI connection settings", () => {
  it("is ready after CLI detection, or with a non-blank key in API mode", () => {
    const s = defaultAiSettings();
    expect(isAiProviderReady(s, "claude")).toBe(false);
    s.connected.claude = true;
    expect(isAiProviderReady(s, "claude")).toBe(true);
    expect(isAiProviderReady(s, "codex")).toBe(false);

    s.providers.claude.mode = "api";
    s.providers.claude.apiKey = "  ";
    expect(isAiProviderReady(s, "claude")).toBe(false);
    s.providers.claude.apiKey = "sk-secret";
    expect(isAiProviderReady(s, "claude")).toBe(true);
  });

  it("persists settings without API keys or connection state", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    const s = defaultAiSettings();
    s.activeProvider = "codex";
    s.connected.codex = true;
    Object.assign(s.providers.codex, { mode: "api", cliCommand: "codex2 exec -", apiModel: "m", apiKey: "sk-secret" });
    saveAiSettings(s);
    expect([...store.values()].join()).not.toMatch(/sk-secret|connected/);

    const loaded = loadAiSettings();
    expect(loaded.activeProvider).toBe("codex");
    expect(loaded.providers.codex).toMatchObject({ mode: "api", cliCommand: "codex2 exec -", apiModel: "m", apiKey: "" });
    expect(loaded.connected.codex).toBe(false);

    store.set("tessel.ai", "broken");
    expect(loadAiSettings()).toEqual(defaultAiSettings());
  });
});

describe("AI action proposals", () => {
  // Next week: free of the sample changes, so the base timetable applies.
  const monday = addDays(getMondayOfWeek(isoFromDate(new Date())), 7);
  const propose = (state: AppState, actions: unknown[]) =>
    parseAndValidateAiReply(JSON.stringify({ message: "ok", actions }), state.project);

  it("applies blocked slots, a swap and a makeup as one undo unit", () => {
    const state = new AppState(createSampleProject());
    const original = structuredClone(state.project);
    const slotOf = (id: number) => state.project.lessons.find((l) => l.id === id)!.slot;
    const lessonId = original.lessons.find((l) => l.slot === 2)!.id;
    const sub = recommendSubstitutes(original, monday, 2)[0]!;
    const reply = propose(state, [
      { action: "assign_makeup", lessonId, date: monday, period: 2, substituteTeacherId: sub.teacherId, paid: true, reason: "출장" },
      { action: "swap_lessons", lessonA: 1, targetSlot: 20 }, // class 1 has no lesson in slot 20
      { action: "set_blocked", teacherId: 72, slots: [3, 1, 3] },
      { action: "find_free_teachers", date: monday, period: 0 },
    ]);
    expect(reply.validationErrors).toEqual([]);
    expect(reply.previews[0]).toContain(sub.teacherName);
    expect(state.project).toEqual(original); // validation never touches the live project

    expect(applyAiProposal(state, reply)).toBe(3);
    expect(state.project.changes.at(-1)).toMatchObject({ type: "makeup", paid: true, reason: "출장", after: [{ date: monday, period: 2, lesson: lessonId }] });
    expect(state.project.changes.at(-1)!.after[0]!.parts[0]!.teachers).toEqual([sub.teacherId]);
    expect(slotOf(1)).toBe(20);
    expect(state.project.teachers.find((tc) => tc.id === 72)!.blocked).toEqual([1, 3]);

    expect(state.undo()).toBe("ai-apply");
    expect(state.project).toEqual(original);
    expect(state.canUndo).toBe(false);
  });

  it("lists free teachers without mutating the project", () => {
    const state = new AppState(createSampleProject());
    const reply = propose(state, [{ action: "find_free_teachers", date: monday, period: 0 }]);
    for (const c of recommendSubstitutes(state.project, monday, 0)) expect(reply.previews[0]).toContain(c.teacherName);
    expect(applyAiProposal(state, reply)).toBe(0);
    expect(state.canUndo).toBe(false);
  });

  it("rejects malformed actions and actions that conflict with an earlier one", () => {
    const state = new AppState(createSampleProject());
    const makeup = { action: "assign_makeup", lessonId: 1, date: monday, period: 0, paid: false, reason: "" };
    const { teacherId } = recommendSubstitutes(state.project, monday, 0)[0]!;
    const reply = propose(state, [
      { action: "set_blocked", teacherId: 1, slots: [999] },
      { action: "swap_lessons", lessonA: 1, targetSlot: 5.5 },
      { ...makeup, substituteTeacherId: teacherId, period: 1 }, // lesson 1 is in period 0
      { ...makeup, substituteTeacherId: teacherId, date: "2026-02-30" },
      { action: "find_free_teachers", date: monday, period: 7 },
      { action: "delete_all" },
      { action: "set_blocked", teacherId, slots: [0] },
      { ...makeup, substituteTeacherId: teacherId }, // just blocked above
    ]);
    expect(reply.actions).toHaveLength(1);
    expect(reply.validationErrors).toHaveLength(7);
  });

  it("commits nothing when the project changed after the preview", () => {
    const state = new AppState(createSampleProject());
    const reply = propose(state, [
      { action: "set_blocked", teacherId: 72, slots: [1] },
      { action: "swap_lessons", lessonA: 1, targetSlot: 20 },
    ]);
    state.commit("edit", (p) => {
      p.lessons.find((l) => l.id === 1)!.pinned = true;
    });
    const edited = state.project;
    expect(() => applyAiProposal(state, reply)).toThrow();
    expect(state.project).toBe(edited);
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
