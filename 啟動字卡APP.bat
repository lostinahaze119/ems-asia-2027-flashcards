@echo off
chcp 65001 >nul
echo ====================================================
echo   EMS Asia 2027 創傷初評 XABCDE 英文口說字卡 APP
echo   本機網址：http://localhost:8080
echo   （手機同 Wi-Fi 可用本機 IP:8080 連線，或部署至 GitHub Pages）
echo   按 Ctrl+C 可關閉伺服器
echo ====================================================
start "" "http://localhost:8080"
python -m http.server 8080 --directory "%~dp0app"
