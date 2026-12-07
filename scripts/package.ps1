# Optional Windows wrapper; run from any directory after pnpm install.
[CmdletBinding()]
param([switch]$SkipChecks)

$ErrorActionPreference = 'Stop'
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    throw '找不到 pnpm。请先按 README 安装 Node.js 和 pnpm。'
}

function Invoke-Pnpm {
    param([string[]]$ArgsList)
    & pnpm @ArgsList
    if ($LASTEXITCODE -ne 0) { throw "pnpm $($ArgsList -join ' ') 失败（退出码 $LASTEXITCODE）" }
}

Push-Location (Join-Path $PSScriptRoot '..')
$previous = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE', 'Process')
try {
    Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    if (-not $SkipChecks) {
        Invoke-Pnpm -ArgsList @('test')
        Invoke-Pnpm -ArgsList @('typecheck')
    }
    Invoke-Pnpm -ArgsList @('dist')
    Get-ChildItem 'release' -Filter '*.exe' -File | Get-FileHash -Algorithm SHA256
} finally {
    [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $previous, 'Process')
    Pop-Location
}
