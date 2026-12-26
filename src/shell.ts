import Neutralino from "@neutralinojs/lib";

let initialized = false;

export function isDesktopShell(): boolean {
  return typeof window !== "undefined" && typeof (window as unknown as { NL_TOKEN?: string }).NL_TOKEN === "string";
}

export function initShell(): void {
  if (initialized || !isDesktopShell()) return;
  Neutralino.init();
  Neutralino.events.on("windowClose", () => {
    Neutralino.app.exit();
  });
  initialized = true;
}

export async function saveTextFile(defaultName: string, content: string, filterExt = "json"): Promise<string | null> {
  if (isDesktopShell()) {
    const path = await Neutralino.os.showSaveDialog("Save File", {
      defaultPath: defaultName,
      filters: [{ name: filterExt.toUpperCase(), extensions: [filterExt] }],
    });
    if (!path) return null;
    await Neutralino.filesystem.writeFile(path, content);
    return path;
  }
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = defaultName;
  a.click();
  URL.revokeObjectURL(url);
  return defaultName;
}

export async function openTextFile(filterExt = "json"): Promise<{ path: string; content: string } | null> {
  if (isDesktopShell()) {
    const entries = await Neutralino.os.showOpenDialog("Open File", {
      filters: [{ name: filterExt.toUpperCase(), extensions: [filterExt] }],
      multiSelections: false,
    });
    const path = entries?.[0];
    if (!path) return null;
    const content = await Neutralino.filesystem.readFile(path);
    return { path, content };
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = `.${filterExt}`;
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      resolve({ path: f.name, content: await f.text() });
    };
    input.click();
  });
}

export async function openBinaryFile(filterExt = "xlsx"): Promise<{ path: string; data: ArrayBuffer } | null> {
  if (isDesktopShell()) {
    const entries = await Neutralino.os.showOpenDialog("Open File", {
      filters: [{ name: filterExt.toUpperCase(), extensions: [filterExt] }],
      multiSelections: false,
    });
    const path = entries?.[0];
    if (!path) return null;
    const data = await Neutralino.filesystem.readBinaryFile(path);
    return { path, data };
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = `.${filterExt}`;
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      resolve({ path: f.name, data: await f.arrayBuffer() });
    };
    input.click();
  });
}

