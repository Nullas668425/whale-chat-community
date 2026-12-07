"""Draw the original, redistributable sample room and character. Requires Pillow."""

from base64 import b64encode
from io import BytesIO
import json
from pathlib import Path

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
NEST = ROOT / "client-assets" / "nest"
PUBLIC = ROOT / "public"
DRAWABLE = ROOT / "android" / "src" / "res" / "drawable-nodpi"


def whale(frame, skin="#3c9dae", belly="#d6eee2"):
    image = Image.new("RGBA", (240, 230))
    draw = ImageDraw.Draw(image)
    y = 24 if frame in {"sit", "sleep", "eat"} else 0
    x = 9 if frame == "step" else 0
    draw.ellipse((31, 180, 213, 188), fill="#22445380")
    draw.ellipse((157 + x, 109 + y, 209 + x, 134 + y), fill=skin)
    draw.ellipse((172 + x, 80 + y, 218 + x, 125 + y), fill=skin)
    draw.ellipse((193 + x, 87 + y, 229 + x, 111 + y), fill=skin)
    draw.ellipse((21 + x, 75 + y, 183 + x, 175 + y), fill=skin)
    draw.ellipse((30 + x, 123 + y, 168 + x, 169 + y), fill=belly)
    draw.ellipse((21 + x, 75 + y, 183 + x, 151 + y), fill=skin)
    draw.ellipse((111 + x, 129 + y, 146 + x, 156 + y), fill="#386b89")
    draw.ellipse((63 + x, 122 + y, 83 + x, 131 + y), fill="#eaa7b2")
    if frame in {"blink", "sleep"}:
        draw.arc((56 + x, 102 + y, 74 + x, 115 + y), 0, 180, fill="#142f48", width=3)
    else:
        draw.ellipse((62 + x, 103 + y, 70 + x, 114 + y), fill="#142f48")
        draw.point((65 + x, 106 + y), fill="white")
    if frame in {"happy", "eat"}:
        draw.ellipse((43 + x, 120 + y, 55 + x, 134 + y), fill="#142f48")
    else:
        draw.arc((40 + x, 116 + y, 55 + x, 129 + y), 0, 165, fill="#234a60", width=2)
    if frame == "sad":
        draw.ellipse((68 + x, 116 + y, 73 + x, 124 + y), fill="#aedced")
    if frame == "eat":
        draw.ellipse((74, 178, 115, 191), fill="#bb8762")
        draw.ellipse((76, 173, 113, 185), fill="#f1dfb6")
    return image


