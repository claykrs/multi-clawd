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
root = Path(__file__).resolve().parent.parent
root.joinpath("docs", "icon.svg").write_text(svg, encoding="utf8")
print("wrote docs/icon.svg")

# the same icon as a 1024 px PNG, for the Claude Code plugin listing
try:
    from PIL import Image, ImageDraw
except ImportError:
    print("Pillow isn't installed; skipped .claude-plugin/icon.png")
else:
    S = 1024
    k = S / 128
    big = 4  # draw larger, then shrink, for smooth edges
    W = S * big

    def gradient(top, bottom):
        img = Image.new("RGBA", (W, W))
        d = ImageDraw.Draw(img)
        for y in range(W):
            t = y / (W - 1)
            d.line([(0, y), (W, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(top, bottom)) + (255,))
        return img

    hexrgb = lambda h: tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))
    out = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    tile = Image.new("L", (W, W), 0)
    ImageDraw.Draw(tile).rounded_rectangle([0, 0, W - 1, W - 1], radius=round(28 * k * big), fill=255)
    out.paste(gradient(hexrgb("#232327"), hexrgb("#141417")), (0, 0), tile)
    claws = Image.new("L", (W, W), 0)
    draw = ImageDraw.Draw(claws)
    for d in marks:
        pts = [tuple(float(v) * k * big for v in p.split()) for p in d[1:-2].split(" L")]
        draw.polygon(pts, fill=255)
    out.paste(gradient(hexrgb("#F29A74"), hexrgb("#CF5F38")), (0, 0), claws)
    out.resize((S, S), Image.LANCZOS).save(root / ".claude-plugin" / "icon.png")
    print("wrote .claude-plugin/icon.png")
