import { execCliWithStdin, isDesktopShell } from "../shell";

export type AiProviderId = "claude" | "codex" | "gemini";
export type AiMode = "cli" | "api";

export interface AiProviderConfig {
  id: AiProviderId;
  label: string;
  mode: AiMode;
  cliCommand: string;
  installCommand: string;
  loginCommand: string;
  installUrl: string;
  loginUrl: string;
  apiKey: string;
  apiModel: string;
}

export interface AiSettings {
  activeProvider: AiProviderId;
  providers: Record<AiProviderId, AiProviderConfig>;
  /** Runtime only: whether each provider's CLI was found or passed the connection test. */
  connected: Record<AiProviderId, boolean>;
}

const STORAGE_KEY = "tessel.ai";

export function defaultAiSettings(): AiSettings {
  return {
    activeProvider: "claude",
    connected: { claude: false, codex: false, gemini: false },
    providers: {
      claude: {
        id: "claude",
        label: "Claude Code",
        mode: "cli",
        cliCommand: "claude -p --output-format text",
        installCommand: "npm install -g @anthropic-ai/claude-code",
        loginCommand: "claude auth login",
        installUrl: "https://docs.anthropic.com/en/docs/claude-code/getting-started",
        loginUrl: "https://docs.anthropic.com/en/docs/claude-code/setup",
        apiKey: "",
        apiModel: "claude-sonnet-4-5",
      },
      codex: {
        id: "codex",
        label: "Codex",
        mode: "cli",
        cliCommand: "codex exec -",
        installCommand: "npm install -g @openai/codex",
        loginCommand: "codex login",
        installUrl: "https://github.com/openai/codex",
        loginUrl: "https://developers.openai.com/codex/cli",
        apiKey: "",
        apiModel: "gpt-4.1-mini",
      },
      gemini: {
        id: "gemini",
        label: "Antigravity CLI (agy)",
        mode: "cli",
        cliCommand: "agy -p --output-format text",
        installCommand: "winget install Google.AntigravityCLI",
        loginCommand: "agy login",
        installUrl: "https://antigravity.google/docs/getting-started",
        loginUrl: "https://antigravity.google/docs/cli/reference",
        apiKey: "",
        apiModel: "gemini-2.5-flash",
      },
    },
  };
}

export function isAiProviderReady({ providers, connected }: AiSettings, id: AiProviderId): boolean {
  return providers[id].mode === "api" ? providers[id].apiKey.trim().length > 0 : connected[id];
}

/** Persist everything except API keys and runtime connection state. */
export function saveAiSettings({ activeProvider, providers }: AiSettings): void {
  const saved = Object.values(providers).map(({ id, mode, cliCommand, apiModel }) => ({ id, mode, cliCommand, apiModel }));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ activeProvider, providers: saved }));
  } catch {
    // ignore storage errors
  }
}

export function loadAiSettings(): AiSettings {
  const settings = defaultAiSettings();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (Object.hasOwn(settings.providers, saved.activeProvider)) settings.activeProvider = saved.activeProvider;
    for (const cfg of Object.values(settings.providers)) {
      const s = saved.providers?.find((x: AiProviderConfig) => x.id === cfg.id);
      if (s?.mode === "cli" || s?.mode === "api") cfg.mode = s.mode;
      if (typeof s?.cliCommand === "string" && s.cliCommand.trim()) {
        // Migrate deprecated gemini CLI command to Antigravity CLI (agy)
        cfg.cliCommand = cfg.id === "gemini" && s.cliCommand.trim() === "gemini -p" ? "agy -p --output-format text" : s.cliCommand;
      }
      if (typeof s?.apiModel === "string" && s.apiModel.trim()) cfg.apiModel = s.apiModel;
    }
  } catch {
    // unreadable or broken storage: keep what was read so far, defaults for the rest
  }
  return settings;
}

export async function detectCliInstalled(provider: AiProviderConfig): Promise<{ installed: boolean; detail: string }> {
  if (!isDesktopShell()) return { installed: false, detail: "Desktop EXE required" };
  const bin = provider.cliCommand.trim().split(/\s+/)[0]!;
  const res = await execCliWithStdin(`where ${bin}`, "");
  if (res.exitCode === 0 && res.stdOut.trim()) {
    return { installed: true, detail: res.stdOut.trim().split(/\r?\n/)[0]! };
  }
  return { installed: false, detail: "Not found in PATH" };
}

export async function launchTerminalCommand(command: string): Promise<void> {
  if (!isDesktopShell()) return;
  // Open visible PowerShell window so user sees official install / OAuth login flow directly
  await execCliWithStdin(`powershell -NoExit -Command "${command.replace(/"/g, '\\"')}"`, "");
}

/**
 * Send prompt via CLI (stdin — prevents Windows Korean encoding/quoting issues)
 * or direct HTTP API (fetch).
 */
export async function invokeAiProvider(provider: AiProviderConfig, prompt: string): Promise<string> {
  if (provider.mode === "cli") {
    const res = await execCliWithStdin(provider.cliCommand, prompt);
    if (res.exitCode !== 0) {
      throw new Error(res.stdErr.trim() || `CLI exited with code ${res.exitCode}`);
    }
    return res.stdOut.trim();
  }

  if (!provider.apiKey.trim()) throw new Error("API Key is required");

  if (provider.id === "claude") {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": provider.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: provider.apiModel,
        max_tokens: 1024,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    const j = (await r.json()) as { content?: { text?: string }[]; error?: { message?: string } };
    if (!r.ok) throw new Error(j.error?.message ?? `HTTP ${r.status}`);
    return j.content?.[0]?.text ?? "";
  }

  if (provider.id === "codex") {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify({
        model: provider.apiModel,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    const j = (await r.json()) as { choices?: { message?: { content?: string } }[]; error?: { message?: string } };
    if (!r.ok) throw new Error(j.error?.message ?? `HTTP ${r.status}`);
    return j.choices?.[0]?.message?.content ?? "";
  }

  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.apiModel)}:generateContent?key=${encodeURIComponent(provider.apiKey)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    },
  );
  const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; error?: { message?: string } };
  if (!r.ok) throw new Error(j.error?.message ?? `HTTP ${r.status}`);
  return j.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
}
