"""Generate Android launcher icons and splash screens from web/public/icon-512.png (our own icon)."""
import pathlib, sys
from PIL import Image
root = pathlib.Path(__file__).resolve().parent.parent
src = Image.open(root / 'web/public/icon-512.png').convert('RGBA')
res = root / 'mobile/android/app/src/main/res'
bg = src.getpixel((4, 4))[:3]
dens = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}
for d, k in dens.items():
    out = res / f'mipmap-{d}'
    n = round(48 * k)
    src.resize((n, n), Image.LANCZOS).save(out / 'ic_launcher.png')
    m = Image.new('RGBA', (n, n), (0, 0, 0, 0)); mask = Image.new('L', (n, n), 0)
    from PIL import ImageDraw
    ImageDraw.Draw(mask).ellipse((0, 0, n - 1, n - 1), fill=255)
    m.paste(src.resize((n, n), Image.LANCZOS), (0, 0), mask); m.save(out / 'ic_launcher_round.png')
    f = round(108 * k); inner = round(72 * k)          # adaptive icon: 72dp safe zone inside 108dp
    fg = Image.new('RGBA', (f, f), bg + (255,)); fg.paste(src.resize((inner, inner), Image.LANCZOS), ((f - inner) // 2,) * 2)
    fg.save(out / 'ic_launcher_foreground.png')
for p in res.glob('drawable*/splash.png'):
    w, h = Image.open(p).size
    s = Image.new('RGB', (w, h), bg); n = min(w, h) // 3
    s.paste(src.resize((n, n), Image.LANCZOS), ((w - n) // 2, (h - n) // 2), src.resize((n, n), Image.LANCZOS)); s.save(p)
(res / 'values/ic_launcher_background.xml').write_text(f'<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#{bg[0]:02X}{bg[1]:02X}{bg[2]:02X}</color>\n</resources>\n')
print('icons ok, background', bg)
