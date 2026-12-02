#requires -version 5.1

[CmdletBinding()]
param(
    [string]$Ref = $(if ($env:OPENCODE_UNLIMITED_REF) { $env:OPENCODE_UNLIMITED_REF } else { "main" }),
    [string]$Archive = $env:OPENCODE_UNLIMITED_ARCHIVE,
    [switch]$NoWarp,
    [switch]$NoPath,
    [switch]$Help
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = if ($env:OPENCODE_UNLIMITED_REPO) { $env:OPENCODE_UNLIMITED_REPO } else { "SofyanEkaFebriyanto/opc-ulmt" }
$RefExplicit = $PSBoundParameters.ContainsKey("Ref") -or [bool]$env:OPENCODE_UNLIMITED_REF
$ArchiveExplicit = $PSBoundParameters.ContainsKey("Archive") -or [bool]$env:OPENCODE_UNLIMITED_ARCHIVE
$script:Root = ""
$script:NodeExe = ""
$script:Cli = ""

function Write-Ok($text) { Write-Host "  [+] $text" -ForegroundColor Green }
function Write-Info($text) { Write-Host "      $text" -ForegroundColor DarkGray }
function Write-Warn2($text) { Write-Host "  [!] $text" -ForegroundColor Yellow }
function Fail($text) { Write-Host "  [x] $text" -ForegroundColor Red; exit 1 }

function Show-Usage {
    Write-Host @"
opencode-unlimited setup for Windows

Usage:
  powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1
  irm https://raw.githubusercontent.com/SofyanEkaFebriyanto/opc-ulmt/main/setup-windows.ps1 | iex

Options:
  -Ref <ref>       git ref or tag to download when running standalone (default: main)
  -Archive <path>  use a local .zip or a URL instead of GitHub (for offline/testing)
  -NoWarp          install OpenCode-Unlimited only; skip WARP and the watcher
  -NoPath          do not edit the user PATH
  -Help            show this help

Environment:
  OPENCODE_UNLIMITED_REPO   owner/repo used for downloads
  OPENCODE_UNLIMITED_REF    default ref (main)
  OPENCODE_UNLIMITED_ARCHIVE default archive path or URL
  OPENCODE_UNLIMITED_APP     install directory for the extracted app
"@
}

function Test-NodeExe($exe) {
    if (-not $exe -or -not (Test-Path $exe)) { return $false }
    & $exe -e "const p=process.versions.node.split('.').map(Number);process.exit(p[0]>22||(p[0]===22&&p[1]>=5)?0:1)" *> $null
    return ($LASTEXITCODE -eq 0)
}

function Add-UserPath($dir) {
    if ($NoPath) { return }
    $userPath = [Environment]::GetEnvironmentVariable("PATH", "User")
    if ($null -eq $userPath) { $userPath = "" }
    if ($userPath -notlike "*$dir*") {
        $newPath = if ($userPath.Trim()) { $userPath.TrimEnd(";") + ";" + $dir } else { $dir }
        [Environment]::SetEnvironmentVariable("PATH", $newPath, "User")
        Write-Ok "added to user PATH: $dir"
    } else {
        Write-Info "already on user PATH: $dir"
    }
    if ($env:PATH -notlike "*$dir*") {
        $env:PATH = $dir + ";" + $env:PATH
    }
}

function Get-DownloadedRoot {
    $appRoot = if ($env:OPENCODE_UNLIMITED_APP) { $env:OPENCODE_UNLIMITED_APP } else { Join-Path $env:LOCALAPPDATA "opencode-unlimited\app" }
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("ocu-setup-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    try {
        $zip = Join-Path $tmp "repo.zip"
        if ($Archive) {
            if ($Archive -match "^https?://") {
                Write-Info "downloading $Archive"
                Invoke-WebRequest -UseBasicParsing -Uri $Archive -OutFile $zip
            } else {
                if (-not (Test-Path $Archive)) { Fail "archive not found: $Archive" }
                Copy-Item -Path $Archive -Destination $zip -Force
            }
        } else {
            Write-Info "downloading $Repo@$Ref"
            Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/$Repo/zip/$Ref" -OutFile $zip
        }

        $extract = Join-Path $tmp "extract"
        Expand-Archive -Path $zip -DestinationPath $extract -Force
        $src = Get-ChildItem -Path $extract -Directory | Select-Object -First 1
        if (-not $src) { Fail "archive did not contain a directory" }
        if (-not (Test-Path (Join-Path $src.FullName "bin\opencode-unlimited"))) { Fail "archive does not look like $Repo" }

        if (Test-Path $appRoot) { Remove-Item -Path $appRoot -Recurse -Force }
        $parent = Split-Path -Parent $appRoot
        if ($parent -and -not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Move-Item -Path $src.FullName -Destination $appRoot
        return $appRoot
    } finally {
        Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Resolve-Root {
    $localRoot = $PSScriptRoot
    if (-not $localRoot) { $localRoot = Split-Path -Parent $MyInvocation.MyCommand.Path -ErrorAction SilentlyContinue }
    if (-not $RefExplicit -and -not $ArchiveExplicit -and $localRoot -and
        (Test-Path (Join-Path $localRoot "bin\opencode-unlimited")) -and
        (Test-Path (Join-Path $localRoot "lib\warp-engine.js"))) {
        Write-Ok "using the checkout at $localRoot"
        return $localRoot
    }
    return Get-DownloadedRoot
}

function Ensure-Node {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd -and (Test-NodeExe $cmd.Source)) {
        $script:NodeExe = $cmd.Source
        Write-Ok "node $(& $script:NodeExe --version)"
        return
    }

    $nodeDir = Join-Path $env:LOCALAPPDATA "opencode-unlimited\node"
    $localNode = Join-Path $nodeDir "node.exe"
    if (Test-NodeExe $localNode) {
        $script:NodeExe = $localNode
        Add-UserPath $nodeDir
        Write-Ok "node $(& $script:NodeExe --version) (user-local)"
        return
    }

    $arch = $env:PROCESSOR_ARCHITECTURE
    if ($arch -eq "AMD64") { $nodeOs = "win-x64" }
    elseif ($arch -eq "ARM64") { $nodeOs = "win-arm64" }
    else { Fail "no prebuilt Node.js for Windows $arch; install Node.js 22.5+ manually" }

    Write-Warn2 "Node.js 22.5+ is missing or too old; installing a user-local copy"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("ocu-node-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    try {
        $sumsFile = Join-Path $tmp "SHASUMS256.txt"
        Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt" -OutFile $sumsFile
        $line = Get-Content $sumsFile | Where-Object { $_ -match "-$nodeOs\.zip$" } | Select-Object -First 1
        if (-not $line) { Fail "could not find a Node.js build for $nodeOs" }
        $parts = $line.Trim() -split "\s+"
        $file = $parts[1]
        $expected = $parts[0].ToLowerInvariant()
        $zip = Join-Path $tmp $file
        Write-Info "downloading $file"
        Invoke-WebRequest -UseBasicParsing -Uri "https://nodejs.org/dist/latest-v24.x/$file" -OutFile $zip
        $actual = (Get-FileHash -Path $zip -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $expected) { Fail "Node.js checksum mismatch for $file" }

        $extract = Join-Path $tmp "extract"
        Expand-Archive -Path $zip -DestinationPath $extract -Force
        $src = Get-ChildItem -Path $extract -Directory | Select-Object -First 1
        if (-not $src) { Fail "Node.js archive did not contain a directory" }
        if (Test-Path $nodeDir) { Remove-Item -Path $nodeDir -Recurse -Force }
        New-Item -ItemType Directory -Path (Split-Path -Parent $nodeDir) -Force | Out-Null
        Move-Item -Path $src.FullName -Destination $nodeDir
    } finally {
        Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }

    $script:NodeExe = Join-Path $nodeDir "node.exe"
    if (-not (Test-NodeExe $script:NodeExe)) { Fail "installed Node.js is still below 22.5" }
    Add-UserPath $nodeDir
    Write-Ok "node $(& $script:NodeExe --version) installed to $nodeDir"
}

function Find-WarpCli {
    $cmd = Get-Command warp-cli.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        (Join-Path $env:ProgramFiles "Cloudflare\Cloudflare WARP\warp-cli.exe"),
        (Join-Path $env:LOCALAPPDATA "Programs\Cloudflare\Cloudflare WARP\warp-cli.exe")
    )
    if (${env:ProgramFiles(x86)}) {
        $candidates += (Join-Path ${env:ProgramFiles(x86)} "Cloudflare\Cloudflare WARP\warp-cli.exe")
    }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate)) { return $candidate }
    }
    return ""
}

