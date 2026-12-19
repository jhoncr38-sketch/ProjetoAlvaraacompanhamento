@echo off
rem Deixa o robo ligado esperando as buscas pedidas no sistema (navegador escondido).
chcp 65001 >nul
title Robo da Prefeitura - ligado (feche esta janela para desligar)
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
".venv\Scripts\python.exe" -m robo rodar
echo.
pause
