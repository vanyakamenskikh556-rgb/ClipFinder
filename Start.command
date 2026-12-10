#!/bin/zsh
set -eu
cd -- "${0:A:h}"

port="${CLIP_PORT:-8830}"
url="http://localhost:$port/ClipFinder"
if curl -fsS --max-time 2 "http://localhost:$port/api/version" | grep -Eq '"version"[[:space:]]*:[[:space:]]*24([[:space:]]*}|,)'; then
  open "$url"
  exit 0
fi

runtime="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies"
if [[ -x "$runtime/node/bin/node" ]]; then
  export CLIP_NODE="$runtime/node/bin/node"
fi

if [[ -x ../../work/clip-venv/bin/python ]]; then
  environment=../../work/clip-venv
  export CLIP_MODEL_CACHE="${CLIP_MODEL_CACHE:-../../work/clip-models}"
else
  environment=.venv
fi

if [[ ! -x "$environment/bin/python" ]]; then
  if [[ -x "$runtime/python/bin/python3" ]]; then
    python="$runtime/python/bin/python3"
  else
    python="$(command -v python3.12 || command -v python3.11 || command -v python3 || true)"
  fi
  if [[ -z "$python" ]] || ! "$python" -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
    echo "Для запуска нужен Python 3.10 или новее."
    exit 1
  fi
  "$python" -m venv "$environment"
fi

if ! "$environment/bin/python" -c 'import imageio_ffmpeg, yt_dlp, yt_dlp_ejs, faster_whisper, onnxruntime, streamlink' 2>/dev/null; then
  "$environment/bin/python" -m pip --disable-pip-version-check install -r requirements.txt
fi
exec "$environment/bin/python" -B app.py --open
