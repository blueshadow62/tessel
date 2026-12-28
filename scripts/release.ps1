param(
  [Parameter(Mandatory = $true)]
  [string]$Version,
  [string]$Notes = "차곡 / Tessel 업데이트"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$cleanVer = $Version.TrimStart("v")
$tag = "v$cleanVer"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Utf8NoBom([string]$relPath, [string]$content) {
  $full = Join-Path $Root $relPath
  [System.IO.File]::WriteAllText($full, $content.TrimStart([char]0xFEFF), $utf8NoBom)
}

# 1. Sync version across package.json, neutralino.config.json, and src/updater.ts (UTF-8 no BOM)
Write-Utf8NoBom "package.json" ((Get-Content package.json -Raw -Encoding utf8) -replace '"version":\s*"[^"]+"', "`"version`": `"$cleanVer`"")
Write-Utf8NoBom "neutralino.config.json" ((Get-Content neutralino.config.json -Raw -Encoding utf8) -replace '"version":\s*"[^"]+"', "`"version`": `"$cleanVer`"")
Write-Utf8NoBom "src/updater.ts" ((Get-Content src/updater.ts -Raw -Encoding utf8) -replace 'CURRENT_VERSION = "[^"]+"', "CURRENT_VERSION = `"$cleanVer`"")

# 2. Typecheck, test, build web + portable EXE
node node_modules/typescript/bin/tsc --noEmit
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node node_modules/vitest/vitest.mjs run --testTimeout=60000
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node node_modules/vite/bin/vite.js build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node node_modules/@neutralinojs/neu/bin/neu.js build --embed-resources
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 3. Generate SHA256SUMS.txt for 1-click in-app updater verification
$exePath = Join-Path $Root "dist\Tessel\Tessel-win_x64.exe"
$shaPath = Join-Path $Root "dist\Tessel\SHA256SUMS.txt"
$hash = (Get-FileHash -Path $exePath -Algorithm SHA256).Hash.ToLower()
[System.IO.File]::WriteAllText($shaPath, "$hash  Tessel-win_x64.exe`n", $utf8NoBom)

# 4. Commit, tag, push, and publish GitHub Release
git add package.json neutralino.config.json src/updater.ts scripts/release.ps1
git commit -m "release: $tag"
git tag $tag
git push origin HEAD --tags
gh release create $tag $exePath $shaPath --title "차곡 / Tessel $tag" --notes $Notes
Write-Host "Published $tag with SHA-256: $hash"
