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
  apiKey: string;
  apiModel: string;
}

export interface AiSettings {
  activeProvider: AiProviderId;
  providers: Record<AiProviderId, AiProviderConfig>;
}

export function defaultAiSettings(): AiSettings {
  return {
    activeProvider: "claude",
    providers: {
      claude: {
        id: "claude",
        label: "Claude Code",
        mode: "cli",
        cliCommand: "claude -p --output-format text",
        installCommand: "npm install -g @anthropic-ai/claude-code",
        loginCommand: "claude auth login",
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
        apiKey: "",
        apiModel: "gpt-4.1-mini",
      },
      gemini: {
        id: "gemini",
        label: "Gemini / Antigravity",
        mode: "cli",
        cliCommand: "gemini -p",
        installCommand: "npm install -g @google/gemini-cli",
        loginCommand: "gemini",
        apiKey: "",
        apiModel: "gemini-2.5-flash",
      },
    },
  };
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
