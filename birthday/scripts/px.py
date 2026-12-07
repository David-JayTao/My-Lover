"""scripts/px.py — pixel forensics for a screenshot.

usage: python scripts/px.py <png> [x y] [--crop x0 y0 x1 y1 --scale 3 --out f.png]
"""
import sys
from PIL import Image

path = sys.argv[1]
img = Image.open(path).convert("RGB")
W, H = img.size
print(f"{path} {W}x{H}")

args = sys.argv[2:]
if args and args[0] == "--crop":
    x0, y0, x1, y1 = (int(v) for v in args[1:5])
    scale = 2
    out = "crop.png"
    rest = args[5:]
    i = 0
    while i < len(rest):
        if rest[i] == "--scale":
            scale = int(rest[i + 1])
            i += 2
        elif rest[i] == "--out":
            out = rest[i + 1]
            i += 2
        else:
            i += 1
    c = img.crop((x0, y0, x1, y1))
    c = c.resize((c.width * scale, c.height * scale), Image.NEAREST)
    c.save(out)
    print(f"cropped -> {out} ({c.width}x{c.height})")
elif args:
    x, y = int(args[0]), int(args[1])
    print(f"pixel {x},{y} = {img.getpixel((x, y))}")
else:
    # report a coarse luminance map + darkest pixels so washout is obvious
    small = img.resize((24, 15), Image.LANCZOS)
    for y in range(15):
        row = " ".join(f"{small.getpixel((x, y))[0]:3d}" for x in range(24))
        print(row)
    px = list(img.getdata())
    dark = sorted(px, key=lambda p: sum(p))[:5]
    print("darkest pixels:", dark)
