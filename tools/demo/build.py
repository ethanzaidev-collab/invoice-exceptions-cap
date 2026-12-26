"""Turn a take into an mp4: real timing everywhere except while the model is thinking, which is cut to a moment.

    python tools/demo/build.py var/takes/take1 docs/demo.mp4
"""
import json
import subprocess
import sys
from pathlib import Path

import imageio_ffmpeg

take, out = Path(sys.argv[1]), Path(sys.argv[2]); out.parent.mkdir(parents=True, exist_ok=True)
KEEP = 1.0  # seconds left in of each wait for the model or a worker
d = json.loads((take / "frames.json").read_text()); F, M = d["frames"], d["marks"]
def squeezed(a, b):
    """Length of the stretch a..b on the film, with each wait shrunk to KEEP seconds."""
    length = b - a
    for m in M:
        overlap = max(0.0, min(b, m["to"]) - max(a, m["from"]))
        if overlap and m["to"] - m["from"] > KEEP:
            length -= overlap * (1 - KEEP / (m["to"] - m["from"]))
    return length
FPS = 30
starts, total = [], 0.0
for this, nxt in zip(F, F[1:]):
    starts.append((total, this["file"])); total += max(0.0, squeezed(this["t"], nxt["t"]))
# One picture for each thirtieth of a second, the newest at that time, named again after half a second. The windows differ
# by a few pixels in size. Where that changes, ffmpeg sets its filters up anew, and an fps filter would forget the picture
# it was holding: the film had a hole there. So the missing pictures are filled in by the output (-fps_mode cfr).
lines, at, runs = ["ffconcat version 1.0"], 0, []
for n in range(round(total * FPS)):
    while at + 1 < len(starts) and starts[at + 1][0] <= n / FPS + 1e-9:
        at += 1
    if runs and runs[-1][0] == starts[at][1] and runs[-1][1] < FPS // 2:
        runs[-1][1] += 1
    else:
        runs.append([starts[at][1], 1])
for name, count in runs:
    lines += [f"file '{(take / 'frames' / name).resolve()}'", f"duration {count / FPS:.6f}"]
lines.append(f"file '{(take / 'frames' / F[-1]['file']).resolve()}'")
(take / "list.txt").write_text("\n".join(lines) + "\n")
print(f"recorded {F[-1]['t'] - F[0]['t']:.1f}s -> film {total:.1f}s; waits cut from {sum(m['to'] - m['from'] for m in M):.1f}s to {KEEP * len(M):.1f}s")
cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(take / "list.txt"),
       "-t", f"{total:.3f}",  # the list ends by naming the last frame again, which would otherwise hold it twice as long
       "-vf", "crop=1920:1080:0:0,scale=1920:1080:in_color_matrix=bt601:out_color_matrix=bt709:in_range=pc:out_range=tv,format=yuv420p",
       "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
       "-fps_mode", "cfr", "-r", str(FPS), "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-movflags", "+faststart", "-an", str(out)]
subprocess.run(cmd, check=True)
print(out, f"{out.stat().st_size / 1e6:.1f} MB")

# The film is only good if nothing is missing in it
seen = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-hide_banner", "-i", str(out), "-vf", "showinfo", "-f", "null", "-"], capture_output=True, text=True, check=True)
times = [float(part.split()[0]) for part in seen.stderr.split("pts_time:")[1:]]
holes = [(a, b) for a, b in zip(times, times[1:]) if b - a > 1.5 / FPS]
if holes or abs(times[-1] - total) > 0.1:
    sys.exit(f"The film has holes: {holes}, or ends at {times[-1]} instead of {total:.1f}")
