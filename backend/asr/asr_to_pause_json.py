"""将火山 ASR 返回结果转换为带停顿和抢接标注的语料。"""

from typing import Optional


PUNCTUATIONS = set("，。！？")
NON_WORD_CHARACTERS = PUNCTUATIONS | {"、"}


def split_utterance(utterance: dict) -> list[dict]:
    speaker = utterance["additions"]["speaker"]
    text = utterance["text"]
    words = [
        word
        for word in utterance["words"]
        if word["start_time"] != -1 and word["end_time"] != -1
    ]

    def normalize(value: str) -> str:
        return "".join(
            char
            for char in value
            if char not in NON_WORD_CHARACTERS and not char.isspace()
        )

    rebuilt_text = "".join(word["text"] for word in words)
    if normalize(rebuilt_text) != normalize(text):
        raise ValueError(
            "文字与词级时间戳无法对齐：\n"
            f"words 重建文本：{rebuilt_text}\n"
            f"原始文本：{text}"
        )

    result: list[dict] = []
    word_index = 0
    buffer_words: list[dict] = []
    buffer_text: list[str] = []
    for char in text:
        if char in PUNCTUATIONS:
            if buffer_words:
                result.append(
                    {
                        "speaker": speaker,
                        "start_time": buffer_words[0]["start_time"],
                        "end_time": buffer_words[-1]["end_time"],
                        "text": "".join(buffer_text),
                    }
                )
                buffer_words, buffer_text = [], []
            continue
        if char == "、":
            buffer_text.append(char)
            continue
        if word_index >= len(words):
            break
        word = words[word_index]
        buffer_words.append(word)
        buffer_text.append(word["text"])
        word_index += 1

    if buffer_words:
        result.append(
            {
                "speaker": speaker,
                "start_time": buffer_words[0]["start_time"],
                "end_time": buffer_words[-1]["end_time"],
                "text": "".join(buffer_text),
            }
        )
    return result


def format_time(milliseconds: int) -> str:
    seconds = int(milliseconds) // 1000
    return f"{seconds // 60:02d}:{seconds % 60:02d}"


def pause_tag(gap_ms: int) -> Optional[str]:
    if gap_ms <= 0:
        return ""
    if gap_ms <= 200:
        return "(.)"
    if gap_ms <= 500:
        return "(-)"
    if gap_ms <= 800:
        return "(--)"
    if gap_ms <= 1000:
        return "(---)"
    return None


def build_output(utterances: list[dict]) -> list[dict]:
    utterances = sorted(utterances, key=lambda item: int(item["start_time"]))
    prefixes = ["" for _ in utterances]
    suffixes = ["" for _ in utterances]
    equal_links: set[int] = set()

    for index, (current, following) in enumerate(zip(utterances, utterances[1:])):
        gap_ms = int(following["start_time"]) - int(current["end_time"])
        if (
            str(current["speaker"]) != str(following["speaker"])
            and 0 <= gap_ms <= 50
        ):
            suffixes[index] += "="
            prefixes[index + 1] += "="
            equal_links.add(index)

    output = []
    for index, utterance in enumerate(utterances):
        text = f"{prefixes[index]}{utterance['text']}{suffixes[index]}"
        if index < len(utterances) - 1 and index not in equal_links:
            gap_ms = int(utterances[index + 1]["start_time"]) - int(
                utterance["end_time"]
            )
            tag = pause_tag(gap_ms)
            text += f"\n({gap_ms / 1000:.1f})" if tag is None else tag
        output.append(
            {
                "time": format_time(utterance["start_time"]),
                "speaker": str(utterance["speaker"]),
                "text": text,
            }
        )
    return output


def asr_dict_to_pause_output(asr_data: dict) -> list[dict]:
    segments: list[dict] = []
    for utterance in asr_data["result"]["utterances"]:
        segments.extend(split_utterance(utterance))
    return build_output(segments)
