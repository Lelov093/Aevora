@echo off
setlocal
set "AEVORA_ACTION=Start"
set "AEVORA_CHECK="
if /I "%~1"=="--check" set "AEVORA_CHECK=-Check"
if /I "%~1"=="--init" set "AEVORA_ACTION=Initialize"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -File "%~dp0scripts\aevora-desktop.ps1" -Action %AEVORA_ACTION% %AEVORA_CHECK%
set "AEVORA_EXIT=%ERRORLEVEL%"
if not "%AEVORA_EXIT%"=="0" if "%~1"=="" pause
exit /b %AEVORA_EXIT%
