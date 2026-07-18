"""火山引擎录音文件识别 2.0 的提交与轮询封装。"""

from __future__ import annotations

import json
import ssl
import time
import urllib.error
import urllib.request
import uuid

import certifi


SUBMIT_URL = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit"
QUERY_URL = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/query"
SUCCESS = "20000000"
PROCESSING = {"20000001", "20000002"}
RESOURCE_ID = "volc.seedasr.auc"
POLL_INTERVAL_SECONDS = 5.0
MAX_WAIT_SECONDS = 1800.0


def post_json(
    url: str, headers: dict[str, str], body: dict
) -> tuple[dict[str, str], bytes]:
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(url, data=data, method="POST")
    request.add_header("Content-Type", "application/json")
    for key, value in headers.items():
        request.add_header(key, value)

    try:
        ssl_context = ssl.create_default_context(cafile=certifi.where())
        with urllib.request.urlopen(
            request, timeout=60, context=ssl_context
        ) as response:
            return dict(response.headers.items()), response.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code} from {url}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Failed to call {url}: {exc}") from exc


def require_header(headers: dict[str, str], key: str) -> str:
    for header_key, value in headers.items():
        if header_key.lower() == key.lower():
            return value
    return ""


def parse_json_body(body: bytes) -> dict:
    if not body:
        return {}
    return json.loads(body.decode("utf-8"))


def submit_task(*, api_key: str, task_id: str, audio_url: str) -> None:
    headers = {
        "X-Api-Key": api_key,
        "X-Api-Resource-Id": RESOURCE_ID,
        "X-Api-Request-Id": task_id,
    }
    payload = {
        "user": {"uid": "annotation-tool-desktop"},
        "audio": {
            "format": "wav",
            "url": audio_url,
            "codec": "raw",
            "rate": 44100,
            "bits": 16,
            "channel": 2,
        },
        "request": {
            "model_name": "bigmodel",
            "enable_itn": True,
            "enable_punc": True,
            "enable_speaker_info": True,
            "ssd_version": "200",
            "show_utterances": True,
        },
    }
    response_headers, _ = post_json(SUBMIT_URL, headers, payload)
    status = require_header(response_headers, "X-Api-Status-Code")
    message = require_header(response_headers, "X-Api-Message")
    logid = require_header(response_headers, "X-Tt-Logid")
    if status != SUCCESS:
        raise RuntimeError(
            f"submit failed: status={status}, message={message}, logid={logid}"
        )


def query_task(*, api_key: str, task_id: str) -> tuple[str, str, str, dict]:
    headers = {
        "X-Api-Key": api_key,
        "X-Api-Resource-Id": RESOURCE_ID,
        "X-Api-Request-Id": task_id,
        "X-Api-Sequence": "-1",
    }
    response_headers, body = post_json(QUERY_URL, headers, {})
    return (
        require_header(response_headers, "X-Api-Status-Code"),
        require_header(response_headers, "X-Api-Message"),
        require_header(response_headers, "X-Tt-Logid"),
        parse_json_body(body),
    )


def submit_and_wait(*, api_key: str, audio_url: str) -> dict:
    task_id = str(uuid.uuid4())
    submit_task(api_key=api_key, task_id=task_id, audio_url=audio_url)

    deadline = time.monotonic() + MAX_WAIT_SECONDS
    while True:
        status, message, logid, body = query_task(
            api_key=api_key, task_id=task_id
        )
        if status == SUCCESS:
            return body
        if status not in PROCESSING:
            raise RuntimeError(
                f"query failed: status={status}, message={message}, logid={logid}"
            )
        if time.monotonic() >= deadline:
            raise TimeoutError(
                f"task did not finish within {MAX_WAIT_SECONDS} seconds: {task_id}"
            )
        time.sleep(POLL_INTERVAL_SECONDS)
