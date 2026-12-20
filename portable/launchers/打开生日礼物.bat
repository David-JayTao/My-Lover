@echo off
chcp 65001 >nul
rem My-Lover portable: fallback launcher, same as the .vbs file
start "" "%SystemRoot%\System32\wscript.exe" "%~dp0打开生日礼物.vbs"
