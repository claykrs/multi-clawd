# Draws docs/icon.svg: three curved claw marks, sharp at both ends and full
# in the middle, in Claude orange on a dark tile.  python scripts/icon.py
import math
from pathlib import Path


def bezier(p0, p1, p2, t):
    return tuple((1 - t) ** 2 * a + 2 * (1 - t) * t * b + t ** 2 * c for a, b, c in zip(p0, p1, p2))


def claw(p0, p1, p2, width, steps=40):
    left, right = [], []
    for i in range(steps + 1):
        t = i / steps
        x, y = bezier(p0, p1, p2, t)
        # direction of the curve here
        dx = 2 * (1 - t) * (p1[0] - p0[0]) + 2 * t * (p2[0] - p1[0])
        dy = 2 * (1 - t) * (p1[1] - p0[1]) + 2 * t * (p2[1] - p1[1])
        n = math.hypot(dx, dy) or 1
        nx, ny = -dy / n, dx / n
        # sharp at both ends, fullest a little above the middle
        w = width * math.sin(math.pi * t ** 0.85) ** 0.9 / 2
        left.append((x + nx * w, y + ny * w))
        right.append((x - nx * w, y - ny * w))
    pts = left + right[::-1]
    return "M" + " L".join(f"{x:.1f} {y:.1f}" for x, y in pts) + " Z"


marks = [
    claw((50, 18), (40, 58), (24, 104), 11),
    claw((76, 16), (66, 60), (50, 110), 13),
    claw((102, 22), (92, 60), (78, 104), 11),
]
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <title>multi-clawd</title>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#232327"/>
      <stop offset="1" stop-color="#141417"/>
    </linearGradient>
    <linearGradient id="claw" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#F29A74"/>
      <stop offset="1" stop-color="#CF5F38"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="28" fill="url(#bg)"/>
  <g fill="url(#claw)">
{chr(10).join(f'    <path d="{d}"/>' for d in marks)}
  </g>
</svg>
'''
Path(__file__).resolve().parent.parent.joinpath("docs", "icon.svg").write_text(svg, encoding="utf8")
print("wrote docs/icon.svg")