export async function saveBinaryFile(defaultName: string, data: ArrayBuffer, filterExt = "xlsx"): Promise<string | null> {
  if (isDesktopShell()) {
    const path = await Neutralino.os.showSaveDialog("Export File", {
      defaultPath: defaultName,
      filters: [{ name: filterExt.toUpperCase(), extensions: [filterExt] }],
    });
    if (!path) return null;
    await Neutralino.filesystem.writeBinaryFile(path, data);
    return path;
  }
  const blob = new Blob([data], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = defaultName;
  a.click();
  URL.revokeObjectURL(url);
  return defaultName;
}

export async function execCliWithStdin(command: string, stdIn: string): Promise<{ exitCode: number; stdOut: string; stdErr: string }> {
  if (!isDesktopShell()) {
    return { exitCode: -1, stdOut: "", stdErr: "Desktop shell required for CLI execution." };
  }
  const res = await Neutralino.os.execCommand(command, { stdIn });
  return { exitCode: res.exitCode, stdOut: res.stdOut, stdErr: res.stdErr };
}

export function printCurrentView(): void {
  window.print();
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isDesktopShell()) {
    await Neutralino.os.open(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/**
 * 1-Click In-App Update (Windows portable EXE):
 * Phase 1 (while app is running): download new .exe into %TEMP% & verify SHA-256.
 * Phase 2 (after SHA-256 passes): spawn detached PowerShell swapper to wait for PID exit,
 * atomically replace current .exe (with .bak rollback), relaunch, then exit this process.
 */
export async function applyWindowsExeUpdate(
  downloadUrl: string,
  expectedSha256: string,
  version: string,
  onStatus?: (msg: string) => void,
): Promise<{ ok: boolean; message: string }> {
  if (!isDesktopShell()) {
    await openExternalUrl(downloadUrl);
    return { ok: true, message: "브라우저에서 다운로드 페이지를 열었습니다." };
  }

  const globals = window as unknown as { NL_ARGS?: string[]; NL_PID?: number };
  const currentExe = globals.NL_ARGS?.[0];
  const currentPid = globals.NL_PID ?? 0;
  if (!currentExe || !currentExe.toLowerCase().endsWith(".exe")) {
    await openExternalUrl(downloadUrl);
    return { ok: false, message: "실행 파일(.exe) 경로를 확인할 수 없어 브라우저 다운로드를 열었습니다." };
  }

  const safeVer = version.replace(/[^0-9A-Za-z._-]/g, "");
  const tempDir = await Neutralino.os.getPath("temp");
  const stagedExe = `${tempDir}\\Tessel-update-${safeVer}.exe`;
  const verifyScriptPath = `${tempDir}\\tessel-verify-${safeVer}.ps1`;
  const swapScriptPath = `${tempDir}\\tessel-swap-${safeVer}.ps1`;

  onStatus?.("새 버전 다운로드 및 SHA-256 무결성 검증 중...");
  const verifyScript = [
    "$ErrorActionPreference = 'Stop'",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
    `$url = '${downloadUrl.replace(/'/g, "''")}'`,
    `$dst = '${stagedExe.replace(/'/g, "''")}'`,
    `$expected = '${expectedSha256.toLowerCase()}'`,
    "Invoke-WebRequest -Uri $url -OutFile $dst -UseBasicParsing",
    "$actual = (Get-FileHash -Path $dst -Algorithm SHA256).Hash.ToLower()",
    "if ($actual -ne $expected) {",
    "  Remove-Item -Path $dst -Force -ErrorAction SilentlyContinue",
    "  Write-Error \"SHA-256 mismatch: expected=$expected actual=$actual\"",
    "  exit 2",
    "}",
    "Write-Output \"VERIFIED:$actual\"",
  ].join("\r\n");

  await Neutralino.filesystem.writeFile(verifyScriptPath, verifyScript);
  const verifyRes = await Neutralino.os.execCommand(
    `powershell -NoProfile -ExecutionPolicy Bypass -File "${verifyScriptPath}"`,
  );
  if (verifyRes.exitCode !== 0 || !verifyRes.stdOut.includes("VERIFIED:")) {
    return {
      ok: false,
      message: `업데이트 검증 실패: ${(verifyRes.stdErr || verifyRes.stdOut || "다운로드 오류").trim().slice(0, 160)}`,
    };
  }

  onStatus?.("SHA-256 검증 완료! 기존 프로그램 종료 후 자동 교체 및 재실행합니다...");
  const swapScript = [
    "$ErrorActionPreference = 'Stop'",
    `$pidToWait = ${Number(currentPid) || 0}`,
    `$target = '${currentExe.replace(/'/g, "''")}'`,
    `$staged = '${stagedExe.replace(/'/g, "''")}'`,
    `$backup = "$target.bak"`,
    "if ($pidToWait -gt 0) {",
    "  for ($i = 0; $i -lt 30; $i++) {",
    "    if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }",
    "    Start-Sleep -Milliseconds 500",
    "  }",
    "} else {",
    "  Start-Sleep -Seconds 2",
    "}",
    "try {",
    "  if (Test-Path $backup) { Remove-Item $backup -Force -ErrorAction SilentlyContinue }",
    "  Move-Item -Path $target -Destination $backup -Force",
    "  Move-Item -Path $staged -Destination $target -Force",
    "  Remove-Item -Path $backup -Force -ErrorAction SilentlyContinue",
    "} catch {",
    "  if ((Test-Path $backup) -and -not (Test-Path $target)) {",
    "    Move-Item -Path $backup -Destination $target -Force -ErrorAction SilentlyContinue",
    "  }",
    "  exit 1",
    "}",
    "Start-Process -FilePath $target",
    `Remove-Item -Path '${verifyScriptPath.replace(/'/g, "''")}' -Force -ErrorAction SilentlyContinue`,
    "Remove-Item -Path $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");

  await Neutralino.filesystem.writeFile(swapScriptPath, swapScript);
  await Neutralino.os.execCommand(
    `powershell -NoProfile -WindowStyle Hidden -Command "Start-Process powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File','${swapScriptPath.replace(/'/g, "''")}' -WindowStyle Hidden"`,
  );

  setTimeout(() => {
    Neutralino.app.exit();
  }, 400);

  return { ok: true, message: "업데이트 적용 중입니다. 잠시 후 새 버전이 자동으로 실행됩니다." };
}
