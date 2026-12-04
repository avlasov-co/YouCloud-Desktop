# YouCloud Desktop on Windows: checks, sidecar and the installer in one go.
#
#   .\scripts\build-windows.ps1                 # build the NSIS installer
#   .\scripts\build-windows.ps1 -Install        # then run it silently
#   .\scripts\build-windows.ps1 -SkipTests      # skip the test suites
#   .\scripts\build-windows.ps1 -Target aarch64-pc-windows-msvc
#
# Needs Node 22.12+, Go 1.27+, the Rust MSVC toolchain (rustup default host), Visual Studio Build
# Tools with "Desktop development with C++", and the WebView2 runtime (on every Windows 11 and on
# current Windows 10; the installer also downloads it). Run from the source folder, in PowerShell.
param(
  [string]$Target = 'x86_64-pc-windows-msvc',
  [string[]]$Bundles = @('nsis'),
  [switch]$Install,
  [switch]$SkipTests
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

foreach ($tool in @(
  @{ n = 'node'; h = 'Node 22.12 or newer: https://nodejs.org/en/download' },
  @{ n = 'go'; h = 'Go 1.27 or newer: https://go.dev/dl/' },
  @{ n = 'cargo'; h = 'stable Rust: https://rustup.rs/' },
  @{ n = 'cl'; h = 'Visual Studio Build Tools with Desktop development with C++' }
)) {
  if (-not (Get-Command $tool.n -ErrorAction SilentlyContinue)) {
    throw "missing: $($tool.n) - $($tool.h)"
  }
}

rustup target add $Target

npm ci --prefix web
npm ci --prefix desktop

if (-not $SkipTests) {
  # The checks the release depends on, before spending minutes on a release compile.
  npm --prefix web run check
  if ($LASTEXITCODE) { throw 'web check failed' }
  npm --prefix web run test:regressions
  if ($LASTEXITCODE) { throw 'web regressions failed' }
  Push-Location web/helper
  go test ./...
  $go = $LASTEXITCODE
  Pop-Location
  if ($go) { throw 'helper tests failed' }
  Push-Location desktop/src-tauri
  cargo test --locked
  $rust = $LASTEXITCODE
  Pop-Location
  if ($rust) { throw 'rust tests failed' }
}

# Same order as the desktop CI workflow: the sidecar for the target triple first, then the bundle.
Push-Location desktop
node scripts/build-sidecars.mjs --target $Target
if ($LASTEXITCODE) { throw 'sidecar build failed' }
$env:CI = 'true'
npx tauri build --config src-tauri/tauri.bundle.json --target $Target --bundles ($Bundles -join ',')
$bundle = $LASTEXITCODE
Pop-Location
if ($bundle) { throw 'tauri build failed' }

$out = "desktop/src-tauri/target/$Target/release/bundle"
Write-Host "`ninstallers in ${out}:" -ForegroundColor Green
Get-ChildItem -Recurse -Path $out -Include *.exe | ForEach-Object { $_.FullName }

if ($Install) {
  $setup = Get-ChildItem -Recurse -Path $out -Filter '*-setup.exe' | Select-Object -First 1
  if (-not $setup) { throw "no *-setup.exe under $out" }
  Start-Process -FilePath $setup.FullName -ArgumentList '/S' -Wait
  Write-Host "installed $($setup.Name) - open YouCloud from the Start menu" -ForegroundColor Green
}
