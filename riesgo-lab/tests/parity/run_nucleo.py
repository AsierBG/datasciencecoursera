# -*- coding: utf-8 -*-
"""Ejecuta nucleo.py sobre las recetas de prueba y guarda las trayectorias en binario.

Uso:  python run_nucleo.py <carpeta_recetas> <carpeta_salida> [nombre ...]

Para cada receta <nombre>.json escribe <nombre>.f64: las matrices (n, H) de todas las
variables, en el orden de la receta, como float64 little-endian por filas. Las
trayectorias que se generan son las de meta.test = { pathStart, pathCount }.
También escribe tiempos.json con los segundos que tardó cada una.
"""
import json
import os
import sys
import time

sys.dont_write_bytecode = True      # no dejar __pycache__ dentro de app/python
AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(AQUI, "..", "..", "app", "python"))

import numpy as np  # noqa: E402
import nucleo  # noqa: E402


def main():
    carpeta, salida = sys.argv[1], sys.argv[2]
    nombres = sys.argv[3:] or sorted(f[:-5] for f in os.listdir(carpeta) if f.endswith(".json"))
    os.makedirs(salida, exist_ok=True)
    tiempos = {}
    for nombre in nombres:
        with open(os.path.join(carpeta, nombre + ".json"), encoding="utf-8") as f:
            receta = json.load(f)
        prueba = receta.get("meta", {}).get("test", {})
        desde = int(prueba.get("pathStart", 0))
        n = int(prueba.get("pathCount", receta["settings"]["nPaths"]))
        t0 = time.perf_counter()
        tray = nucleo.simular(receta, n_trayectorias=n, desde=desde)
        tiempos[nombre] = time.perf_counter() - t0
        with open(os.path.join(salida, nombre + ".f64"), "wb") as f:
            for v in receta["variables"]:
                np.ascontiguousarray(tray[v["symbol"]], dtype="<f8").tofile(f)
    with open(os.path.join(salida, "tiempos.json"), "w", encoding="utf-8") as f:
        json.dump(tiempos, f)


if __name__ == "__main__":
    main()
