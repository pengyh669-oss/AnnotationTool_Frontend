import volc_asr_wav_submit as volc


def test_submit_and_wait_handles_processing_then_success(monkeypatch) -> None:
    monkeypatch.setattr(volc, "submit_task", lambda **_kwargs: None)
    responses = iter(
        [
            ("20000001", "processing", "log-1", {}),
            ("20000000", "ok", "log-2", {"result": {"utterances": []}}),
        ]
    )
    monkeypatch.setattr(volc, "query_task", lambda **_kwargs: next(responses))
    monkeypatch.setattr(volc.time, "sleep", lambda _seconds: None)

    assert volc.submit_and_wait(
        api_key="key", audio_url="https://example.com/audio.wav"
    ) == {"result": {"utterances": []}}


def test_submit_and_wait_maps_provider_failure(monkeypatch) -> None:
    monkeypatch.setattr(volc, "submit_task", lambda **_kwargs: None)
    monkeypatch.setattr(
        volc,
        "query_task",
        lambda **_kwargs: ("45000001", "bad request", "log-id", {}),
    )

    try:
        volc.submit_and_wait(
            api_key="key", audio_url="https://example.com/audio.wav"
        )
    except RuntimeError as error:
        assert "45000001" in str(error)
        assert "log-id" in str(error)
    else:
        raise AssertionError("provider failure should raise RuntimeError")
