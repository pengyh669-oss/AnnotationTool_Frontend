@echo off
chcp 65001 >nul
title AnnotationTool Frontend
echo ================================
echo   正在启动前端项目...
echo ================================
cd /d "%~dp0"
call npm run dev
pause
