from __future__ import annotations

import math
import os
import struct
import subprocess
import wave
from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from backend.asr.main import app
from backend.asr.praat_waveform import generate_praat_waveform


def _create_wav(path: Path, duration: float = 0.25, sample_rate: int = 8_000) -> None:
    frame_count = round(duration * sample_rate)
    with wave.open(str(path), "wb") as output:
        output.setnchannels(2)
        output.setsampwidth(2)
        output.setframerate(sample_rate)
        frames = bytearray()
        for index in range(frame_count):
            sample = round(math.sin(index / 12) * 24_000)
            frames.extend(struct.pack("<hh", sample, -sample))
        output.writeframes(frames)


def test_praat_waveform_reads_channels_and_returns_visible_peaks(tmp_path: Path) -> None:
    audio_path = tmp_path / "sample.wav"
    _create_wav(audio_path)

    result = generate_praat_waveform(audio_path)

    assert result["engine"] == "praat"
    assert result["duration"] == 0.25
    assert result["sample_rate"] == 8_000
    assert result["channels"] == 1
    assert len(result["peaks"]) == 1
    assert len(result["peaks"][0]) == 800
    assert any(value > 0 for value in result["peaks"][0])


def test_praat_waveform_uses_fine_grained_peak_density(tmp_path: Path) -> None:
    audio_path = tmp_path / "longer-sample.wav"
    _create_wav(audio_path, duration=3)

    result = generate_praat_waveform(audio_path)

    assert len(result["peaks"][0]) == 1_200


def test_praat_waveform_endpoint_requires_token(
    tmp_path: Path, monkeypatch
) -> None:
    audio_path = tmp_path / "sample.wav"
    _create_wav(audio_path)
    monkeypatch.setenv("ANNOTATION_ASR_BACKEND_TOKEN", "test-token")
    client = TestClient(app)

    unauthorized = client.post(
        "/audio/praat-waveform", json={"audio_path": str(audio_path)}
    )
    assert unauthorized.status_code == 401

    response = client.post(
        "/audio/praat-waveform",
        json={"audio_path": str(audio_path)},
        headers={"X-Annotation-Backend-Token": "test-token"},
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "success"
    assert payload["engine"] == "praat"
    assert payload["peaks"][0]


@pytest.mark.parametrize("extension", ["mp3", "m4a", "aac", "ogg", "flac", "webm"])
def test_praat_waveform_supports_uploaded_audio_formats(
    extension: str, tmp_path: Path, monkeypatch
) -> None:
    source_path = tmp_path / "source.wav"
    audio_path = tmp_path / f"sample.{extension}"
    _create_wav(source_path)
    project_root = Path(__file__).resolve().parents[3]
    ffmpeg_path = project_root / "vendor" / "ffmpeg" / "ffmpeg.exe"
    converted = subprocess.run(
        [
            str(ffmpeg_path),
            "-v",
            "error",
            "-y",
            "-i",
            str(source_path),
            str(audio_path),
        ],
        capture_output=True,
        creationflags=(
            subprocess.CREATE_NO_WINDOW
            if os.name == "nt" and hasattr(subprocess, "CREATE_NO_WINDOW")
            else 0
        ),
        check=False,
    )
    assert converted.returncode == 0, converted.stderr.decode(errors="replace")
    monkeypatch.setenv("ANNOTATION_FFMPEG_PATH", str(ffmpeg_path))

    result = generate_praat_waveform(audio_path)

    assert result["engine"] == "praat"
    assert result["duration"] > 0
    assert result["peaks"][0]
