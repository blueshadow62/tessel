import { LIMITS } from "./limits";

export const CURRENT_VERSION = "0.2.4";
export const DEFAULT_UPDATE_REPO = "blueshadow62/tessel";

export interface UpdateInfo {
  hasUpdate: boolean;
  latestVersion: string;
  assetName: string;
  downloadUrl: string;
  sha256Url: string | null;
  releasePageUrl: string;
  releaseNotes: string;
}

export interface UpdateApplyResult {
  ok: boolean;
  message: string;
  sha256?: string;
}

const ALLOWED_DOWNLOAD_PREFIXES = [
  "https://github.com/",
  "https://objects.githubusercontent.com/",
  "https://release-assets.githubusercontent.com/",
];

export function isTrustedReleaseUrl(url: string): boolean {
  return ALLOWED_DOWNLOAD_PREFIXES.some((prefix) => url.startsWith(prefix));
}

/**
 * Parse SHA-256 hex digest from SHA256SUMS.txt or single-hash .sha256 content.
 */
export function parseSha256Sums(content: string, assetName: string): string | null {
  const target = assetName.toLowerCase();
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    const m = line.match(/^([a-fA-F0-9]{64})(?:\s+\*?(.+))?$/);
    if (!m) continue;
    const hash = m[1]!.toLowerCase();
    const file = m[2]?.trim().toLowerCase();
    if (!file || file === target || file.endsWith(`/${target}`) || file.endsWith(`\\${target}`)) {
      return hash;
    }
  }
  return null;
}

/**
 * Lightweight GitHub Releases update checker (offline-safe: silently returns null if offline).
 */
export async function checkGithubUpdate(repoSlug: string): Promise<UpdateInfo | null> {
  if (!repoSlug.includes("/")) return null;
  try {
    const res = await fetch(`https://api.github.com/repos/${repoSlug}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string;
      assets?: { name: string; browser_download_url: string }[];
    };
    const latest = (data.tag_name ?? "").replace(/^v/, "");
    if (!latest) return null;
    const assets = data.assets ?? [];
    const exeAsset = assets.find((a) => a.name.toLowerCase().endsWith(".exe"));
    const shaAsset = assets.find((a) => {
      const n = a.name.toLowerCase();
      return n === "sha256sums.txt" || n.endsWith(".sha256") || n.endsWith(".sha256.txt");
    });
    return {
      hasUpdate: compareSemver(latest, CURRENT_VERSION) > 0,
      latestVersion: latest,
      assetName: exeAsset?.name ?? "Tessel-win_x64.exe",
      downloadUrl: exeAsset?.browser_download_url ?? data.html_url ?? "",
      sha256Url: shaAsset?.browser_download_url ?? null,
      releasePageUrl: data.html_url ?? `https://github.com/${repoSlug}/releases/latest`,
      releaseNotes: (data.body ?? "").trim().slice(0, 500),
    };
  } catch {
    return null; // Offline or network blocked
  }
}

export interface ReleaseEntry {
  version: string;
  title: string;
  publishedAt: string;
  notes: string;
  url: string;
}

/** Recent releases, newest first (null = could not load, [] = the repository has none). */
export async function fetchRecentReleases(repoSlug: string, limit: number = LIMITS.releasesShown): Promise<ReleaseEntry[] | null> {
  if (!repoSlug.includes("/")) return null;
  try {
    const res = await fetch(`https://api.github.com/repos/${repoSlug}/releases?per_page=${limit}`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      tag_name: string;
      name?: string | null;
      published_at?: string | null;
      body?: string | null;
      html_url: string;
    }[];
    return data.map((r) => ({
      version: r.tag_name.replace(/^v/, ""),
      title: r.name || r.tag_name,
      publishedAt: r.published_at ?? "",
      notes: (r.body ?? "").trim(),
      url: r.html_url,
    }));
  } catch {
    return null;
  }
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

export function getSavedUpdateRepo(): string {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem("tessel.updateRepo") : null;
    return saved && saved.includes("/") ? saved : DEFAULT_UPDATE_REPO;
  } catch {
    return DEFAULT_UPDATE_REPO;
  }
}

export function setSavedUpdateRepo(repoSlug: string): void {
  try {
    if (typeof localStorage !== "undefined" && repoSlug.includes("/")) {
      localStorage.setItem("tessel.updateRepo", repoSlug.trim());
    }
  } catch {
    // ignore storage errors
  }
}
