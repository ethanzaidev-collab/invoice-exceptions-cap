"""Stills of a take on sheets, one every few seconds of film, to look at before encoding.

    python tools/demo/sheet.py var/takes/take1 [seconds between stills]
"""
import json
import sys
from pathlib import Path

take = Path(sys.argv[1]); step = float(sys.argv[2]) if len(sys.argv) > 2 else 4.0
KEEP = 1.0  # as in build.py
d = json.loads((take / "frames.json").read_text()); F, M = d["frames"], d["marks"]
def squeezed(a, b):
    length = b - a
    for m in M:
        overlap = max(0.0, min(b, m["to"]) - max(a, m["from"]))
        if overlap and m["to"] - m["from"] > KEEP:
            length -= overlap * (1 - KEEP / (m["to"] - m["from"]))
    return length
film, at = 0.0, []
for this, nxt in zip(F, F[1:]):
    at.append((film, this["file"])); film += max(0.0, squeezed(this["t"], nxt["t"]))
print("film", round(film, 1), "s | waits:", [round(m["to"] - m["from"], 1) for m in M])
picks = [max((x for x in at if x[0] <= t), key=lambda x: x[0]) for t in [i * step + step / 2 for i in range(int(film / step))]]
(take / "picks.json").write_text(json.dumps([name for _, name in picks]))
try:
    from PIL import Image
except ImportError:  # the names of the stills are in picks.json; put them on sheets wherever Pillow is
    sys.exit(f"{len(picks)} stills named in {take / 'picks.json'}; Pillow is not installed here")
cols, per = 3, 12
for number in range(0, len(picks), per):
    part = picks[number:number + per]; rows = -(-len(part) // cols)
    sheet = Image.new("RGB", (cols * 640, rows * 360), "white")
    for i, (_, name) in enumerate(part):
        sheet.paste(Image.open(take / "frames" / name).crop((0, 0, 1920, 1080)).resize((640, 360)), ((i % cols) * 640, (i // cols) * 360))
    sheet.save(take / f"sheet{number // per + 1}.jpg", quality=85)
print(len(picks), "stills on", -(-len(picks) // per), "sheets")
