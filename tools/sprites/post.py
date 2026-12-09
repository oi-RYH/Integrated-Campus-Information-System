# 렌더한 사진을 웹 화면의 그림체로 다시 그림: 굵은 잉크 윤곽선 + 약하게 번진 그림자 (건물 블록과 같은 방식)
# 결과: soldier.png · flag.png (4컷 x 2방향), clerk.png (3컷), car.png (2방향), rocket.png (2컷)
import sys
from PIL import Image, ImageFilter, ImageChops, ImageEnhance
SRC, DST = sys.argv[1], sys.argv[2]
INK = (0x1d, 0x1b, 0x18); SHADOW = (0x6b, 0x52, 0x36)      # --color-ink, --dg-05
OUT = 192; LINE = 6
def redraw(name, shadow=True):
    src = Image.open(f"{SRC}/{name}.png").convert("RGBA")
    a = src.getchannel("A")
    # 렌더의 어두운 명암을 끌어올리고 채도를 높임
    rgb = ImageEnhance.Color(src.convert("RGB").point(lambda v: int(255 * (v / 255) ** 0.62))).enhance(1.9)
    rgb = ImageEnhance.Contrast(rgb).enhance(1.12)
    src = rgb.convert("RGBA"); src.putalpha(a)
    solid = a.point(lambda v: 255 if v > 40 else 0)
    fat = solid.filter(ImageFilter.MaxFilter(LINE * 2 + 1)).filter(ImageFilter.GaussianBlur(1.2))     # 실루엣을 부풀림 = 윤곽선
    line = Image.new("RGBA", src.size, INK + (0,)); line.putalpha(fat)
    moved = Image.new("L", fat.size, 0); moved.paste(fat, (14, 26))          # 밀어낸 그림자 (칸 밖으로 나간 부분이 반대편에 다시 나타나지 않게)
    sh = moved.filter(ImageFilter.GaussianBlur(16)).point(lambda v: int(v * (0.30 if shadow else 0)))
    under = Image.new("RGBA", src.size, SHADOW + (0,)); under.putalpha(sh)
    return Image.alpha_composite(Image.alpha_composite(under, line), src).resize((OUT, OUT), Image.LANCZOS)
def sheet(file, rows, shadow=True):
    im = Image.new("RGBA", (OUT * len(rows[0]), OUT * len(rows)), (0, 0, 0, 0))
    for r, row in enumerate(rows):
        for k, name in enumerate(row): im.alpha_composite(redraw(name, shadow), (OUT * k, OUT * r))
    im.save(f"{DST}/{file}", optimize=True); return im
all = [sheet(f"{p}.png", [[f"{p}-{d}-{f}" for f in range(4)] for d in ("se", "ne")]) for p in ("soldier", "flag")]
all.append(sheet("clerk.png", [[f"clerk-se-{f}" for f in range(3)]])); all.append(sheet("car.png", [["car-se-0", "car-ne-0"]])); all.append(sheet("rocket.png", [["rocket-se-0", "rocket-se-1"]], shadow=False))
prev = Image.new("RGBA", (OUT * 4, sum(i.height for i in all)), (0xf4, 0xeb, 0xe0, 255)); y = 0
for i in all: prev.alpha_composite(i, (0, y)); y += i.height
prev.save(f"{DST}/sprites-preview.png")
