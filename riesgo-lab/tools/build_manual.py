# -*- coding: utf-8 -*-
"""Monta el manual de uso.

    node tools/manual_capturas.mjs     # (opcional) rehace las capturas, en PNG
    python3 tools/build_manual.py

El manual vive en app/manual/ (index.html + img/), porque se publica dentro de la
aplicación, que lo muestra en su pantalla «Manual». Este script:

- Convierte a WebP las capturas PNG que encuentre en app/manual/img/ (necesita Pillow).
- Anota en app/manual/index.html el ancho y el alto de cada captura, para que la página
  no salte mientras cargan.
- Escribe manual/Manual_Laboratorio_de_trayectorias.html: el mismo manual en un solo
  archivo, con las imágenes dentro, para abrirlo sin conexión o enviarlo.
"""
import base64
import glob
import os
import re
import struct

AQUI = os.path.dirname(os.path.abspath(__file__))
MANUAL = os.path.join(AQUI, "..", "app", "manual")
FUENTE = os.path.join(MANUAL, "index.html")
SALIDA = os.path.join(AQUI, "..", "manual", "Manual_Laboratorio_de_trayectorias.html")
ANCHO_MAXIMO = 1600      # las capturas de pantalla completa se reducen a este ancho


def convertir_png():
    """Pasa a WebP las capturas recién hechas y borra los PNG."""
    pngs = sorted(glob.glob(os.path.join(MANUAL, "img", "*.png")))
    if not pngs:
        return 0
    from PIL import Image  # solo hace falta al rehacer capturas
    for ruta in pngs:
        im = Image.open(ruta).convert("RGB")
        if im.width > ANCHO_MAXIMO + 100:
            im = im.resize((ANCHO_MAXIMO, round(im.height * ANCHO_MAXIMO / im.width)), Image.LANCZOS)
        im.save(ruta[:-4] + ".webp", "WEBP", quality=80, method=6)
        os.remove(ruta)
    return len(pngs)


def medida_webp(datos):
    """Ancho y alto de un WebP (VP8, VP8L o VP8X) sin bibliotecas externas."""
    tipo = datos[12:16]
    if tipo == b"VP8 ":
        ancho, alto = struct.unpack("<HH", datos[26:30])
        return ancho & 0x3FFF, alto & 0x3FFF
    if tipo == b"VP8L":
        b = datos[21:25]
        ancho = 1 + (((b[1] & 0x3F) << 8) | b[0])
        alto = 1 + (((b[3] & 0x0F) << 10) | (b[2] << 2) | ((b[1] & 0xC0) >> 6))
        return ancho, alto
    if tipo == b"VP8X":
        ancho = 1 + int.from_bytes(datos[24:27], "little")
        alto = 1 + int.from_bytes(datos[27:30], "little")
        return ancho, alto
    raise ValueError("WebP no reconocido")


def main():
    nuevas = convertir_png()
    if nuevas:
        print(f"{nuevas} capturas convertidas a WebP")
    with open(FUENTE, encoding="utf-8") as f:
        html = f.read()

    imagenes = {}

    def con_medidas(m):
        ruta = m.group(2)
        with open(os.path.join(MANUAL, ruta), "rb") as f:
            datos = f.read()
        imagenes[ruta] = datos
        ancho, alto = medida_webp(datos)
        resto = re.sub(r'\s(?:width|height)="\d+"', "", m.group(3))
        return f'{m.group(1)}{ruta}" width="{ancho}" height="{alto}"{resto}>'

    html = re.sub(r'(<img src=")(img/[^"]+)"([^>]*)>', con_medidas, html)
    with open(FUENTE, "w", encoding="utf-8") as f:
        f.write(html)

    unico = html
    for ruta, datos in imagenes.items():
        uri = "data:image/webp;base64," + base64.b64encode(datos).decode("ascii")
        unico = unico.replace(f'src="{ruta}"', f'src="{uri}"')
    os.makedirs(os.path.dirname(SALIDA), exist_ok=True)
    with open(SALIDA, "w", encoding="utf-8") as f:
        f.write(unico)

    print(f"{len(imagenes)} capturas · index.html {len(html) // 1024} KB · archivo único {len(unico) // 1024} KB")


if __name__ == "__main__":
    main()
