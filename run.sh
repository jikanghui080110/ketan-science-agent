#!/usr/bin/env bash
# 一键启动 Demo：http://127.0.0.1:8787
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8787}"
echo "科探 Demo 启动中：http://127.0.0.1:${PORT}"
echo "按 Ctrl+C 停止服务。"
exec python3 -m uvicorn app.main:app --host 127.0.0.1 --port "${PORT}"
