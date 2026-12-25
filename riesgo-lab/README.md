# Laboratorio de trayectorias

Aplicación web que genera trayectorias simuladas de variables de mercado (electricidad,
gas, materias primas, futuros). Se cargan históricos en CSV o Excel, la aplicación guía
las decisiones de modelización de cada variable y de su dependencia, y genera N
trayectorias de H puntos a la granularidad de los datos.

Entrega tres cosas:

- **Datos**: las trayectorias en CSV, Excel y JSON.
- **Código Python**: un script que reproduce las mismas cifras (misma receta, misma semilla).
- **Informe metodológico**: qué se decidió en cada paso, con qué evidencia y con qué límites.

Está publicada como artefacto de Claude (privado) y se puede instalar como aplicación de
escritorio desde la app de Claude.

## Estructura

- `app/` — lo que se publica: `index.html`, estilos, bibliotecas vendorizadas, datos de
  ejemplo, el código Python que se entrega (`app/python/`) y el código de la aplicación
  (`app/src/`: `engine/` motor de cálculo, `io/` importación y exportación, `ui/`
  interfaz, `content/` textos didácticos, `worker/` hilo de cálculo).
- `tests/` — pruebas (`node --test "tests/**/*.test.js"`) y generadores de valores de referencia en
  Python (`tests/reference/`).
- `tools/` — servidor local y generación de los datos de ejemplo.
- `ARCHITECTURE.md` — contratos entre módulos: modelo de datos, generador aleatorio,
  receta y algoritmo de simulación.

## Uso en local

```
node tools/serve.mjs 8765      # http://127.0.0.1:8765/
node --test "tests/**/*.test.js"   # pruebas del motor
```

No hay paso de compilación: son módulos ES nativos. Fuera de Claude no existen el
asistente ni el guardado en la cuenta; los proyectos se guardan en el navegador.

## Pruebas en navegador

```
node tests/e2e/smoke.mjs --example [--mobile] [--dark]   # recorre las pantallas y hace capturas
node tests/e2e/entregables.e2e.mjs      # descargas y paridad del script de Python con la app
node tests/e2e/persistencia.e2e.mjs     # recarga y exportar/importar proyecto
node tests/e2e/datos.e2e.mjs            # y diagnostico, modelo, validacion, aprender, charts
```

Usan el Chromium y el Playwright ya instalados; las capturas quedan en `tests/.tmp/`.

## Manual de uso

`app/manual/index.html` es el manual para quien usa la aplicación (qué hace cada paso, cómo
cargar datos, cómo leer los resultados, casos prácticos y resolución de problemas), con
capturas reales en `app/manual/img/`. Vive dentro de `app/` porque se publica con la
aplicación, que lo muestra en su pantalla **Manual** (`src/ui/screens/manual.js`): se abre
desde el carril y, desde el cuaderno de cada paso, directamente por su apartado.
`manual/Manual_Laboratorio_de_trayectorias.html` es el mismo manual en un solo archivo, con
las imágenes dentro, para abrirlo sin conexión o enviarlo.

```
node tools/manual_capturas.mjs     # rehace las capturas a partir de la aplicación
python3 tools/build_manual.py      # las pasa a WebP, anota sus medidas y monta el archivo único
node tests/e2e/manual.e2e.mjs      # comprueba la pantalla Manual
```

Además de ir dentro de la aplicación, el manual está publicado como artefacto aparte
(`app/manual/index.html` como `index.html`, más `img/`).

## Publicación

Se publica como artefacto todo lo que hay bajo `app/` salvo `app/dev/`. Capacidades
declaradas: asistente (`sample`), descargas (`downloads`), almacenamiento (`db`, `user`),
interfaz propia (`ui`) y escritorio (`desktop`). Fuera de Claude la página funciona igual,
sin asistente y guardando en el navegador.

## Reproducibilidad

El motor de la aplicación (JavaScript) y el script de Python implementan el mismo
algoritmo sobre el mismo generador aleatorio basado en contador (Philox4x32-10). Las
pruebas de `tests/parity/` comparan ambas salidas cifra a cifra.

## Datos de ejemplo

- `spot_es_*.csv`: precio del mercado diario español (fuente: REE, apidatos.ree.es).
- `futuros_sinteticos.csv`: tres futuros **simulados** con volatilidad GARCH, colas t y
  correlación conocida; no son precios reales.
