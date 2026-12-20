@echo off
chcp 65001 >nul
rem My-Lover portable: create desktop shortcuts
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0创建桌面快捷方式.ps1"
