@echo off
rem Abre o portal para VOCE entrar e guarda o esqueleto das telas (numeros mascarados) para ajustar o robo.
chcp 65001 >nul
title Robo da Prefeitura - Calibragem
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
".venv\Scripts\python.exe" -m robo calibrar
echo.
pause
