@echo off
setlocal EnableExtensions DisableDelayedExpansion
title Resellio - local launcher
set "runtime="
set "versionArg="

for /f "delims=" %%P in ('where.exe py.exe 2^>nul') do if not defined runtime call :probe "%%P" -3
for /f "delims=" %%P in ('where.exe python.exe 2^>nul ^| findstr.exe /i /v /l /e /c:"\Microsoft\WindowsApps\python.exe"') do if not defined runtime call :probe "%%P"
for /d %%V in ("%ProgramFiles%\Unity\Hub\Editor\*") do if not defined runtime if exist "%%~fV\Editor\Data\PlaybackEngines\WebGLSupport\BuildTools\Emscripten\python\python.exe" call :probe "%%~fV\Editor\Data\PlaybackEngines\WebGLSupport\BuildTools\Emscripten\python\python.exe"
if not defined runtime if exist "%LocalAppData%\Microsoft\WindowsApps\python.exe" call :probe "%LocalAppData%\Microsoft\WindowsApps\python.exe"

if not defined runtime goto missingPython
set "resellioGuiPort=8000"
if /i "%~1"=="--port" set "resellioGuiPort=%~2"
"%runtime%" %versionArg% -B "%~dp0desktop_launcher.py" --detach --port "%resellioGuiPort%"
if errorlevel 1 goto failed
exit /b 0

:probe
"%~1" %~2 -c "import sys; sys.exit(sys.version_info[:2] < (3, 10))" >nul 2>&1
if errorlevel 1 exit /b 0
set "runtime=%~1"
set "versionArg=%~2"
exit /b 0

:missingPython
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show('Install Python 3.10 or newer from python.org, then open ResellioLauncher.cmd again.','Resellio')"
exit /b 1

:failed
echo.
pause
exit /b 1
