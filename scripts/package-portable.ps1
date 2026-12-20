#requires -Version 5.1
<#
  My-Lover 便携版打包脚本
  ------------------------------------------------------------
  用法（在仓库根目录）：
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\package-portable.ps1

  它会：
    1  检查本机 Node.js / npm（需要 Windows x64、Node 18+）
    2  确保 birthday 的依赖已安装（缺 node_modules 时才 npm install）
    3  构建 birthday
    4  校验 birthday 的 dist
    5  准备便携 Node.js runtime（复用本机 node.exe，不下载）
    6  复制生日作品完整源码（排除 node_modules / .git / QA 截图 / 高清原图）
    7  生成启动、关闭、快捷方式入口
    8  生成使用说明与构建信息
    9  压缩为 My-Lover-Portable-Windows-x64.zip
   10  输出 ZIP 大小、文件数、文件清单与 SHA256

  说明：这个便携包只包含生日作品（birthday）；qixi 仍保留在仓库里，但不进压缩包。
  不会把 node_modules 或 node.exe 提交进 Git（.gitignore 已忽略）。
#>
[CmdletBinding()]
param(
  [string]$OutputZip = '',
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$PackageName = 'My-Lover-Portable'
$StageRoot = Join-Path $RepoRoot '.portable-build'
$StageDir = Join-Path $StageRoot $PackageName
if (-not $OutputZip) {
  $OutputZip = Join-Path $RepoRoot 'My-Lover-Portable-Windows-x64.zip'
} elseif (-not [System.IO.Path]::IsPathRooted($OutputZip)) {
  $OutputZip = Join-Path $RepoRoot $OutputZip
}
$OutputZip = [System.IO.Path]::GetFullPath($OutputZip)

function Write-Step([string]$Text) {
  Write-Host ''
  Write-Host ("=== " + $Text + " ===") -ForegroundColor Cyan
}
function Fail([string]$Message) {
  Write-Host ''
  Write-Host ("ERROR: " + $Message) -ForegroundColor Red
  exit 1
}

# ------------------------------------------------------------------
# 1. 检查 Node.js / npm
# ------------------------------------------------------------------
Write-Step '1/10 检查 Node.js / npm'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Fail '找不到 node。请先安装 Node.js 18+（Windows x64）。' }
$NodeExe = $nodeCmd.Source
if (-not (Test-Path -LiteralPath $NodeExe)) { Fail ("node 路径不存在：" + $NodeExe) }

$NodeVersion = (& $NodeExe -v).Trim()
$NodeArch = (& $NodeExe -p 'process.arch').Trim()
$NodePlatform = (& $NodeExe -p 'process.platform').Trim()
if ($NodePlatform -ne 'win32' -or $NodeArch -ne 'x64') {
  Fail ("需要 Windows x64 的 Node.js，当前是 " + $NodePlatform + "/" + $NodeArch + "。")
}
$nodeMajor = [int]($NodeVersion.TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 18) { Fail ("Node.js 版本过低（" + $NodeVersion + "），需要 18 及以上。") }

$npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
if (-not $npmCmd) { Fail '找不到 npm。请先安装 Node.js（自带 npm）。' }
$NpmExe = $npmCmd.Source
$NpmVersion = (& $NpmExe -v).Trim()

Write-Host ("node  : " + $NodeExe + "  (" + $NodeVersion + ", " + $NodeArch + ")")
Write-Host ("npm   : " + $NpmExe + "  (" + $NpmVersion + ")")

function Invoke-Npm {
  param([string]$ProjectDir, [string[]]$NpmArgs)
  Push-Location -LiteralPath $ProjectDir
  try {
    & $NpmExe @NpmArgs
    if ($LASTEXITCODE -ne 0) {
      throw ("npm " + ($NpmArgs -join ' ') + " 失败（退出码 " + $LASTEXITCODE + "）：" + $ProjectDir)
    }
  } finally {
    Pop-Location
  }
}

# ------------------------------------------------------------------
# 2. 依赖
# ------------------------------------------------------------------
Write-Step '2/10 检查项目依赖'

foreach ($proj in @('birthday')) {
  $dir = Join-Path $RepoRoot $proj
  if (-not (Test-Path -LiteralPath (Join-Path $dir 'package.json'))) { Fail ("缺少 " + $proj + "\package.json") }
  if (Test-Path -LiteralPath (Join-Path $dir 'node_modules')) {
    Write-Host ($proj + "：依赖已存在")
  } else {
    Write-Host ($proj + "：安装依赖（npm install）...")
    Invoke-Npm $dir @('install', '--no-audit', '--no-fund')
  }
}

# ------------------------------------------------------------------
# 3. 构建
# ------------------------------------------------------------------
Write-Step '3/10 构建 birthday'

if ($SkipBuild) {
  Write-Host '已指定 -SkipBuild，跳过构建（使用现有 dist）'
} else {
  foreach ($proj in @('birthday')) {
    Write-Host ('构建 ' + $proj + ' ...')
    Invoke-Npm (Join-Path $RepoRoot $proj) @('run', 'build')
  }
}