function Ensure-WarpClient {
    $warp = Find-WarpCli
    if (-not $warp) {
        $winget = Get-Command winget -ErrorAction SilentlyContinue
        if (-not $winget) {
            Fail "install Cloudflare WARP from https://1.1.1.1/warp (winget is not available), then rerun"
        }
        Write-Info "installing Cloudflare WARP with winget"
        & $winget.Source install --id Cloudflare.Warp -e --accept-package-agreements --accept-source-agreements --silent
        $env:PATH = [Environment]::GetEnvironmentVariable("PATH", "Machine") + ";" + [Environment]::GetEnvironmentVariable("PATH", "User")
        $warp = Find-WarpCli
        if (-not $warp) { Fail "warp-cli is still missing after the winget install" }
    }
    Write-Ok "warp-cli: $warp"
    & $warp status *> $null
    if ($LASTEXITCODE -ne 0) {
        $apps = @(
            (Join-Path $env:ProgramFiles "Cloudflare\Cloudflare WARP\Cloudflare WARP.exe"),
            (Join-Path $env:LOCALAPPDATA "Programs\Cloudflare\Cloudflare WARP\Cloudflare WARP.exe")
        )
        foreach ($app in $apps) {
            if (Test-Path $app) {
                Write-Info "starting the WARP client so the service can come up"
                Start-Process $app
                break
            }
        }
        $deadline = (Get-Date).AddSeconds(15)
        while ((Get-Date) -lt $deadline) {
            & $warp status *> $null
            if ($LASTEXITCODE -eq 0) { break }
            Start-Sleep -Milliseconds 500
        }
    }
    & $warp registration new *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Info "registration is handled by the WARP app on first launch if needed"
    } else {
        Write-Ok "WARP client registered"
    }
    return $warp
}

