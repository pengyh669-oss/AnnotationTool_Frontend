"""AnnotationTool 内置 FastAPI 服务。"""

from __future__ import annotations

import hmac
import os
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field

try:
    from .asr_to_pause_json import asr_dict_to_pause_output
    from .praat_waveform import PraatWaveformError, generate_praat_waveform
    from .volc_asr_wav_submit import submit_and_wait
except ImportError:
    from asr_to_pause_json import asr_dict_to_pause_output
    from praat_waveform import PraatWaveformError, generate_praat_waveform
    from volc_asr_wav_submit import submit_and_wait


app = FastAPI(title="AnnotationTool ASR Backend", docs_url=None, redoc_url=None)


class ASRRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    api_key: str = Field(min_length=1)
    audio_url: str = Field(min_length=1)


class WaveformRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    audio_path: str = Field(min_length=1)


def verify_backend_token(
    x_annotation_backend_token: str = Header(default=""),
) -> None:
    expected = os.environ.get("ANNOTATION_ASR_BACKEND_TOKEN", "")
    if not expected or not hmac.compare_digest(
        x_annotation_backend_token, expected
    ):
        raise HTTPException(status_code=401, detail="无效的本机服务令牌")


@app.get("/health", dependencies=[Depends(verify_backend_token)])
def health() -> dict:
    return {"status": "ok"}


@app.post("/audio/praat-waveform", dependencies=[Depends(verify_backend_token)])
async def create_praat_waveform(request: WaveformRequest) -> dict:
    audio_path = Path(request.audio_path).resolve()
    if not audio_path.is_file():
        raise HTTPException(status_code=404, detail="未找到需要生成波形的音频文件")

    try:
        result = await run_in_threadpool(generate_praat_waveform, audio_path)
    except PraatWaveformError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Praat 波形生成失败：{exc}") from exc

    return {"status": "success", **result}


@app.post("/asr/pause-json", dependencies=[Depends(verify_backend_token)])
async def create_pause_json(request: ASRRequest) -> dict:
    if not request.api_key.strip():
        raise HTTPException(status_code=422, detail="api_key 不能为空白")
    if not request.audio_url.lower().startswith(("http://", "https://")):
        raise HTTPException(
            status_code=422, detail="audio_url 必须是 HTTP 或 HTTPS URL"
        )

    try:
        raw_asr_data = await run_in_threadpool(
            submit_and_wait,
            api_key=request.api_key,
            audio_url=request.audio_url,
        )
        annotations = asr_dict_to_pause_output(raw_asr_data)
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=502, detail=f"ASR 返回结果无法按既有规则处理：{exc}"
        ) from exc
    except TimeoutError as exc:
        raise HTTPException(status_code=504, detail="火山 ASR 任务等待超时") from exc
    except Exception as exc:
        raise HTTPException(
            status_code=502, detail=f"火山 ASR 调用失败：{exc}"
        ) from exc

    return {
        "status": "success",
        "count": len(annotations),
        "annotations": annotations,
    }
