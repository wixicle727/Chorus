@echo off
rem ChorusDesktop — double-click entry point.
rem Opens the native frameless WebView2 Chorus window with custom Material 3 titlebar.
rem Pass a port to override:  ChorusDesktop.cmd 6751
setlocal
set "PORT=%~1"
if "%PORT%"=="" set "PORT=6750"

if exist "%~dp0shell\ChorusDesktopShell.exe" (
  start "" "%~dp0shell\ChorusDesktopShell.exe" --port %PORT%
  exit /b 0
)

start "" wscript.exe "%~dp0ChorusDesktop.vbs" %PORT%
exit /b 0