# ------------------------------------------------------------------
# 4. 校验 dist
# ------------------------------------------------------------------
Write-Step '4/10 校验 dist'

foreach ($proj in @('birthday')) {
  $dist = Join-Path $RepoRoot ($proj + '\dist')
  $index = Join-Path $dist 'index.html'
  if (-not (Test-Path -LiteralPath $index)) { Fail ($proj + " 的 dist 不存在：" + $dist) }
  $assets = Join-Path $dist 'assets'
  if (-not (Test-Path -LiteralPath $assets)) { Fail ($proj + " 的 dist\assets 不存在") }
  $jsCount = @(Get-ChildItem -LiteralPath $assets -File -Filter '*.js' -ErrorAction SilentlyContinue).Count
  if ($jsCount -lt 1) { Fail ($proj + " 的 dist\assets 里没有 JS 文件") }
  $sizeMB = [math]::Round(((Get-ChildItem -LiteralPath $dist -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB), 2)
  Write-Host ($proj + " dist OK  (" + $sizeMB + " MB)")
}

# ------------------------------------------------------------------
# 5. 准备 staging 目录
# ------------------------------------------------------------------
Write-Step '5/10 准备打包目录'

if (Test-Path -LiteralPath $StageRoot) { Remove-Item -LiteralPath $StageRoot -Recurse -Force }
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null

function Copy-ProjectTree {
  param([string]$Source, [string]$Dest)
  New-Item -ItemType Directory -Path $Dest -Force | Out-Null
  $xds = @()
  foreach ($rel in @('node_modules', '.git', 'qa\shots', 'screenshots\full')) {
    $cand = Join-Path $Source $rel
    if (Test-Path -LiteralPath $cand) { $xds += $cand }
  }
  $rcArgs = @($Source, $Dest, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1')
  if ($xds.Count -gt 0) {
    $rcArgs += '/XD'
    $rcArgs += $xds
  }
  & robocopy @rcArgs | Out-Null
  $rc = $LASTEXITCODE
  if ($rc -ge 8) { throw ("robocopy 失败（exit " + $rc + "）：" + $Source + " -> " + $Dest) }
  $global:LASTEXITCODE = 0
}

# 根目录文档（本便携包只放生日作品的使用说明；仓库根 README 描述两个作品，不进包）
foreach ($file in @('README-便携版使用说明.md')) {
  $src = Join-Path $RepoRoot $file
  if (-not (Test-Path -LiteralPath $src)) { Fail ("缺少根文件：" + $file) }
  Copy-Item -LiteralPath $src -Destination $StageDir -Force
}
# 根 scripts（重新打包脚本等）
if (Test-Path -LiteralPath (Join-Path $RepoRoot 'scripts')) {
  Copy-ProjectTree (Join-Path $RepoRoot 'scripts') (Join-Path $StageDir 'scripts')
}
# 生日作品（完整源码 + dist）
foreach ($proj in @('birthday')) {
  Write-Host ('复制 ' + $proj + '（源码 + dist，排除 node_modules / QA 截图 / 高清原图）...')
  Copy-ProjectTree (Join-Path $RepoRoot $proj) (Join-Path $StageDir $proj)
}

# ------------------------------------------------------------------
# 6. 便携 Node.js runtime + 服务器文件
# ------------------------------------------------------------------
Write-Step '6/10 准备便携 Node.js runtime'

$portableStage = Join-Path $StageDir 'portable'
New-Item -ItemType Directory -Path $portableStage -Force | Out-Null

foreach ($file in @('server.mjs', 'stop.mjs', 'shared.mjs', 'My-Lover.ico')) {
  $src = Join-Path $RepoRoot ('portable\' + $file)
  if (Test-Path -LiteralPath $src) {
    Copy-Item -LiteralPath $src -Destination $portableStage -Force
  } elseif ($file -ne 'My-Lover.ico') {
    Fail ('缺少 portable\' + $file)
  }
}
Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $portableStage 'node.exe') -Force

# 验证复制的 node.exe 能独立运行
$stagedNode = Join-Path $portableStage 'node.exe'
$probeVersion = (& $stagedNode -v).Trim()
if ($LASTEXITCODE -ne 0 -or $probeVersion -ne $NodeVersion) {
  Fail ('便携 node.exe 无法独立运行（输出：' + $probeVersion + '）')
}
Write-Host ('便携 node.exe OK：' + $probeVersion + '  (' + [math]::Round((Get-Item -LiteralPath $stagedNode).Length / 1MB, 1) + ' MB)')

# Node.js 许可说明
$licenseDest = Join-Path $portableStage 'Node-LICENSE.txt'
$licenseSrc = Join-Path (Split-Path -Parent $NodeExe) 'LICENSE'
if (Test-Path -LiteralPath $licenseSrc) {
  Copy-Item -LiteralPath $licenseSrc -Destination $licenseDest -Force
  Write-Host '已复制 Node.js LICENSE'
} else {
  $licenseText = @(
    'Node.js ' + $NodeVersion + ' (win32 x64)',
    '',
    'Node.js is licensed under the MIT License.',
    'Project: https://nodejs.org/',
    '',
    'The runtime binary in this package was copied from a locally installed official Node.js distribution.',
    'For the full license text and third-party notices, see the Node.js distribution or https://nodejs.org/.'
  )
  Set-Content -LiteralPath $licenseDest -Value $licenseText -Encoding UTF8
}

$sourceCommit = 'unknown'
try {
  $gitCmd = Get-Command git -ErrorAction SilentlyContinue
  if ($gitCmd) {
    $commitOut = & $gitCmd.Source -C $RepoRoot rev-parse --short HEAD 2>$null
    if ($LASTEXITCODE -eq 0 -and $commitOut) { $sourceCommit = ($commitOut | Select-Object -First 1).ToString().Trim() }
  }
} catch { }

$buildInfo = @(
  'My-Lover portable build',
  ('Built at: ' + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')),
  ('Node runtime: ' + $NodeVersion + ' (win32 x64)'),
  ('npm: ' + $NpmVersion),
  ('Source commit: ' + $sourceCommit),
  'Packager: scripts/package-portable.ps1'
)
Set-Content -LiteralPath (Join-Path $portableStage 'build-info.txt') -Value $buildInfo -Encoding UTF8

# ------------------------------------------------------------------
# 7. 启动 / 关闭 / 快捷方式入口
# ------------------------------------------------------------------
Write-Step '7/10 生成启动与关闭入口'

$launcherSource = Join-Path $RepoRoot 'portable\launchers'
if (-not (Test-Path -LiteralPath $launcherSource)) { Fail '缺少 portable\launchers 目录' }
Copy-Item -Path (Join-Path $launcherSource '*') -Destination $StageDir -Force
$launchers = @(Get-ChildItem -LiteralPath $StageDir -File | Where-Object { $_.Extension -in '.vbs', '.bat' })
Write-Host ('入口文件：' + (($launchers | ForEach-Object { $_.Name }) -join '、'))
foreach ($need in @('打开生日礼物.vbs', '关闭生日礼物.vbs', '创建桌面快捷方式.ps1', '打开生日礼物.bat', '关闭生日礼物.bat', '创建桌面快捷方式.bat')) {
  if (-not (Test-Path -LiteralPath (Join-Path $StageDir $need))) { Fail ('缺少入口文件：' + $need) }
}

# ------------------------------------------------------------------
# 8. 使用说明
# ------------------------------------------------------------------
Write-Step '8/10 写入使用说明'

$readmeSrc = Join-Path $RepoRoot 'portable\使用说明.txt'
if (Test-Path -LiteralPath $readmeSrc) {
  Copy-Item -LiteralPath $readmeSrc -Destination (Join-Path $StageDir '使用说明.txt') -Force
} else {
  Fail '缺少 portable\使用说明.txt'
}

# ------------------------------------------------------------------
# 9. 压缩 ZIP
# ------------------------------------------------------------------
Write-Step '9/10 压缩 ZIP'

if (Test-Path -LiteralPath $OutputZip) { Remove-Item -LiteralPath $OutputZip -Force }
Compress-Archive -Path $StageDir -DestinationPath $OutputZip -CompressionLevel Optimal
if (-not (Test-Path -LiteralPath $OutputZip)) { Fail 'ZIP 生成失败' }

# ------------------------------------------------------------------
# 10. 报告
# ------------------------------------------------------------------
Write-Step '10/10 输出结果'

$zipItem = Get-Item -LiteralPath $OutputZip
$zipHash = Get-FileHash -LiteralPath $OutputZip -Algorithm SHA256
$shaFile = $OutputZip + '.sha256'
Set-Content -LiteralPath $shaFile -Value ($zipHash.Hash.ToLower() + '  ' + $zipItem.Name) -Encoding ASCII

$allFiles = @(Get-ChildItem -LiteralPath $StageDir -Recurse -File)
$totalMB = [math]::Round((($allFiles | Measure-Object -Property Length -Sum).Sum / 1MB), 2)

Write-Host ''
Write-Host 'ZIP 路径 : ' $OutputZip
Write-Host 'ZIP 大小 :' ([math]::Round($zipItem.Length / 1MB, 2)) 'MB'
Write-Host 'SHA256   :' $zipHash.Hash.ToLower()
Write-Host 'SHA256 文件 :' $shaFile
Write-Host ('文件数量 : ' + $allFiles.Count + '（解压后 ' + $totalMB + ' MB）')
Write-Host ''
Write-Host '压缩包顶层结构：'
Get-ChildItem -LiteralPath $StageDir | Sort-Object Name | ForEach-Object {
  if ($_.PSIsContainer) {
    $cnt = @(Get-ChildItem -LiteralPath $_.FullName -Recurse -File).Count
    Write-Host ('  [目录] ' + $_.Name + '  (' + $cnt + ' 个文件)')
  } else {
    Write-Host ('  [文件] ' + $_.Name)
  }
}
Write-Host ''
Write-Host '完成。把 ZIP 发给对方，解压后双击「打开生日礼物.vbs」即可。' -ForegroundColor Green
