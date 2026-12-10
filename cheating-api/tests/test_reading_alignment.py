from app.services.text_alignment import align_text


def test_missing_se_in_vietnamese_reference():
    reference = "Hôm nay chúng ta sẽ tìm hiểu về trí tuệ nhân tạo và ứng dụng trong giáo dục."
    result = align_text(reference, reference.replace(" sẽ", ""))
    assert result["wer"] == 1 / 18
    assert result["errors"] == [
        {"type": "deletion", "reference_token": "sẽ", "recognized_token": None, "position": 5}
    ]


def test_repeated_nay_in_verified_transcript():
    result = align_text("Hôm nay chúng ta", "Hôm nay nay chúng ta")
    assert result["counts"] == {
        "substitutions": 0, "deletions": 0, "insertions": 1, "reference_tokens": 4
    }
    assert result["errors"][0]["recognized_token"] == "nay"


def test_regrade_uses_corrected_transcript(monkeypatch, tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.routes import reading

    from tempfile import NamedTemporaryFile as temporary_file

    def unexpected_asr(*args):
        raise AssertionError("A corrected transcript must reach the alignment step directly")

    monkeypatch.setattr(reading, "transcribe_audio_file", unexpected_asr)
    monkeypatch.setattr(reading, "NamedTemporaryFile", lambda **kwargs: temporary_file(dir=tmp_path, **kwargs))

    app = FastAPI()
    app.include_router(reading.router)
    response = TestClient(app).post("/api/v1/readings", data={
        "reference_text": "Hôm nay chúng ta sẽ học",
        "corrected_transcript": "Hôm nay chúng ta sẽ học",
    }, files={"audio": ("answer.webm", bytes.fromhex("1a45dfa3"), "audio/webm")})
    assert response.status_code == 200, response.text
    assert response.json()["alignment"]["wer"] == 0
    assert response.json()["transcription"]["text"] == "Hôm nay chúng ta sẽ học"
