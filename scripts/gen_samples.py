import base64
import json
import os
import urllib.request
import urllib.error
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = ROOT / ".env"
OUT_DIR = ROOT / "samples"
OUT_DIR.mkdir(parents=True, exist_ok=True)

# Load GEMINI_API_KEY from .env
api_key = os.environ.get("GEMINI_API_KEY", "").strip()
if not api_key and ENV_FILE.exists():
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        if line.startswith("GEMINI_API_KEY="):
            api_key = line.split("=", 1)[1].strip()
            break

if not api_key:
    raise RuntimeError("GEMINI_API_KEY not found in environment or .env")

URL = "https://generativelanguage.googleapis.com/v1beta/interactions"

SAMPLES = [
    (
        "01_minimal_female_Kore.wav",
        "Kore",
        "Hurt here?",
        "calm, clear, reassuring paramedic checking a trauma patient on scene",
    ),
    (
        "02_native_female_Kore.wav",
        "Kore",
        "Tell me if it hurts when I press on the back of your neck.",
        "calm, clear, reassuring paramedic speaking gently to a trauma patient",
    ),
    (
        "03_minimal_male_Charon.wav",
        "Charon",
        "Hurt here?",
        "calm, steady, clear male paramedic checking a trauma patient on scene",
    ),
    (
        "04_native_male_Charon.wav",
        "Charon",
        "Tell me if it hurts when I press on the back of your neck.",
        "calm, steady, reassuring male paramedic speaking clearly to a trauma patient",
    ),
]

for filename, voice, text, style in SAMPLES:
    payload = {
        "model": "gemini-3.8-flash-tts",
        "input": [
            {
                "type": "user_input",
                "content": [
                    {
                        "type": "text",
                        "text": text,
                        "annotations": [
                            {
                                "type": "speech_metadata",
                                "style": style,
                            }
                        ],
                    }
                ],
            }
        ],
        "response_format": {"type": "audio"},
        "generation_config": {
            "speech_config": [{"voice": voice}],
        },
    }

    req = urllib.request.Request(
        URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "x-goog-api-key": api_key,
            "Content-Type": "application/json",
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        print(f"ERROR {filename}: HTTP {e.code} -> {err_body}")
        continue

    audio_b64 = None
    for step in data.get("steps", []):
        if step.get("type") == "model_output":
            for item in step.get("content", []):
                if item.get("type") == "audio" and item.get("data"):
                    audio_b64 = item["data"]

    if not audio_b64:
        print(f"ERROR {filename}: No audio in response keys={list(data.keys())}")
        continue

    out_path = OUT_DIR / filename
    out_path.write_bytes(base64.b64decode(audio_b64))
    print(f"OK {out_path} ({out_path.stat().st_size} bytes)")
