"""Compose App Store screenshots (iPhone 6.3", 1179 x 2556) from the Android store captures.

Run from anywhere: `python3 apps/mobile/store/screenshots/ios-compose.py`. Needs Pillow and
the app fonts in apps/mobile/node_modules (DM Serif Display, Plus Jakarta Sans).
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

# apps/mobile, two levels up from store/screenshots/.
ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / 'store/screenshots'
OUT = ROOT / 'store/screenshots/ios'
FONTS = ROOT / 'node_modules/@expo-google-fonts'
DISPLAY = FONTS / 'dm-serif-display/DMSerifDisplay_400Regular.ttf'
SANS = FONTS / 'plus-jakarta-sans/PlusJakartaSans_600SemiBold.ttf'

W, H = 1179, 2556
GREEN_TOP = (30, 122, 55)    # green 600
GREEN_BOTTOM = (19, 78, 35)  # green 800
CREAM = (250, 245, 237)      # earth 50
STATUS_BAR = 120             # Android status bar height in the 1080 x 1920 captures

SHOTS = {
    'client': [
        ('04-accueil.png', 'Le meilleur du bio local', 'livré chez vous à Cotonou'),
        ('06-boutique.png', 'Des boutiques de confiance', 'producteurs et transformateurs Validés eBio'),
        ('08-fiche-produit.png', 'Chaque produit en détail', 'origine, format, prix en FCFA'),
        ('09-carte.png', 'Les boutiques près de vous', 'sur la carte, en un coup d’œil'),
        ('10-panier.png', 'Commandez en quelques gestes', 'Mobile Money ou espèces à la livraison'),
    ],
    'supplier': [
        ('02-tableau-de-bord.png', 'Votre boutique en un coup d’œil', 'ventes, commandes, avis'),
        ('03-commandes.png', 'Toutes vos commandes', 'acceptez, préparez, suivez'),
        ('04-detail-commande.png', 'Un livreur eBio passe', 'vous préparez, il s’occupe du reste'),
        ('05-mes-produits.png', 'Gérez vos produits', 'prix, stock et photos'),
        ('06-detail-produit.png', 'Mettez-les en valeur', 'des fiches claires pour vos clients'),
    ],
}


def gradient() -> Image.Image:
    base = Image.new('RGB', (W, H), GREEN_TOP)
    draw = ImageDraw.Draw(base)
    for y in range(H):
        t = y / (H - 1)
        color = tuple(round(a + (b - a) * t) for a, b in zip(GREEN_TOP, GREEN_BOTTOM))
        draw.line([(0, y), (W, y)], fill=color)
    return base


def rounded(img: Image.Image, radius: int) -> Image.Image:
    mask = Image.new('L', img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.width - 1, img.height - 1], radius=radius, fill=255)
    out = img.convert('RGBA')
    out.putalpha(mask)
    return out


def centered(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont, y: int, fill) -> int:
    box = draw.textbbox((0, 0), text, font=font)
    width = box[2] - box[0]
    draw.text(((W - width) / 2 - box[0], y), text, font=font, fill=fill)
    return box[3] - box[1]


MAX_TEXT_W = W - 140


def wrap(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont) -> list[str]:
    """Greedy wrap to MAX_TEXT_W: a title never runs off the frame."""
    lines: list[str] = []
    current = ''
    for word in text.split():
        candidate = f'{current} {word}'.strip()
        if draw.textlength(candidate, font=font) <= MAX_TEXT_W or not current:
            current = candidate
        else:
            lines.append(current)
            current = word
    lines.append(current)
    return lines


def compose(src: Path, title: str, subtitle: str, dest: Path) -> None:
    canvas = gradient().convert('RGBA')
    draw = ImageDraw.Draw(canvas)
    title_font = ImageFont.truetype(str(DISPLAY), 96)
    sub_font = ImageFont.truetype(str(SANS), 46)
    title_lines = wrap(draw, title, title_font)
    # Two-line titles start higher so the phone keeps its place.
    y = 120 if len(title_lines) > 1 else 170
    for line in title_lines:
        centered(draw, line, title_font, y, CREAM)
        y += 112
    centered(draw, subtitle, sub_font, y + 18, (197, 230, 207))

    shot = Image.open(src).convert('RGB')
    # The Android status bar goes: the frame starts on the app itself.
    shot = shot.crop((0, STATUS_BAR, shot.width, shot.height))
    target_w = 1060
    target_h = round(shot.height * target_w / shot.width)
    shot = shot.resize((target_w, target_h), Image.LANCZOS)
    phone = rounded(shot, 64)

    top = 500
    shadow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle(
        [(W - target_w) // 2, top + 24, (W + target_w) // 2, top + 24 + target_h], radius=64, fill=(0, 0, 0, 90))
    canvas = Image.alpha_composite(canvas, shadow.filter(ImageFilter.GaussianBlur(28)))
    canvas.alpha_composite(phone, ((W - target_w) // 2, top))
    dest.parent.mkdir(parents=True, exist_ok=True)
    canvas.convert('RGB').save(dest, 'PNG', optimize=True)


def main() -> None:
    for app, shots in SHOTS.items():
        for index, (name, title, subtitle) in enumerate(shots, start=1):
            src = SRC / app / name
            if not src.exists():
                sys.exit(f'missing {src}')
            dest = OUT / app / f'{index:02d}-{Path(name).stem.split("-", 1)[1]}.png'
            compose(src, title, subtitle, dest)
            print(dest.relative_to(ROOT))


if __name__ == '__main__':
    main()
