import pytest

from asr_to_pause_json import build_output, pause_tag, split_utterance


def word(text: str, start: int, end: int) -> dict:
    return {"text": text, "start_time": start, "end_time": end}


def test_split_utterance_uses_punctuation_boundaries() -> None:
    utterance = {
        "additions": {"speaker": "1"},
        "text": "你好，世界。",
        "words": [
            word("你", 0, 100),
            word("好", 100, 200),
            word("世", 400, 500),
            word("界", 500, 600),
        ],
    }

    assert split_utterance(utterance) == [
        {"speaker": "1", "start_time": 0, "end_time": 200, "text": "你好"},
        {"speaker": "1", "start_time": 400, "end_time": 600, "text": "世界"},
    ]


@pytest.mark.parametrize(
    ("gap_ms", "expected"),
    [
        (0, ""),
        (1, "(.)"),
        (200, "(.)"),
        (201, "(-)"),
        (500, "(-)"),
        (501, "(--)"),
        (800, "(--)"),
        (801, "(---)"),
        (1000, "(---)"),
        (1001, None),
    ],
)
def test_pause_thresholds(gap_ms: int, expected: str | None) -> None:
    assert pause_tag(gap_ms) == expected


def test_build_output_marks_cross_speaker_latching() -> None:
    output = build_output(
        [
            {"speaker": "1", "start_time": 0, "end_time": 1000, "text": "第一句"},
            {"speaker": "2", "start_time": 1030, "end_time": 2000, "text": "第二句"},
        ]
    )

    assert output[0]["text"] == "第一句="
    assert output[1]["text"] == "=第二句"


def test_build_output_formats_long_pause() -> None:
    output = build_output(
        [
            {"speaker": "1", "start_time": 0, "end_time": 1000, "text": "前"},
            {"speaker": "1", "start_time": 2500, "end_time": 3000, "text": "后"},
        ]
    )

    assert output[0]["text"] == "前\n(1.5)"


def test_split_utterance_rejects_timestamp_text_mismatch() -> None:
    with pytest.raises(ValueError, match="无法对齐"):
        split_utterance(
            {
                "additions": {"speaker": "1"},
                "text": "你好",
                "words": [word("再", 0, 100), word("见", 100, 200)],
            }
        )
