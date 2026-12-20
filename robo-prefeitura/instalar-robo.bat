@echo off
rem Prepara o robo neste computador (Python 3.12 instalado): ambiente, pacotes e navegador do Playwright.
chcp 65001 >nul
title Robo da Prefeitura - Instalar
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" py -3.12 -m venv .venv
".venv\Scripts\python.exe" -m pip install -r requirements-dev.txt
".venv\Scripts\python.exe" -m playwright install chromium
echo.
echo Pronto. Agora ative o robo com ativar-robo.
pause
