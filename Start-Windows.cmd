@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
if not exist ".venv\Scripts\python.exe" (
  py -3.12 -m venv .venv
  if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -c "import imageio_ffmpeg, yt_dlp, yt_dlp_ejs, faster_whisper, onnxruntime, streamlink"
if errorlevel 1 (
  ".venv\Scripts\python.exe" -m pip --disable-pip-version-check install -r requirements.txt
  if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -B launcher.py %*
if errorlevel 1 goto failed
exit /b 0

:failed
echo ClipFinder could not start. Install Python 3.12 x64 and check the messages above.
if /i not "%~1"=="--no-browser" pause
exit /b 1