function Invoke-Cli {
    param([string[]]$Arguments)
    & $script:NodeExe $script:Cli @Arguments | Out-Host
    return $LASTEXITCODE
}

function Invoke-CliQuiet {
    param([string[]]$Arguments)
    & $script:NodeExe $script:Cli @Arguments *> $null
    return $LASTEXITCODE
}

function Main {
    if ($Help) { Show-Usage; return 0 }

    Write-Host "==> opencode-unlimited setup (Windows)"
    $script:Root = Resolve-Root
    Ensure-Node
    $script:Cli = Join-Path $script:Root "bin\opencode-unlimited"
    if (-not $NoPath) { Add-UserPath (Join-Path $script:Root "bin") }

    $code = Invoke-Cli @("install")
    if ($code -ne 0) { Fail "opencode-unlimited install failed" }
    Write-Ok "OpenCode-Unlimited installed"

    $warpFailed = $false
    $watchFailed = $false
    if (-not $NoWarp) {
        $null = Ensure-WarpClient
        $null = Invoke-CliQuiet @("warp", "backend", "cli")
        $code = Invoke-Cli @("warp", "on")
        if ($code -ne 0) {
            Write-Warn2 "WARP could not be started; the install itself is still usable"
            Write-Info "retry later: opencode-unlimited warp on"
            $warpFailed = $true
        } else {
            Write-Ok "WARP tunnel is on"
        }
        if (-not $warpFailed) {
            $code = Invoke-Cli @("watch", "start")
            if ($code -ne 0) {
                Write-Warn2 "watcher could not be started; retry: opencode-unlimited watch start"
                $watchFailed = $true
            } else {
                Write-Ok "watcher started"
            }
        }
    } else {
        Write-Info "WARP and watcher skipped (-NoWarp)"
    }

    Write-Host ""
    if (-not $warpFailed -and -not $watchFailed) {
        $null = Invoke-Cli @("warp", "status")
        $null = Invoke-Cli @("watch", "status")
        Write-Host ""
        Write-Info "next: opencode-unlimited status"
        Write-Ok "setup complete"
        return 0
    }

    Write-Info "install is complete; WARP needs attention"
    Write-Info "diagnose: opencode-unlimited warp doctor"
    return 1
}

exit (Main)
