# My-Lover 便携版 · 在桌面创建「打开生日礼物」快捷方式
# 目标指向当前解压目录（不写死任何路径），使用真正的 Windows .lnk 快捷方式。
param(
  [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot

function Finish([int]$Code) {
  if (-not $NoPause) { Read-Host '按回车键关闭窗口' | Out-Null }
  exit $Code
}

try {
  $vbs = Join-Path $here '打开生日礼物.vbs'
  if (-not (Test-Path -LiteralPath $vbs)) {
    Write-Host '找不到「打开生日礼物.vbs」。请把本脚本放在解压后的文件夹里运行。' -ForegroundColor Red
    Finish 1
  }

  $desktop = [Environment]::GetFolderPath('Desktop')
  if (-not $desktop) { throw '无法定位桌面目录。' }
  $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $icon = Join-Path $here 'portable\My-Lover.ico'
  $lnkPath = Join-Path $desktop '打开生日礼物.lnk'
  $wshell = New-Object -ComObject WScript.Shell

  $shortcut = $wshell.CreateShortcut($lnkPath)
  $shortcut.TargetPath = $wscript
  $shortcut.Arguments = '"' + $vbs + '"'
  $shortcut.WorkingDirectory = $here
  $shortcut.Description = 'My-Lover · 打开生日礼物（本地服务）'
  if (Test-Path -LiteralPath $icon) { $shortcut.IconLocation = $icon + ',0' }
  $shortcut.Save()

  Write-Host '已创建桌面快捷方式：' -ForegroundColor Green
  Write-Host ('  ' + $lnkPath)
  Write-Host ''
  Write-Host '以后直接双击桌面上的「打开生日礼物」即可。'
  Write-Host '想关闭后台服务，请双击文件夹里的「关闭生日礼物.vbs」。'
  Finish 0
} catch {
  Write-Host ('创建失败：' + $_.Exception.Message) -ForegroundColor Red
  Finish 1
}
