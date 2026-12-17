import base64
import json
import os
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = ROOT / ".env"
CARDS_JS = ROOT / "app" / "cards.js"
AUDIO_DIR = ROOT / "app" / "audio"
AUDIO_DIR.mkdir(parents=True, exist_ok=True)

api_key = os.environ.get("GEMINI_API_KEY", "").strip()
if not api_key and ENV_FILE.exists():
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        if line.startswith("GEMINI_API_KEY="):
            api_key = line.split("=", 1)[1].strip()
            break

if not api_key:
    raise RuntimeError("GEMINI_API_KEY not found in .env or environment")

raw_js = CARDS_JS.read_text(encoding="utf-8")
m = re.search(r"window\.EMS_CARDS\s*=\s*(\[.*\]);?\s*$", raw_js, re.S)
if not m:
    raise RuntimeError("Could not parse window.EMS_CARDS from cards.js")

json_text = re.sub(r"^\s*//.*$", "", m.group(1), flags=re.M)
json_text = re.sub(r'([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:', r'\1"\2":', json_text)
cards = json.loads(json_text)

URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
VOICE = "Kore"
MODELS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"]

STYLE_MAP = {
    "對患者": "calm, warm, reassuring female paramedic speaking clearly to a trauma patient",
    "對考官": "clear, concise, confident female paramedic speaking to an examiner during an EMS competition",
    "對隊友": "clear, steady, decisive female paramedic giving a short command to teammates on scene",
}

tasks = []
for c in cards:
    cid = c["id"]
    style = STYLE_MAP.get(c["audience"], STYLE_MAP["對考官"])
    tasks.append((cid, "minimal", c["minimal"], AUDIO_DIR / f"{cid}_minimal.wav", style))
    tasks.append((cid, "native", c["native"], AUDIO_DIR / f"{cid}_native.wav", style))

ok = 0
skipped = 0
model_idx = 0

for cid, kind, text, out_path, style in tasks:
    if out_path.exists() and out_path.stat().st_size > 1000:
        skipped += 1
        continue

    while model_idx < len(MODELS):
        model_name = MODELS[model_idx]
        payload = {
            "model": model_name,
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
                "speech_config": [{"voice": VOICE}],
            },
        }

        done_this = False
        daily_exhausted = False
        for attempt in range(1, 4):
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
                audio_b64 = None
                for step in data.get("steps", []):
                    if step.get("type") == "model_output":
                        for item in step.get("content", []):
                            if item.get("type") == "audio" and item.get("data"):
                                audio_b64 = item["data"]
                if not audio_b64:
                    raise RuntimeError("Empty audio payload")
                out_path.write_bytes(base64.b64decode(audio_b64))
                ok += 1
                done_this = True
                print(f"[{skipped+ok}/{len(tasks)}] ({model_name}) OK {out_path.name} ({out_path.stat().st_size}B)", flush=True)
                time.sleep(2.5)
                break
            except urllib.error.HTTPError as e:
                body = e.read().decode("utf-8", errors="replace")
                if e.code == 429 and ("per day" in body.lower() or "perday" in body.lower() or "daily" in body.lower()):
                    print(f"DAILY_LIMIT on {model_name} at {out_path.name}", flush=True)
                    daily_exhausted = True
                    break
                elif e.code == 429:
                    wait = 22 * attempt
                    print(f"429 RPM on {model_name} {out_path.name}, sleeping {wait}s...", flush=True)
                    time.sleep(wait)
                else:
                    print(f"HTTP {e.code} on {out_path.name}: {body[:200]}", flush=True)
                    time.sleep(4)
            except Exception as e:
                print(f"ERR on {out_path.name}: {e}", flush=True)
                time.sleep(4)

        if done_this:
            break
        if daily_exhausted:
            model_idx += 1
            if model_idx < len(MODELS):
                print(f"Switching to {MODELS[model_idx]}...", flush=True)
                continue
            else:
                print(f"ALL_DAILY_QUOTAS_USED. Total now: {skipped+ok}/{len(tasks)}.", flush=True)
                raise SystemExit(0)
        else:
            break

    if model_idx >= len(MODELS):
        break

print(f"SUMMARY: {skipped} skipped, {ok} newly generated, total {skipped+ok}/{len(tasks)}.")