def room(purple=False):
    color = ("#2b2948", "#383557", "#676596", "#b4a9c6") if purple else (
        "#233e50", "#274c50", "#598b87", "#a9cfc4"
    )
    image = Image.new("RGB", (960, 640), color[0])
    draw = ImageDraw.Draw(image)
    for y in range(420):
        tint = int(y / 10)
        draw.line((0, y, 959, y), fill=(35 + tint // 3, (42 if purple else 58) + tint // 2, 75 + tint // 3))
    draw.rectangle((0, 420, 960, 640), fill=color[1])
    for step in range(7):
        draw.line((0, 425 + step * 38, 960, 425 + step * 38), fill=color[0], width=2)
        draw.line((464, 420, step * 175 - 50, 640), fill=color[0], width=2)
    draw.ellipse((238, 466, 698, 597), fill=color[0])
    draw.ellipse((256, 459, 680, 582), fill=color[2])
    draw.ellipse((277, 476, 660, 564), outline=color[3], width=3)
    draw.ellipse((395, 77, 570, 252), fill="#d49672")
    draw.ellipse((406, 88, 559, 241), fill="#19445d")
    draw.ellipse((462, 113, 514, 165), fill="#f6e6b8")
    draw.ellipse((478, 104, 518, 151), fill="#19445d")
    draw.line((483, 88, 483, 241), fill="#538398", width=5)
    draw.line((407, 165, 558, 165), fill="#538398", width=5)
    draw.rounded_rectangle((45, 321, 282, 422), 16, fill="#72506d")
    draw.rounded_rectangle((54, 311, 268, 388), 14, fill="#997990")
    draw.rounded_rectangle((57, 307, 130, 345), 8, fill="#ded0cb")
    draw.rounded_rectangle((136, 313, 275, 385), 12, fill=color[2])
    draw.ellipse((744, 399, 860, 424), fill="#695367")
    draw.rectangle((794, 245, 809, 408), fill="#966e53")
    draw.polygon(((764, 250), (782, 206), (822, 206), (841, 250)), fill="#d9aa78")
    for x, y, radius in [(691, 102, 6), (321, 81, 4), (360, 300, 5), (623, 124, 5), (709, 177, 3)]:
        draw.ellipse((x, y, x + radius, y + radius), fill=color[3])
    return image


def furniture():
    image = Image.new("RGBA", (360, 180))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((44, 70, 82, 169), 9, fill="#5e4a52")
    draw.rounded_rectangle((278, 70, 316, 169), 9, fill="#5e4a52")
    draw.ellipse((8, 46, 352, 101), fill="#584453")
    draw.ellipse((8, 30, 352, 83), fill="#c19172")
    return image


def bowls():
    image = Image.new("RGBA", (1536, 1024))
    draw = ImageDraw.Draw(image)
    for index, (x, y) in enumerate(((105, 40), (847, 40), (105, 535), (847, 535))):
        draw.ellipse((x, y + 118, x + 520, y + 386), fill="#377f9c")
        draw.ellipse((x, y + 90, x + 520, y + 248), fill="#76b4bf")
        if index < 3:
            height = 112 - 25 * index
            draw.ellipse((x + 30, y + 118, x + 489, y + 118 + height), fill="#f7eccd")
        draw.ellipse((x + 211, y + 278, x + 308, y + 322), fill="#b8e1d9")
    return image


def data_url(image, kind="png"):
    buffer = BytesIO()
    image.save(buffer, format=kind.upper())
    return f"data:image/{kind};base64," + b64encode(buffer.getvalue()).decode("ascii")


def main():
    room().save(NEST / "whale_nest_room.jpg", quality=90)
    states = ("stand", "blink", "happy", "sad", "shy", "sleep", "sit", "eat", "walk")
    sheet = Image.new("RGBA", (720, 690))
    for number, name in enumerate(states):
        sheet.paste(whale(name), (number % 3 * 240, number // 3 * 230))
    sheet.save(NEST / "whale_nest_sprites.png")
    for name in ("hold", "spoon"):
        actor = whale("eat")
        if name == "spoon":
            draw = ImageDraw.Draw(actor)
            draw.line((60, 147, 80, 178), fill="#c19b77", width=6)
            draw.ellipse((48, 139, 64, 151), fill="#ecd9b7")
        actor.save(NEST / f"whale_meal_{name}.png")
    furniture().save(NEST / "whale_nest_table.png")
    bowls().save(NEST / "whale_rice_bowl.png")
    icon = Image.new("RGBA", (240, 240), "#163a50")
    icon.alpha_composite(whale("happy"), (0, -5))
    for size in (192, 512):
        icon.resize((size, size), Image.Resampling.LANCZOS).save(PUBLIC / f"icon-{size}.png")
    icon.convert("RGB").save(PUBLIC / "whale.jpg", quality=92)
    (DRAWABLE / "whale_icon.png").write_bytes((PUBLIC / "icon-192.png").read_bytes())
    (DRAWABLE / "whale_portrait.jpg").write_bytes((PUBLIC / "whale.jpg").read_bytes())
    chair = Image.new("RGBA", (100, 85))
    draw = ImageDraw.Draw(chair)
    draw.ellipse((10, 10, 87, 65), fill="#d3ab76")
    draw.rounded_rectangle((18, 33, 84, 66), 7, fill="#c6dca8")
    draw.rectangle((23, 62, 31, 79), fill="#9b7b63")
    draw.rectangle((69, 62, 77, 79), fill="#9b7b63")
    actions = {
        name: [{"image": data_url(whale(name, "#9769af", "#dcd2e9")), "ms": 240}]
        for name in states
    }
    actions["walk"].append({"image": data_url(whale("step", "#9769af", "#dcd2e9")), "ms": 240})
    pack = {
        "version": 1, "name": "紫鲸的月夜房间", "background": data_url(room(True), "jpeg"),
        "actions": actions, "furniture": [{"image": data_url(chair), "x": 84, "y": 68, "width": 13}],
        "table": data_url(furniture()),
    }
    examples = ROOT / "examples"
    examples.mkdir(exist_ok=True)
    (examples / "moonlit-nest.json").write_text(json.dumps(pack, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
