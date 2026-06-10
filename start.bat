@echo off
chcp 65001 >nul
echo 正在启动实验室质量管理系统...
set NODE_PATH=C:\Users\Administrator\.workbuddy\binaries\node\workspace\node_modules
"C:\Users\Administrator\.workbuddy\binaries\node\versions\22.22.2\node.exe" "%~dp0server.js"
pause
