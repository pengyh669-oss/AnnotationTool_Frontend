"""Praat-backed waveform extraction for AnnotationTool.

Praat/Parselmouth is the only component that reads the samples used to build
the waveform. FFmpeg is used solely as an input-format adapter when Praat
cannot open a compressed container directly.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
from typing import Any

import numpy as np
import parselmouth


DEFAULT_PEAKS_PER_SECOND = 400
DEFAULT_MIN_PEAKS = 800
DEFAULT_MAX_PEAKS = 720_000


class PraatWaveformError(RuntimeError):
    """Raised when Praat cannot produce a waveform for an audio file."""


def _read_with_praat(audio_path: Path) -> parselmouth.Sound:
    try:
        return parselmouth.Sound(str(audio_path))
    except Exception as direct_error:
        ffmpeg_path = os.environ.get("ANNOTATION_FFMPEG_PATH", "").strip()
        if not ffmpeg_path or not Path(ffmpeg_path).is_file():
            raise PraatWaveformError(
                f"Praat 无法读取该音频格式，且未找到 FFmpeg 格式适配器：{direct_error}"
            ) from direct_error

        with tempfile.TemporaryDirectory(prefix="annotation-praat-") as temp_root:
            wav_path = Path(temp_root) / "praat-input.wav"
            converted = subprocess.run(
                [
                    ffmpeg_path,
                    "-v",
                    "error",
                    "-y",
                    "-i",
                    str(audio_path),
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-c:a",
                    "pcm_s16le",
                    str(wav_path),
                ],
                capture_output=True,
                text=True,
                timeout=30 * 60,
                check=False,
                creationflags=(
                    subprocess.CREATE_NO_WINDOW
                    if os.name == "nt" and hasattr(subprocess, "CREATE_NO_WINDOW")
                    else 0
                ),
            )
            if converted.returncode != 0 or not wav_path.is_file():
                detail = converted.stderr.strip() or "未知格式转换错误"
                raise PraatWaveformError(
                    f"Praat 无法读取音频，FFmpeg 格式适配也失败：{detail}"
                ) from direct_error
            try:
                return parselmouth.Sound(str(wav_path))
            except Exception as converted_error:
                raise PraatWaveformError(
                    f"Praat 无法读取格式适配后的 WAV：{converted_error}"
                ) from converted_error


def _channel_peaks(samples: np.ndarray, peak_count: int) -> list[float]:
    frame_count = int(samples.size)
    magnitudes = np.abs(samples)

    if peak_count >= frame_count:
        sample_positions = np.linspace(0, frame_count - 1, peak_count)
        peaks = np.interp(
            sample_positions,
            np.arange(frame_count, dtype=np.float64),
            magnitudes,
        )
    else:
        boundaries = np.linspace(0, frame_count, peak_count + 1, dtype=np.int64)
        starts = boundaries[:-1]
        peaks = np.maximum.reduceat(magnitudes, starts)

    return np.clip(np.round(peaks, 4), 0.0, 1.0).tolist()


def generate_praat_waveform(
    audio_path: str | Path,
    *,
    peaks_per_second: int = DEFAULT_PEAKS_PER_SECOND,
    min_peaks: int = DEFAULT_MIN_PEAKS,
    max_peaks: int = DEFAULT_MAX_PEAKS,
) -> dict[str, Any]:
    """Read an audio file with Praat and return WaveSurfer-ready channel peaks."""

    path = Path(audio_path).resolve()
    if not path.is_file():
        raise PraatWaveformError("未找到需要生成波形的音频文件")
    if peaks_per_second <= 0 or min_peaks <= 0 or max_peaks < min_peaks:
        raise PraatWaveformError("无效的波形采样参数")

    sound = _read_with_praat(path)
    duration = float(sound.duration)
    sample_rate = float(sound.sampling_frequency)
    values = np.asarray(sound.values, dtype=np.float64)

    if (
        not np.isfinite(duration)
        or duration <= 0
        or not np.isfinite(sample_rate)
        or sample_rate <= 0
        or values.ndim != 2
        or values.shape[1] == 0
    ):
        raise PraatWaveformError("Praat 未能从音频中读取有效采样")

    peak_count = min(
        max_peaks,
        max(min_peaks, int(np.ceil(duration * peaks_per_second))),
    )
    # ELAN-style display uses one centered envelope.  Praat remains the sample
    # reader; for multi-channel audio we retain the strongest sample at every
    # frame before reducing it to display peaks.
    merged_samples = np.max(np.abs(values), axis=0)
    peaks = [_channel_peaks(merged_samples, peak_count)]
    if not any(value > 0 for value in peaks[0]):
        # Silence is still a valid waveform, but retaining a non-empty result
        # lets the renderer distinguish it from a failed extraction.
        peaks = [[0.0] * peak_count]

    return {
        "engine": "praat",
        "duration": round(duration, 6),
        "sample_rate": round(sample_rate, 3),
        "channels": 1,
        "peaks": peaks,
    }


def _main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("audio_path")
    parser.add_argument("--ffmpeg")
    args = parser.parse_args()
    if args.ffmpeg:
        os.environ["ANNOTATION_FFMPEG_PATH"] = args.ffmpeg
    print(json.dumps(generate_praat_waveform(args.audio_path), ensure_ascii=False))


if __name__ == "__main__":
    _main()
