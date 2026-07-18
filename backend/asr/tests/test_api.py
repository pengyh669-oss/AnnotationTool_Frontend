import os

from fastapi.testclient import TestClient

import main as backend_main


TOKEN = "test-local-token"


def client() -> TestClient:
    os.environ["ANNOTATION_ASR_BACKEND_TOKEN"] = TOKEN
    return TestClient(backend_main.app)


def auth_headers() -> dict[str, str]:
    return {"X-Annotation-Backend-Token": TOKEN}


def minimal_asr_result() -> dict:
    return {
        "result": {
            "utterances": [
                {
                    "additions": {"speaker": "1"},
                    "text": "你好。",
                    "words": [
                        {"text": "你", "start_time": 0, "end_time": 100},
                        {"text": "好", "start_time": 100, "end_time": 200},
                    ],
                }
            ]
        }
    }


def test_health_requires_local_token() -> None:
    test_client = client()
    assert test_client.get("/health").status_code == 401
    assert test_client.get("/health", headers=auth_headers()).json() == {
        "status": "ok"
    }


def test_pause_json_returns_annotations(monkeypatch) -> None:
    monkeypatch.setattr(
        backend_main, "submit_and_wait", lambda **_kwargs: minimal_asr_result()
    )
    response = client().post(
        "/asr/pause-json",
        headers=auth_headers(),
        json={"api_key": "key", "audio_url": "https://example.com/audio.wav"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "status": "success",
        "count": 1,
        "annotations": [{"time": "00:00", "speaker": "1", "text": "你好"}],
    }


def test_pause_json_maps_timeout(monkeypatch) -> None:
    def timeout(**_kwargs):
        raise TimeoutError()

    monkeypatch.setattr(backend_main, "submit_and_wait", timeout)
    response = client().post(
        "/asr/pause-json",
        headers=auth_headers(),
        json={"api_key": "key", "audio_url": "https://example.com/audio.wav"},
    )

    assert response.status_code == 504
    assert response.json()["detail"] == "火山 ASR 任务等待超时"


def test_pause_json_rejects_extra_fields() -> None:
    response = client().post(
        "/asr/pause-json",
        headers=auth_headers(),
        json={
            "api_key": "key",
            "audio_url": "https://example.com/audio.wav",
            "output_json_path": "C:/unexpected.json",
        },
    )
    assert response.status_code == 422
