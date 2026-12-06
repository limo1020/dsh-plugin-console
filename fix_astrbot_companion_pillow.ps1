# fix_astrbot_companion_pillow.ps1
# 用途：修复 AstrBot 插件 astrbot_plugin_private_companion（我会永远陪着你）因
#       requirements.txt 中 `Pillow>=10,<13` 与 AstrBot 核心锁定的 `pillow==13.0.0`
#       求交为空，导致的「core dependency version protection conflict」加载失败。
# 做法：1) 把插件 requirements.txt 的 Pillow 上限放宽到 <14（幂等，先备份）
#       2) 登录 AstrBot WebUI API，调用 reload-failed 端点重载插件
# 适用：插件升级覆盖 requirements.txt 后再次报同一个错时，重跑本脚本即可。

param(
    [string]$PluginDir = 'C:\Users\YBY\.astrbot\data\plugins\astrbot_plugin_private_companion',
    [string]$PluginId  = 'astrbot_plugin_private_companion',
    [string]$BaseUrl   = 'http://127.0.0.1:6185',
    [string]$User      = 'astrbot',
    [string]$Password  = 'l5XCvI8BMbHjiHZRML50ZgSG',
    [string]$PinLine   = 'Pillow>=10,<14'
)

$ErrorActionPreference = 'Stop'
$req = Join-Path $PluginDir 'requirements.txt'
if (-not (Test-Path $req)) { throw "找不到 $req" }

# --- 1. 放宽 Pillow 约束 ---
$original = Get-Content $req -Raw -Encoding UTF8
$updated  = [regex]::Replace($original, '(?m)^\s*Pillow\b[^\r\n]*$', $PinLine)
if ($updated -notmatch '(?m)^\s*Pillow\b') {
    # 原本没有 Pillow 行则补一行
    $updated = ($original.TrimEnd() + "`r`n" + $PinLine + "`r`n")
}

if ($updated -ne $original) {
    $bak = "$req.bak_$(Get-Date -Format yyyyMMdd_HHmmss)"
    Copy-Item $req $bak -Force
    Set-Content -Path $req -Value $updated -Encoding UTF8 -NoNewline
    Write-Host "[1/2] 已改写 requirements.txt -> $PinLine（备份：$bak）"
} else {
    Write-Host "[1/2] requirements.txt 已是 $PinLine，跳过改写"
}

# --- 2. 重载插件 ---
$login = Invoke-RestMethod -Uri "$BaseUrl/api/auth/login" -Method Post `
    -ContentType 'application/json' -Body (@{ username = $User; password = $Password } | ConvertTo-Json) `
    -SkipHttpErrorCheck -TimeoutSec 30
if ($login.status -ne 'ok') { throw "登录失败：$($login | ConvertTo-Json -Compress)" }

$headers = @{ Authorization = "Bearer $($login.data.token)" }
$log = 'C:\Users\YBY\.astrbot\logs\backend.log'
$before = if (Test-Path $log) { (Get-Item $log).Length } else { 0 }

$res = Invoke-RestMethod -Uri "$BaseUrl/api/v1/plugins/failed/$PluginId/reload" -Method Post `
    -Headers $headers -ContentType 'application/json' -Body '{}' -SkipHttpErrorCheck -TimeoutSec 900
Write-Host "[2/2] failed 端点重载结果：$($res.status) - $($res.message)"

# 插件已正常加载时它不在 failed 列表，改走常规重载端点
if ($res.status -ne 'ok') {
    $res2 = Invoke-RestMethod -Uri "$BaseUrl/api/v1/plugins/reload" -Method Post `
        -Headers $headers -ContentType 'application/json' `
        -Body (@{ plugin_id = $PluginId } | ConvertTo-Json) -SkipHttpErrorCheck -TimeoutSec 900
    Write-Host "[2/2] 常规重载结果：$($res2.status) - $($res2.message)"
}

if (Test-Path $log) {
    Write-Host '--- 本次新增日志 ---'
    $fs = [System.IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
    $fs.Seek($before, 'Begin') | Out-Null
    $sr = New-Object System.IO.StreamReader($fs)
    $sr.ReadToEnd(); $sr.Close(); $fs.Close()
}
