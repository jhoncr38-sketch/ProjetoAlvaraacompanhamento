@echo off
rem Ativa este computador com o codigo gerado no sistema (Configuracoes > Prefeitura (taxas) > Ativar o robo).
chcp 65001 >nul
title Robo da Prefeitura - Ativar este computador
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
".venv\Scripts\python.exe" -m robo ativar %*
echo.
pause
