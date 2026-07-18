"""内置服务启动入口，供开发环境和 PyInstaller 使用。"""

from __future__ import annotations

import argparse
import os
import sys

# PyInstaller 的 windowed 模式不会提供标准输出流，而 Uvicorn 的默认日志配置
# 会读取这些流。将缺失的流指向空设备，确保无控制台 EXE 仍能正常启动。
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

import uvicorn

try:
    from .main import app
except ImportError:
    from main import app


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if args.host != "127.0.0.1":
        raise SystemExit("内置服务只允许绑定 127.0.0.1")
    if not os.environ.get("ANNOTATION_ASR_BACKEND_TOKEN"):
        raise SystemExit("缺少 ANNOTATION_ASR_BACKEND_TOKEN")
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        access_log=False,
        log_level="warning",
    )


if __name__ == "__main__":
    main()
