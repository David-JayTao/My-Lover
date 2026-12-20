@echo off
chcp 65001 >nul
rem My-Lover portable: fallback close script
start "" "%SystemRoot%\System32\wscript.exe" "%~dp0关闭生日礼物.vbs"
