@echo off
rem Laedt die Website (archeryprecisionsuite.app) zu Cloudflare hoch.
rem Einfach doppelklicken. Beim allerersten Mal ggf. vorher: npx wrangler login
cd /d "%~dp0"
set WRANGLER_HIDE_BANNER=true
echo Lade die Website hoch ...
echo.
call npx --yes wrangler@latest deploy
echo.
if errorlevel 1 (
  echo *** Das Hochladen hat NICHT geklappt - Meldung oben lesen oder Claude fragen. ***
) else (
  echo Fertig - die Seite ist online: https://archeryprecisionsuite.app
)
echo.
pause
