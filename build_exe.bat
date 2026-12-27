@echo off
cd /d "%~dp0"
echo ==^> Compilando Creator Console (release, sem terminal)...
call pnpm tauri build --no-bundle
if errorlevel 1 exit /b %errorlevel%

echo ==^> Atualizando CreatorConsole.exe...
copy /y "src-tauri\target\release\creator-console.exe" "CreatorConsole.exe" >nul
if errorlevel 1 (
    echo [AVISO] Feche o CreatorConsole.exe antes de copiar o novo executavel.
    exit /b 1
)

echo.
echo Build concluido com sucesso: %~dp0CreatorConsole.exe
pause
