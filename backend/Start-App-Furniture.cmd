@echo off
setlocal
pushd "%~dp0" || exit /b 1

if not exist ".env" (
    echo Lipseste backend\.env. Completeaza-l pornind de la .env.example.
    goto :failed
)

where docker.exe >nul 2>&1
if errorlevel 1 (
    echo Docker Desktop nu a fost gasit.
    goto :failed
)

docker.exe info >nul 2>&1
if errorlevel 1 (
    echo Pornesc Docker Desktop...
    docker.exe desktop start --timeout 120 || goto :failed
)

echo Construiesc imaginea aplicatiei...
docker.exe compose build api || goto :failed

echo Pregatesc baza de date si catalogul demo...
docker.exe compose run --rm --no-deps api alembic upgrade head || goto :failed
docker.exe compose run --rm --no-deps api python -m app.cli.setup_checkpoints || goto :failed
docker.exe compose run --rm --no-deps api python -m app.cli.seed || goto :failed

echo Pornesc API-ul si cei trei agenti...
docker.exe compose up -d --no-build --wait --wait-timeout 120 || goto :failed
docker.exe compose ps || goto :failed
echo.
echo API-ul este disponibil la http://127.0.0.1:8000/docs
popd
pause
exit /b 0

:failed
echo.
echo Pornirea a esuat. Verifica mesajul de mai sus.
popd
pause
exit /b 1
