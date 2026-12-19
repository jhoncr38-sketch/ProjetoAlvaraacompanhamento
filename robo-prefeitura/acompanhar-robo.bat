@echo off
rem Igual ao iniciar-robo, mas mostra o navegador para acompanhar (homologacao).
chcp 65001 >nul
title Robo da Prefeitura - acompanhando (feche esta janela para desligar)
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
".venv\Scripts\python.exe" -m robo rodar --ver
echo.
pause
