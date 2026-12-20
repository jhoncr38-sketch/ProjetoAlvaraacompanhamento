@echo off
rem Gera dist\<versao>\Instalar-Robo-Prefeitura.exe (precisa do Inno Setup 6 neste computador).
chcp 65001 >nul
title Robo da Prefeitura - Gerar instalador
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
".venv\Scripts\python.exe" instalador\gerar.py
echo.
pause
