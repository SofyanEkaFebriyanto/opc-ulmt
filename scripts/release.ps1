$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$version = if ($env:RELEASE_TAG) { $env:RELEASE_TAG.TrimStart("v") } else { "0.0.0" }
$outDir = Join-Path $root "dist"
$stage = Join-Path $outDir "OpenCode-Unlimited-$version"
$zip = Join-Path $outDir "OpenCode-Unlimited-$version.zip"
$sums = Join-Path $outDir "SHA256SUMS"

New-Item -ItemType Directory -Path $outDir -Force | Out-Null
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage -Force | Out-Null

$items = @(
    "bin",
    "lib",
    "plugins",
    "install.ps1",
    "install.sh",
    "setup-linux.sh",
    "setup-macos.sh",
    "setup-windows.ps1",
    "README.md",
    "LICENSE",
    "CHANGELOG.md",
    "package.json"
)

foreach ($item in $items) {
    Copy-Item (Join-Path $root $item) (Join-Path $stage $item) -Recurse -Force
}

if (Test-Path $zip) {
    Write-Host "artifact : reusing $zip"
} else {
    Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip -CompressionLevel Optimal
}

$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
$size = [math]::Round((Get-Item $zip).Length / 1KB)

Write-Host "artifact : $zip"
Write-Host "size     : $size KB"
Write-Host "sha256   : $hash"

if (-not (Test-Path $sums)) {
    $name = Split-Path -Leaf $zip
    [System.IO.File]::WriteAllText($sums, "$hash  $name`n", (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "checksums: $sums"
}

$manifest = [ordered]@{
    version     = $version
    description = "Gets you past OpenCode's free message limit, and tells you when it's back."
    homepage    = "https://github.com/SofyanEkaFebriyanto/opc-ulmt"
    license     = "GPL-3.0-or-later"
    url         = "https://github.com/SofyanEkaFebriyanto/opc-ulmt/releases/download/v$version/OpenCode-Unlimited-$version.zip"
    hash        = $hash
    bin         = @("opencode-unlimited.cmd", "opencode-unlimited")
    depends     = "nodejs"
    checkver    = "github"
    autoupdate  = @{
        url = "https://github.com/SofyanEkaFebriyanto/opc-ulmt/releases/download/v`$version/OpenCode-Unlimited-`$version.zip"
    }
}

$scoopDir = Join-Path $root "scoop"
New-Item -ItemType Directory -Path $scoopDir -Force | Out-Null
$manifestPath = Join-Path $scoopDir "opencode-unlimited.json"
[System.IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 6), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "manifest : $manifestPath"
