/**
 * core/special.js — funciones especiales (sin dependencias, sin reservas de memoria).
 *
 * Todas son funciones puras de números a número. Argumentos fuera del dominio → NaN.
 * Validadas en tests/engine/special.test.js contra scipy.special y contra un árbitro
 * independiente en aritmética decimal de 60+ dígitos (tests/reference/gen_core_a.py).
 *
 * ── Normal ────────────────────────────────────────────────────────────────────────────
 *   erf(x), erfc(x)            función de error y complementaria (Cody; erfc exacta en la
 *                              cola hasta x ≈ 26,5).
 *   normPdf(x)                 densidad N(0,1).
 *   normCdf(x)                 Φ(x) (Cody, el algoritmo de `pnorm` de R). Precisa en ambas
 *                              colas: Φ(−37) ≈ 5,7e-300 sale con 15 dígitos. Para la cola
 *                              derecha usa normCdf(−x), no 1 − normCdf(x).
 *   normInv(p)                 Φ⁻¹(p): exactamente AS241 de Wichura (PPND16), mismos
 *                              coeficientes y mismo orden de operaciones que el original:
 *                                |p − ½| ≤ 0,425:  q·NUM(r)/DEN(r), r = 0,180625 − q², q = p − ½
 *                                si no: r = √(−ln(mín(p, 1−p))); NUM(r − 1,6)/DEN(r − 1,6) si
 *                                r ≤ 5, y NUM(r − 5)/DEN(r − 5) si r > 5; signo de q.
 *                              p = 0 → −∞, p = 1 → +∞.
 *
 * ── Gamma ─────────────────────────────────────────────────────────────────────────────
 *   lgamma(x)                  ln|Γ(x)| (x ≤ 0 por reflexión; polos → +∞).
 *   lbeta(a, b)                ln B(a, b), a, b > 0 (sin cancelación con parámetros dispares).
 *   digamma(x), trigamma(x)    ψ(x) y ψ′(x).
 *   gammaP(a, x), gammaQ(a, x) gamma incompleta regularizada inferior / superior
 *                              (a > 0, x ≥ 0). OJO al orden: primero la forma `a`.
 *   gammaInv(p, a)             x tal que gammaP(a, x) = p   (= scipy.special.gammaincinv(a, p)).
 *   gammaInvQ(q, a)            x tal que gammaQ(a, x) = q (cola superior, sin pérdida de
 *                              precisión cuando q es diminuto).
 *
 * ── Beta ──────────────────────────────────────────────────────────────────────────────
 *   betaI(x, a, b)             beta incompleta regularizada I_x(a, b), 0 ≤ x ≤ 1.
 *   betaIc(x, a, b)            complementaria 1 − I_x(a, b), calculada sin cancelación.
 *   betaInv(p, a, b)           x tal que I_x(a, b) = p.
 *   betaInvQ(q, a, b)          x tal que 1 − I_x(a, b) = q.
 *
 * ── Atajos para contrastes (p-valores y valores críticos) ─────────────────────────────
 *   tCdf(x, nu), tInv(p, nu)           t de Student con nu > 0 grados de libertad.
 *   chi2Cdf(x, k), chi2Sf(x, k), chi2Inv(p, k)   ji-cuadrado (Sf = 1 − Cdf, cola derecha).
 *   fCdf(x, d1, d2), fSf(x, d1, d2), fInv(p, d1, d2)   F de Fisher–Snedecor.
 *   kolmogorovSf(lambda)               P(K > λ) de la distribución límite de Kolmogorov
 *                                      (p-valor asintótico del contraste KS con λ = √n·D).
 *   poissonCdf(k, lambda)              P(N ≤ k), N ~ Poisson(λ) (= Q(⌊k⌋+1, λ); k < 0 → 0).
 *   poissonPmf(k, lambda)              P(N = k) (0 si k no es un entero ≥ 0).
 *
 * ── Piezas de bajo nivel (las usa dist.js; estilo nmath de R) ─────────────────────────
 *   stirlerr(n)                ln Γ(n+1) − [½ln(2πn) + n·ln n − n]  (error de Stirling)
 *   bd0(x, np)                 x·ln(x/np) + np − x, estable cuando x ≈ np
 *   logPoisRaw(x, lambda)      ln[λ^x e^{−λ} / Γ(x+1)]  (x ≥ 0 real)
 *   logBinomRaw(x, n, p, q)    ln[Γ(n+1)/(Γ(x+1)Γ(n−x+1)) p^x q^{n−x}]  (x, n reales, q = 1−p)
 *
 * Algoritmos: gamma incompleta = serie (x < a+1) o fracción continua de Lentz, con el
 * prefactor x^a e^{−x}/Γ(a+1) en la forma de Loader (sin cancelación con a grande). Beta
 * incompleta = fracción continua BFRAC de TOMS 708 (Didonato y Morris), que recibe x, 1−x
 * y λ = a − (a+b)x sin restas que cancelen, con el prefactor también en forma de Loader.
 * Inversas = iteración de Halley con intervalo de salvaguarda sobre el logaritmo de la
 * cola pequeña; las raíces diminutas (< 1e-17) salen del término dominante.
 *
 * Precisión medida (peor caso de las rejillas de test; relativo salvo indicación):
 *   erf 3e-16 · erfc 4e-15 · normCdf 5e-16 (frente al árbitro decimal, hasta x = −37) ·
 *   normInv 9e-16 frente a scipy.ndtri; idéntica bit a bit a la transcripción Python de
 *   PPND16 salvo cuando Math.log de V8 y log de la libm difieren en el último bit (4e-16) ·
 *   lgamma 5e-16 (también junto a sus ceros x = 1, 2) · lbeta 2e-15 · digamma 1e-15 ·
 *   gammaP/gammaQ 3e-13 y betaI/betaIc 2e-13 frente al árbitro decimal, con a, b de 0,1 a
 *   1e4 y colas hasta 1e-250 · gammaInv 2e-13 · betaInv: residuo < 1e-14 en probabilidad ·
 *   tCdf 8e-15 (formas cerradas) · tInv 3e-14 con nu de 0,5 a 1e7 y p de 1e-300 a 1 − 1e-10 ·
 *   chi2Cdf/chi2Sf 1e-12 · fCdf 1e-13 · kolmogorovSf 1e-15 · poissonCdf 2e-13 · poissonPmf 5e-14.
 * Límites conocidos: el coste de gammaP/gammaQ y betaI crece como √a (a = 1e6 → miles de
 * iteraciones); con a > 1e5 no se ha medido la precisión. normCdf(x) con x > 8,3 vale 1.
 */

const LN_SQRT_2PI = 0.9189385332046727;   // ln √(2π)
const LN_2PI = 1.8378770664093456;        // ln 2π
const INV_SQRT_2PI = 0.3989422804014327;  // 1/√(2π)
const INV_SQRT_PI = 0.5641895835477563;   // 1/√π
const ONE_MINUS_EULER = 0.42278433509846713;
const LN_PI = 1.1447298858494002;            // ln π
const TINY = 1e-300;

// ═════════════════════════════════════════════════════════════════════════════════════
// Función de error (W. J. Cody, 1969: aproximaciones racionales de Chebyshev, CALERF)
// ═════════════════════════════════════════════════════════════════════════════════════

/** erf(x) para |x| ≤ 0,46875. */
function erfSmall(x) {
  const y = Math.abs(x);
  const s = y > 1.11e-16 ? x * x : 0;
  const num = ((((1.85777706184603153e-1 * s + 3.16112374387056560) * s + 1.13864154151050156e2) * s +
    3.77485237685302021e2) * s + 3.20937758913846947e3);
  const den = ((((s + 2.36012909523441209e1) * s + 2.44024637934444173e2) * s +
    1.28261652607737228e3) * s + 2.84423683343917062e3);
  return x * num / den;
}

/** erfc(y) para y > 0,46875 (y positivo). */
function erfcLarge(y) {
  let r;
  if (y <= 4) {
    const num = ((((((((2.15311535474403846e-8 * y + 5.64188496988670089e-1) * y + 8.88314979438837594) * y +
      6.61191906371416295e1) * y + 2.98635138197400131e2) * y + 8.81952221241769090e2) * y +
      1.71204761263407058e3) * y + 2.05107837782607147e3) * y + 1.23033935479799725e3);
    const den = ((((((((y + 1.57449261107098347e1) * y + 1.17693950891312499e2) * y + 5.37181101862009858e2) * y +
      1.62138957456669019e3) * y + 3.29079923573345963e3) * y + 4.36261909014324716e3) * y +
      3.43936767414372164e3) * y + 1.23033935480374942e3);
    r = num / den;
  } else {
    if (y >= 27.3) return 0;
    const s = 1 / (y * y);
    const num = (((((1.63153871373020978e-2 * s + 3.05326634961232344e-1) * s + 3.60344899949804439e-1) * s +
      1.25781726111229246e-1) * s + 1.60837851487422766e-2) * s + 6.58749161529837803e-4);
    const den = (((((s + 2.56852019228982242) * s + 1.87295284992346725) * s + 5.27905102951428412e-1) * s +
      6.05183413124413191e-2) * s + 2.33520497626869185e-3);
    r = (INV_SQRT_PI - s * num / den) / y;
  }
  // exp(−y²) en dos factores para no perder dígitos en y² (truco de Cody).
  const ysq = Math.trunc(y * 16) / 16;
  const del = (y - ysq) * (y + ysq);
  return Math.exp(-ysq * ysq) * Math.exp(-del) * r;
}

/** Función de error erf(x) = 2/√π ∫₀ˣ e^{−t²} dt. */
export function erf(x) {
  if (x !== x) return NaN;
  const y = Math.abs(x);
  if (y <= 0.46875) return erfSmall(x);
  const c = erfcLarge(y);
  return x > 0 ? 1 - c : c - 1;
}

/** Función de error complementaria erfc(x) = 1 − erf(x), precisa en la cola derecha. */
export function erfc(x) {
  if (x !== x) return NaN;
  const y = Math.abs(x);
  if (y <= 0.46875) return 1 - erfSmall(x);
  const c = erfcLarge(y);
  return x > 0 ? c : 2 - c;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Normal estándar
// ═════════════════════════════════════════════════════════════════════════════════════

/** Densidad de la normal estándar. */
export function normPdf(x) {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x);
}

/**
 * Función de distribución de la normal estándar Φ(x) (algoritmo de Cody, el de `pnorm` de R).
 * Error relativo ~1e-15 también en la cola izquierda lejana (hasta x ≈ −38,4).
 */
export function normCdf(x) {
  if (x !== x) return NaN;
  const y = Math.abs(x);
  if (y <= 0.67448975) {
    const s = y > 1.11e-16 ? x * x : 0;
    const num = ((((0.065682337918207449113 * s + 2.2352520354606839287) * s + 161.02823106855587881) * s +
      1067.6894854603709582) * s + 18154.981253343561249);
    const den = ((((s + 47.20258190468824187) * s + 976.09855173777669322) * s +
      10260.932208618978205) * s + 45507.789335026729956);
    return 0.5 + x * num / den;
  }
  let r;
  if (y <= 5.656854249492381) {
    const num = ((((((((1.0765576773720192317e-8 * y + 0.39894151208813466764) * y + 8.8831497943883759412) * y +
      93.506656132177855979) * y + 597.27027639480026226) * y + 2494.5375852903726711) * y +
      6848.1904505362823326) * y + 11602.651437647349966) * y + 9842.7148383839780218);
    const den = ((((((((y + 22.266688044328115691) * y + 235.38790178262499861) * y + 1519.377599407554805) * y +
      6485.558298266760755) * y + 18615.571640885098091) * y + 34900.952721145977266) * y +
      38912.003286093271411) * y + 19685.429676859990727);
    r = num / den;
  } else {
    if (y >= 38.6) return x > 0 ? 1 : 0;
    const s = 1 / (x * x);
    const num = (((((0.02307344176494017303 * s + 0.21589853405795699) * s + 0.1274011611602473639) * s +
      0.022235277870649807) * s + 0.001421619193227893466) * s + 2.9112874951168792e-5);
    const den = (((((s + 1.28426009614491121) * s + 0.468238212480865118) * s + 0.0659881378689285515) * s +
      0.00378239633202758244) * s + 7.29751555083966205e-5);
    r = (INV_SQRT_2PI - s * num / den) / y;
  }
  const ysq = Math.trunc(y * 16) / 16;
  const del = (y - ysq) * (y + ysq);
  const tail = Math.exp(-ysq * ysq * 0.5) * Math.exp(-del * 0.5) * r;
  return x > 0 ? 1 - tail : tail;
}

/**
 * Cuantil de la normal estándar Φ⁻¹(p) (Wichura, AS 241, PPND16).
 * Para la cola derecha extrema es más preciso −normInv(q) con q = 1 − p pequeño.
 */
export function normInv(p) {
  if (!(p > 0 && p < 1)) {
    if (p === 0) return -Infinity;
    if (p === 1) return Infinity;
    return NaN;
  }
  const q = p - 0.5;
  if (q >= -0.425 && q <= 0.425) {
    const r = 0.180625 - q * q;
    return q * (((((((2.5090809287301226727e3 * r + 3.3430575583588128105e4) * r + 6.7265770927008700853e4) * r +
      4.5921953931549871457e4) * r + 1.3731693765509461125e4) * r + 1.9715909503065514427e3) * r +
      1.3314166789178437745e2) * r + 3.3871328727963666080) /
      (((((((5.2264952788528545610e3 * r + 2.8729085735721942674e4) * r + 3.9307895800092710610e4) * r +
        2.1213794301586595867e4) * r + 5.3941960214247511077e3) * r + 6.8718700749205790830e2) * r +
        4.2313330701600911252e1) * r + 1);
  }
  let r = Math.sqrt(-Math.log(q < 0 ? p : 1 - p));
  let v;
  if (r <= 5) {
    r -= 1.6;
    v = (((((((7.74545014278341407640e-4 * r + 2.27238449892691845833e-2) * r + 2.41780725177450611770e-1) * r +
      1.27045825245236838258) * r + 3.64784832476320460504) * r + 5.76949722146069140550) * r +
      4.63033784615654529590) * r + 1.42343711074968357734) /
      (((((((1.05075007164441684324e-9 * r + 5.47593808499534494600e-4) * r + 1.51986665636164571966e-2) * r +
        1.48103976427480074590e-1) * r + 6.89767334985100004550e-1) * r + 1.67638483018380384940) * r +
        2.05319162663775882187) * r + 1);
  } else {
    r -= 5;
    v = (((((((2.01033439929228813265e-7 * r + 2.71155556874348757815e-5) * r + 1.24266094738807843860e-3) * r +
      2.65321895265761230930e-2) * r + 2.96560571828504891230e-1) * r + 1.78482653991729133580) * r +
      5.46378491116411436990) * r + 6.65790464350110377720) /
      (((((((2.04426310338993978564e-15 * r + 1.42151175831644588870e-7) * r + 1.84631831751005468180e-5) * r +
        7.86869131145613259100e-4) * r + 1.48753612908506148525e-2) * r + 1.36929880922735805310e-1) * r +
        5.99832206555887937690e-1) * r + 1);
  }
  return q < 0 ? -v : v;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Gamma: ln Γ, digamma, trigamma
// ═════════════════════════════════════════════════════════════════════════════════════

/** Serie de Stirling Σ B₂ₖ/(2k(2k−1)x^{2k−1}), válida (error < 1e-16) para x ≥ 8. */
function stirlingSeries(x) {
  const r = 1 / (x * x);
  return ((((((((-3617 / 122400) * r + 1 / 156) * r - 691 / 360360) * r + 1 / 1188) * r - 1 / 1680) * r +
    1 / 1260) * r - 1 / 360) * r + 1 / 12) / x;
}

/**
 * ln Γ(2 + z) para |z| ≤ 0,5 con la serie de ζ: z(1−γ) + Σ_{k≥2} (ζ(k)−1)/k · (−z)^k.
 * Conserva precisión relativa cerca de los ceros de ln Γ (x = 1 y x = 2).
 */
function lgamma2p(z) {
  const w = -z;
  const s = ((((((((((((((((((((((((((1.3304764374244491e-10 * w + 2.7595228851242334e-10) * w +
    5.731367241678861e-10) * w + 1.1921401405860912e-09) * w + 2.4836745438024785e-09) * w +
    5.183475041970047e-09) * w + 1.0838659214896953e-08) * w + 2.2711094608943164e-08) * w +
    4.76981016936398e-08) * w + 1.0043224823968102e-07) * w + 2.1207184805554667e-07) * w +
    4.492469198764565e-07) * w + 9.551412130407415e-07) * w + 2.039215753801366e-06) * w +
    4.3748667899074865e-06) * w + 9.439488275268398e-06) * w + 2.0507212775670688e-05) * w +
    4.4926236738133156e-05) * w + 9.945751278180857e-05) * w + 0.00022315475845357936) * w +
    0.0005096695247430426) * w + 0.0011927539117032612) * w + 0.002890510330741523) * w +
    0.007385551028673988) * w + 0.020580808427784553) * w + 0.0673523010531981) * w +
    0.3224670334241133);
  return z * ONE_MINUS_EULER + s * z * z;
}

/** ln|Γ(x)|. Polos (0, −1, −2, …) → +∞. Error relativo ~1e-15 (también cerca de x = 1 y 2). */
export function lgamma(x) {
  if (x !== x) return NaN;
  if (x <= 0) {
    if (x === Math.floor(x)) return Infinity;
    // Reflexión: Γ(x)Γ(1−x) = π / sin(πx).  r = x − redondeo(x) es exacto y |sin(πx)| = |sin(πr)|,
    // así no se pierden dígitos ni junto a los polos ni con x ≈ −1e-10.
    const r = x - Math.round(x);
    const s = Math.abs(Math.sin(Math.PI * r));
    return LN_PI - Math.log(s) - lgamma(1 - x);
  }
  if (x >= 8) {
    if (x === Infinity) return Infinity;
    return (x - 0.5) * Math.log(x) - x + LN_SQRT_2PI + stirlingSeries(x);
  }
  if (x < 0.5) return lgamma2p(x) - Math.log1p(x) - Math.log(x);
  if (x < 1.5) return lgamma2p(x - 1) - Math.log1p(x - 1);
  if (x < 2.5) return lgamma2p(x - 2);
  // 2,5 ≤ x < 8: Γ(x) = (x−1)(x−2)…(x−n)·Γ(x−n) con x−n ∈ [1,5, 2,5)
  const n = Math.floor(x - 1.5);
  let p = 1;
  for (let j = 1; j <= n; j++) p *= (x - j);
  return lgamma2p(x - n - 2) + Math.log(p);
}

/**
 * ln B(a, b) = ln Γ(a) + ln Γ(b) − ln Γ(a+b), a, b > 0.
 * Con algún parámetro ≥ 8 se restan las series de Stirling término a término (como `lbeta`
 * de R) para no cancelar cantidades enormes: lbeta(1e8, 0.1) conserva ~15 dígitos.
 */
export function lbeta(a, b) {
  if (!(a > 0 && b > 0)) return NaN;
  const p = a < b ? a : b;
  const q = a < b ? b : a;
  if (q === Infinity) return -Infinity;
  const n = p + q;
  if (p >= 8) {
    return -0.5 * Math.log(q) + LN_SQRT_2PI + (stirlingSeries(p) + stirlingSeries(q) - stirlingSeries(n)) +
      (p - 0.5) * Math.log(p / n) + q * Math.log1p(-p / n);
  }
  if (q >= 8) {
    return lgamma(p) + (stirlingSeries(q) - stirlingSeries(n)) + p - p * Math.log(n) +
      (q - 0.5) * Math.log1p(-p / n);
  }
  return lgamma(p) + lgamma(q) - lgamma(n);
}

/** Función digamma ψ(x) = d/dx ln Γ(x). Polos → NaN. */
export function digamma(x) {
  if (x !== x) return NaN;
  let res = 0;
  if (x <= 0) {
    if (x === Math.floor(x)) return NaN;
    // ψ(1−x) − ψ(x) = π·cot(πx), con cot(πx) = cot(πr), r = x − redondeo(x) (exacto)
    const r = x - Math.round(x);
    res = -Math.PI / Math.tan(Math.PI * r);
    x = 1 - x;
  }
  while (x < 10) {
    res -= 1 / x;
    x += 1;
  }
  if (x === Infinity) return Infinity;
  const r = 1 / (x * x);
  return res + Math.log(x) - 0.5 / x -
    r * (1 / 12 - r * (1 / 120 - r * (1 / 252 - r * (1 / 240 - r * (1 / 132 - r * (691 / 32760 - r / 12))))));
}

/** Función trigamma ψ′(x). Polos → +∞. */
export function trigamma(x) {
  if (x !== x) return NaN;
  if (x <= 0) {
    if (x === Math.floor(x)) return Infinity;
    // ψ′(1−x) + ψ′(x) = π² / sin²(πx)
    const r = x - Math.round(x);
    const s = Math.sin(Math.PI * r);
    return (Math.PI * Math.PI) / (s * s) - trigamma(1 - x);
  }
  let res = 0;
  while (x < 10) {
    res += 1 / (x * x);
    x += 1;
  }
  if (x === Infinity) return 0;
  const r = 1 / (x * x);
  return res + 1 / x + 0.5 * r +
    (r / x) * (1 / 6 - r * (1 / 30 - r * (1 / 42 - r * (1 / 30 - r * (5 / 66 - r * (691 / 2730 - r * 7 / 6))))));
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Piezas "raw" al estilo de R (C. Loader, "Fast and accurate computation of binomial
// probabilities"): evitan la cancelación de exp(a·ln x − x − lnΓ(a)) con parámetros grandes.
// ═════════════════════════════════════════════════════════════════════════════════════

/** Error de Stirling δ(n) = ln Γ(n+1) − [½ ln(2πn) + n ln n − n], n > 0. */
export function stirlerr(n) {
  if (n >= 8) return stirlingSeries(n);
  return lgamma(n + 1) - (n + 0.5) * Math.log(n) + n - LN_SQRT_2PI;
}

/** bd0(x, np) = x·ln(x/np) + np − x (desviación), estable cuando x ≈ np. */
export function bd0(x, np) {
  if (Math.abs(x - np) < 0.1 * (x + np)) {
    let v = (x - np) / (x + np);
    let s = (x - np) * v;
    if (Math.abs(s) < 2.2250738585072014e-308) return s;
    let ej = 2 * x * v;
    v *= v;
    for (let j = 1; j < 1000; j++) {
      ej *= v;
      const s1 = s + ej / (2 * j + 1);
      if (s1 === s) return s1;
      s = s1;
    }
    return s;
  }
  return x * Math.log(x / np) + np - x;
}

// Memorias de una entrada para la parte de los núcleos que solo depende de los parámetros de
// forma (lo habitual es llamar millones de veces con la misma forma). No cambian el resultado.
let poisCacheX = NaN, poisCacheC = 0;
let betaCacheA = NaN, betaCacheB = NaN, betaCacheC = 0;
// Núcleo del último cálculo de gamma/beta incompleta (lo reutiliza el inversor para la densidad).
let auxK = 0;

/** ln[ λ^x e^{−λ} / Γ(x+1) ] para x ≥ 0 real y λ ≥ 0 (núcleo de Poisson y de la gamma). */
export function logPoisRaw(x, lambda) {
  if (!(x >= 0) || !(lambda >= 0)) return NaN;
  if (lambda === 0) return x === 0 ? 0 : -Infinity;
  if (lambda === Infinity) return -Infinity;
  if (x === 0) return -lambda;
  if (x === Infinity) return -Infinity;
  if (lambda < x * 2.2250738585072014e-308) return -lambda + x * Math.log(lambda) - lgamma(x + 1);
  if (x !== poisCacheX) {
    poisCacheC = -stirlerr(x) - 0.5 * (LN_2PI + Math.log(x));
    poisCacheX = x;
  }
  return poisCacheC - bd0(x, lambda);
}

/**
 * ln[ Γ(n+1)/(Γ(x+1)Γ(n−x+1)) · p^x · q^{n−x} ] con x, n reales (0 ≤ x ≤ n) y q = 1 − p
 * (se pasan los dos para no perder precisión cuando p ≈ 0 o p ≈ 1).
 */
export function logBinomRaw(x, n, p, q) {
  if (!(x >= 0 && x <= n)) return (x < 0 || x > n) ? -Infinity : NaN;
  if (p === 0) return x === 0 ? 0 : -Infinity;
  if (q === 0) return x === n ? 0 : -Infinity;
  if (x === 0) {
    if (n === 0) return 0;
    return p < 0.1 ? -bd0(n, n * q) - n * p : n * Math.log(q);
  }
  if (x === n) return q < 0.1 ? -bd0(n, n * p) - n * q : n * Math.log(p);
  const m = n - x;
  const lc = stirlerr(n) - stirlerr(x) - stirlerr(m) - bd0(x, n * p) - bd0(m, n * q);
  const lf = LN_2PI + Math.log(x) + Math.log(m / n);
  return lc - 0.5 * lf;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Gamma incompleta regularizada
// ═════════════════════════════════════════════════════════════════════════════════════

const MAX_ITER = 200000;

/** P(a, x) por la serie (x < a + 1). */
function gammaPSeries(a, x) {
  let ap = a, term = 1, sum = 1;
  for (let n = 0; n < MAX_ITER; n++) {
    ap += 1;
    term *= x / ap;
    sum += term;
    if (term < sum * 1e-17) break;
  }
  auxK = Math.exp(logPoisRaw(a, x));          // x^a e^{−x} / Γ(a+1)
  return auxK * sum;
}

/** Q(a, x) por fracción continua de Lentz (x ≥ a + 1). */
function gammaQFraction(a, x) {
  let b = x + 1 - a;
  let c = 1 / TINY;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < MAX_ITER; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < TINY) d = TINY;
    c = b + an / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-16) break;
  }
  auxK = Math.exp(logPoisRaw(a, x));
  return auxK * a * h;
}

/** Gamma incompleta regularizada inferior P(a, x) = γ(a, x)/Γ(a). a > 0, x ≥ 0. */
export function gammaP(a, x) {
  if (!(a > 0) || !(x >= 0)) return NaN;
  if (x === 0) return 0;
  if (x === Infinity) return 1;
  if (a === Infinity) return 0;
  return x < a + 1 ? gammaPSeries(a, x) : 1 - gammaQFraction(a, x);
}

/** Gamma incompleta regularizada superior Q(a, x) = 1 − P(a, x), precisa en la cola. */
export function gammaQ(a, x) {
  if (!(a > 0) || !(x >= 0)) return NaN;
  if (x === 0) return 1;
  if (x === Infinity) return 0;
  if (a === Infinity) return 1;
  return x < a + 1 ? 1 - gammaPSeries(a, x) : gammaQFraction(a, x);
}

/** Aproximación inicial del cuantil de la gamma (Wilson–Hilferty y casos límite). */
function gammaInvGuess(p, q, a) {
  let x;
  if (a > 1) {
    const z = p < 0.5 ? normInv(p) : -normInv(q);
    const t = 1 - 1 / (9 * a) + z / (3 * Math.sqrt(a));
    x = a * t * t * t;
    if (!(t > 0) || x < 1e-3 * a) {
      // cola izquierda profunda: invierte el término dominante x^a / Γ(a+1)
      x = Math.exp((Math.log(p) + lgamma(a + 1)) / a);
    }
  } else {
    const t = 1 - a * (0.253 + a * 0.12);
    x = p < t ? Math.pow(p / t, 1 / a) : 1 - Math.log(q / (1 - t));
  }
  return x;
}

/**
 * Halley con salvaguarda (intervalo [lo, hi]) sobre el logaritmo de la cola pequeña:
 *   cola inferior → variable ln x (ln F casi lineal en ln x cerca de 0);
 *   cola superior → variable x (ln S casi lineal en x).
 * mode 0: gamma con forma a.  mode 1: beta (a, b) resolviendo en x ∈ (0, hi].
 * La densidad sale del núcleo que deja en `auxK` la propia función de distribución, y la
 * segunda derivada de f′/f = (a−1)/x − 1 (gamma) o (a−1)/x − (b−1)/(1−x) (beta).
 */
function solveTail(mode, a, b, target, lower, x0, hi0) {
  const lt = Math.log(target);
  let lo = 0, hi = hi0;
  let x = x0;
  if (!(x > 0)) x = hi0 < Infinity ? hi0 * 0.5 : 1;
  if (x >= hi) x = hi0 * (1 - 1e-9);
  let prevStep = Infinity;
  for (let it = 0; it < 200; it++) {
    let T, dens, r;
    if (mode === 0) {
      T = lower ? gammaP(a, x) : gammaQ(a, x);
      dens = auxK * a / x;                                     // x^{a−1}e^{−x}/Γ(a)
      r = (a - 1) / x - 1;
    } else {
      const y = 1 - x;
      T = lower ? ibetaLower(x, y, a, b) : ibetaLower(y, x, b, a);
      dens = auxK / (x * y);                                   // x^{a−1}(1−x)^{b−1}/B(a,b)
      r = (a - 1) / x - (b - 1) / y;
    }
    // g creciente en x: g = ±(ln T − ln target)
    let g;
    if (T > 0) g = lower ? Math.log(T) - lt : lt - Math.log(T);
    else g = lower ? -Infinity : Infinity;
    if (g === 0) return x;
    if (g < 0) lo = x; else hi = x;
    let xn = NaN;
    let cubic = false;
    if (T > 0 && dens > 0 && dens < Infinity) {
      const slope = dens / T;                                  // f/T = |d ln T / dx|
      if (slope > 0 && slope < Infinity) {
        if (lower) {
          // h(v) = ln F(e^v) − ln p:  h′ = x·slope,  h″ = h′·(1 + x·f′/f − h′)
          const s1 = x * slope;
          const d = g / s1;
          const corr = 1 - 0.5 * d * (1 + x * r - s1);
          if (corr > 0.5 && corr < 2) { xn = x * Math.exp(-d / corr); cubic = true; } else xn = x * Math.exp(-d);
        } else {
          // g(x) = ln q − ln S(x):  g′ = slope,  g″ = slope·(f′/f + slope)
          const d = g / slope;
          const corr = 1 - 0.5 * d * (r + slope);
          if (corr > 0.5 && corr < 2) { xn = x - d / corr; cubic = true; } else xn = x - d;
        }
      }
    }
    if (!(xn > lo && xn < hi)) {
      cubic = false;
      if (hi === Infinity) xn = Math.max(2 * x, x + 1);
      else if (lo > 0) xn = hi / lo > 4 ? Math.sqrt(lo * hi) : 0.5 * (lo + hi);
      else xn = hi / 16;
      if (!(xn > lo && xn < hi)) return x;
    }
    const step = Math.abs(xn - x);
    if (xn < 1e-305) return xn;
    if (step <= 4e-16 * xn) return xn;
    // convergencia cúbica: tras un paso de Halley < 1e-7 relativo, el error que queda es ~1e-21·K
    if (cubic && step <= 1e-7 * xn) return xn;
    // parada por ruido: el paso ya no decrece y es despreciable
    if (step >= prevStep && step <= 1e-11 * xn) return xn;
    prevStep = step;
    x = xn;
  }
  return x;
}

/**
 * Raíz de P(a, x) = p cuando es diminuta: P(a, x) = x^a/Γ(a+1)·(1 − a·x/(a+1) + …), así que
 * x = (p·Γ(a+1))^{1/a} es exacta en doble precisión si x < 2e-17·(a+1) (y puede valer 0 por
 * subdesbordamiento, que es la respuesta correcta). Devuelve −1 si no es el caso.
 */
function gammaTinyRoot(p, a) {
  const lx = (Math.log(p) + lgamma(a + 1)) / a;
  if (!(lx < Math.log(2e-17 * (a + 1)))) return -1;
  return (a < 100 && a * lx > -700) ? Math.pow(p * Math.exp(lgamma(a + 1)), 1 / a) : Math.exp(lx);
}

/** Cuantil de la gamma estándar: x tal que P(a, x) = p. */
export function gammaInv(p, a) {
  if (!(a > 0) || !(p >= 0 && p <= 1)) return NaN;
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  if (a === Infinity) return Infinity;
  const q = 1 - p;
  if (p <= 0.5) {
    const tiny = gammaTinyRoot(p, a);
    if (tiny >= 0) return tiny;
  }
  const x0 = gammaInvGuess(p, q, a);
  return p <= 0.5 ? solveTail(0, a, 0, p, true, x0, Infinity) : solveTail(0, a, 0, q, false, x0, Infinity);
}

/** Cuantil por la cola superior: x tal que Q(a, x) = q. */
export function gammaInvQ(q, a) {
  if (!(a > 0) || !(q >= 0 && q <= 1)) return NaN;
  if (q === 0) return Infinity;
  if (q === 1) return 0;
  if (a === Infinity) return Infinity;
  const p = 1 - q;
  if (q >= 0.5) {
    if (p === 0) return 0;
    const tiny = gammaTinyRoot(p, a);
    if (tiny >= 0) return tiny;
  }
  const x0 = gammaInvGuess(p > 0 ? p : TINY, q, a);
  return q < 0.5 ? solveTail(0, a, 0, q, false, x0, Infinity) : solveTail(0, a, 0, p, true, x0, Infinity);
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Beta incompleta regularizada
// ═════════════════════════════════════════════════════════════════════════════════════

/**
 * ln[ x^a·y^b / B(a, b) ] con y = 1 − x dado aparte (forma de Loader):
 *   ½ln(ab/(2πn)) + δ(n) − δ(a) − δ(b) − bd0(a, n·x) − bd0(b, n·y),  n = a + b.
 * No resta cantidades grandes aunque a y b valgan 1e4, y no usa ln(1 − a/n), que cancela
 * cuando b ≪ a.
 */
function logBetaKernel(a, b, x, y) {
  const n = a + b;
  if (a !== betaCacheA || b !== betaCacheB) {
    betaCacheC = 0.5 * (Math.log(a) + Math.log(b / n) - LN_2PI) + stirlerr(n) - stirlerr(a) - stirlerr(b);
    betaCacheA = a;
    betaCacheB = b;
  }
  return betaCacheC - bd0(a, n * x) - bd0(b, n * y);
}

/**
 * Fracción continua de I_x(a, b) / [x^a y^b / B(a, b)] (BFRAC de TOMS 708, Didonato y Morris):
 * es la parte par de la fracción clásica, escrita con y = 1 − x y λ = a − (a+b)·x para que
 * 1 + λ no se calcule restando cuando x está cerca de la media. Requiere λ ≥ 0.
 */
function betaFrac(a, b, x, y, lambda) {
  const c = 1 + lambda;
  const c0 = b / a;
  const c1 = 1 + 1 / a;
  const yp1 = y + 1;
  let n = 0, p = 1, s = a + 1;
  let an = 0, bn = 1, anp1 = 1, bnp1 = c / c1;
  let r = c1 / c;
  for (let it = 0; it < MAX_ITER; it++) {
    n += 1;
    let t = n / a;
    const w = n * (b - n) * x;
    let e = a / s;
    const alpha = (p * (p + c0) * e * e) * (w * x);
    e = (1 + t) / (c1 + t + t);
    const beta = n + w / s + e * (c + n * yp1);
    p = 1 + t;
    s += 2;
    t = alpha * an + beta * anp1; an = anp1; anp1 = t;
    t = alpha * bn + beta * bnp1; bn = bnp1; bnp1 = t;
    const r0 = r;
    r = anp1 / bnp1;
    if (Math.abs(r - r0) <= 2.5e-16 * Math.abs(r)) break;
    an /= bnp1; bn /= bnp1; anp1 = r; bnp1 = 1;
  }
  return r;
}

/**
 * I_x(a, b) recibiendo también y = 1 − x (así no se pierde precisión cuando x ≈ 1).
 * La cola superior es ibetaLower(y, x, b, a).
 */
function ibetaLower(x, y, a, b) {
  if (x <= 0) return 0;
  if (y <= 0) return 1;
  // λ = a − (a+b)x = (a+b)y − b: se usa la forma que no cancela (como BRATIO de TOMS 708).
  const lambda = a > b ? (a + b) * y - b : a - (a + b) * x;
  const k = Math.exp(logBetaKernel(a, b, x, y));
  auxK = k;
  if (lambda >= 0) return k * betaFrac(a, b, x, y, lambda);
  return 1 - k * betaFrac(b, a, y, x, -lambda);
}

/** Beta incompleta regularizada I_x(a, b), con a, b > 0 y 0 ≤ x ≤ 1. */
export function betaI(x, a, b) {
  if (!(a > 0 && b > 0) || !(x >= 0 && x <= 1)) return NaN;
  return ibetaLower(x, 1 - x, a, b);
}

/** Complementaria 1 − I_x(a, b) = I_{1−x}(b, a), precisa cuando es pequeña. */
export function betaIc(x, a, b) {
  if (!(a > 0 && b > 0) || !(x >= 0 && x <= 1)) return NaN;
  return ibetaLower(1 - x, x, b, a);
}

// Resultado doble de la inversión de la beta (x e y = 1 − x), sin reservar memoria.
let invX = 0, invY = 0;

/** Aproximación inicial (Numerical Recipes, invbetai). */
function betaInvGuess(p, q, a, b) {
  if (a >= 1 && b >= 1) {
    const z = p < 0.5 ? -normInv(p) : normInv(q);     // desviación normal de la cola superior
    const al = (z * z - 3) / 6;
    const h = 2 / (1 / (2 * a - 1) + 1 / (2 * b - 1));
    const w = z * Math.sqrt(al + h) / h - (1 / (2 * b - 1) - 1 / (2 * a - 1)) * (al + 5 / 6 - 2 / (3 * h));
    return a / (a + b * Math.exp(2 * w));
  }
  const lna = Math.log(a / (a + b)), lnb = Math.log(b / (a + b));
  const t = Math.exp(a * lna) / a, u = Math.exp(b * lnb) / b;
  const w = t + u;
  if (p < t / w) return Math.pow(a * w * p, 1 / a);
  return 1 - Math.pow(b * w * q, 1 / b);
}

/**
 * Raíz de I_x(a, b) = p cuando es diminuta: I_x = x^a/(a·B(a,b))·(1 + a(1−b)x/(a+1) + …), así
 * que x = (p·a·B)^{1/a} es exacta en doble precisión si x·(1+b) < 2e-17·(a+1). −1 si no lo es.
 */
function betaTinyRoot(p, a, b) {
  const lb = lbeta(a, b);
  const lx = (Math.log(p) + Math.log(a) + lb) / a;
  if (!(lx < Math.log(2e-17 * (a + 1) / (1 + b)))) return -1;
  return (a < 100 && a * lx > -700) ? Math.pow(p * a * Math.exp(lb), 1 / a) : Math.exp(lx);
}

/**
 * Resuelve I_x(a, b) = p (con q = 1 − p dado aparte). Deja x en invX e y = 1 − x en invY.
 * Siempre se itera sobre la variable que queda por debajo de 0,5 y sobre la cola pequeña.
 */
function betaInvXY(p, q, a, b) {
  if (p <= 0) { invX = 0; invY = 1; return; }
  if (q <= 0) { invX = 1; invY = 0; return; }
  // ¿La raíz cumple x ≤ 0,5?  Se decide con la cola pequeña: si p ≈ 1, comparar p con
  // I_½(a, b) no distingue nada, pero q con 1 − I_½(a, b) = I_½(b, a) sí.
  const rootLow = p <= 0.5 ? p <= ibetaLower(0.5, 0.5, a, b) : q >= ibetaLower(0.5, 0.5, b, a);
  if (rootLow) {
    // raíz x ≤ 0,5
    if (p <= 0.5) {
      const tiny = betaTinyRoot(p, a, b);
      if (tiny >= 0) { invX = tiny; invY = 1 - tiny; return; }
    }
    let x0 = betaInvGuess(p, q, a, b);
    if (!(x0 > 0 && x0 < 0.5)) x0 = 0.25;
    const x = p <= 0.5 ? solveTail(1, a, b, p, true, x0, 0.5) : solveTail(1, a, b, q, false, x0, 0.5);
    invX = x; invY = 1 - x;
  } else {
    // raíz y = 1 − x < 0,5: I_y(b, a) = q
    if (q <= 0.5) {
      const tiny = betaTinyRoot(q, b, a);
      if (tiny >= 0) { invY = tiny; invX = 1 - tiny; return; }
    }
    let y0 = 1 - betaInvGuess(p, q, a, b);
    if (!(y0 > 0 && y0 < 0.5)) y0 = 0.25;
    const y = q <= 0.5 ? solveTail(1, b, a, q, true, y0, 0.5) : solveTail(1, b, a, p, false, y0, 0.5);
    invY = y; invX = 1 - y;
  }
}

/** Cuantil de la beta: x tal que I_x(a, b) = p. */
export function betaInv(p, a, b) {
  if (!(a > 0 && b > 0) || !(p >= 0 && p <= 1)) return NaN;
  betaInvXY(p, 1 - p, a, b);
  return invX;
}

/** Cuantil por la cola superior: x tal que 1 − I_x(a, b) = q. */
export function betaInvQ(q, a, b) {
  if (!(a > 0 && b > 0) || !(q >= 0 && q <= 1)) return NaN;
  betaInvXY(1 - q, q, a, b);
  return invX;
}

// ═════════════════════════════════════════════════════════════════════════════════════
// Atajos: t de Student, ji-cuadrado, F, Kolmogorov
// ═════════════════════════════════════════════════════════════════════════════════════

/** Función de distribución de la t de Student con nu grados de libertad (nu > 0). */
export function tCdf(x, nu) {
  if (!(nu > 0) || x !== x) return NaN;
  if (x === 0) return 0.5;
  if (nu === Infinity) return normCdf(x);
  const t2 = x * x;
  let tail;
  if (t2 === Infinity) tail = 0;
  else {
    const den = nu + t2;
    tail = 0.5 * ibetaLower(nu / den, t2 / den, 0.5 * nu, 0.5);
  }
  return x > 0 ? 1 - tail : tail;
}

/** Cuantil de la t de Student. */
export function tInv(p, nu) {
  if (!(nu > 0) || !(p >= 0 && p <= 1)) return NaN;
  if (p === 0) return -Infinity;
  if (p === 1) return Infinity;
  if (p === 0.5) return 0;
  if (nu === Infinity) return normInv(p);
  const lowerSide = p < 0.5;
  const two = lowerSide ? 2 * p : 2 * (1 - p);      // P(|T| > t) = I_x(nu/2, 1/2), x = nu/(nu+t²)
  const cen = lowerSide ? 1 - 2 * p : 2 * (p - 0.5); // P(|T| ≤ t), exacto cerca de la mediana
  const a = 0.5 * nu;
  // Cola lejana: x = (two·a·B(a,½))^{1/a} es diminuta (puede subdesbordar aunque t no lo haga),
  // así que se calcula t = √(nu/x) directamente como potencia.
  if (two < 1e-8 && a < 400) {
    const base = two * a * Math.exp(lbeta(a, 0.5));
    if (base > 0 && Math.log(base) / a < -40) {
      const t = Math.sqrt(nu) * Math.pow(base, -1 / nu);
      return lowerSide ? -t : t;
    }
  }
  betaInvXY(two, cen, a, 0.5);
  const t = Math.sqrt(nu * invY / invX);
  return lowerSide ? -t : t;
}

/** Función de distribución ji-cuadrado con k grados de libertad. */
export function chi2Cdf(x, k) {
  if (!(k > 0) || x !== x) return NaN;
  return x <= 0 ? 0 : gammaP(0.5 * k, 0.5 * x);
}

/** Cola derecha de la ji-cuadrado, P(X > x): el p-valor habitual de los contrastes. */
export function chi2Sf(x, k) {
  if (!(k > 0) || x !== x) return NaN;
  return x <= 0 ? 1 : gammaQ(0.5 * k, 0.5 * x);
}

/** Cuantil de la ji-cuadrado. */
export function chi2Inv(p, k) {
  if (!(k > 0)) return NaN;
  return 2 * gammaInv(p, 0.5 * k);
}

/** Función de distribución F de Fisher–Snedecor con (d1, d2) grados de libertad. */
export function fCdf(x, d1, d2) {
  if (!(d1 > 0 && d2 > 0) || x !== x) return NaN;
  if (x <= 0) return 0;
  if (x === Infinity) return 1;
  const den = d1 * x + d2;
  return ibetaLower(d1 * x / den, d2 / den, 0.5 * d1, 0.5 * d2);
}

/** Cola derecha de la F, P(X > x). */
export function fSf(x, d1, d2) {
  if (!(d1 > 0 && d2 > 0) || x !== x) return NaN;
  if (x <= 0) return 1;
  if (x === Infinity) return 0;
  const den = d1 * x + d2;
  return ibetaLower(d2 / den, d1 * x / den, 0.5 * d2, 0.5 * d1);
}

/** Cuantil de la F. */
export function fInv(p, d1, d2) {
  if (!(d1 > 0 && d2 > 0) || !(p >= 0 && p <= 1)) return NaN;
  if (p === 0) return 0;
  if (p === 1) return Infinity;
  betaInvXY(p, 1 - p, 0.5 * d1, 0.5 * d2);
  return (d2 * invX) / (d1 * invY);
}

/**
 * Función de distribución de Poisson: P(N ≤ k) con N ~ Poisson(λ), = Q(⌊k⌋ + 1, λ).
 * k puede no ser entero (se toma su parte entera); k < 0 → 0.
 */
export function poissonCdf(k, lambda) {
  if (!(lambda >= 0) || k !== k) return NaN;
  if (k < 0) return 0;
  if (k === Infinity || lambda === 0) return 1;
  if (lambda === Infinity) return 0;
  return gammaQ(Math.floor(k) + 1, lambda);
}

/** Función de masa de Poisson: P(N = k) = e^{−λ} λ^k / k!  (0 si k no es un entero ≥ 0). */
export function poissonPmf(k, lambda) {
  if (!(lambda >= 0) || k !== k) return NaN;
  if (k < 0 || k !== Math.floor(k) || k === Infinity) return 0;
  return Math.exp(logPoisRaw(k, lambda));
}

/**
 * Cola de la distribución límite de Kolmogorov: P(K > λ) = 2 Σ_{j≥1} (−1)^{j−1} e^{−2j²λ²}.
 * Es el p-valor asintótico del contraste de Kolmogorov–Smirnov con λ = √n·D.
 */
export function kolmogorovSf(lambda) {
  if (lambda !== lambda) return NaN;
  if (lambda <= 0) return 1;
  if (lambda < 1.1) {
    // forma theta, que converge rápido para λ pequeño: F = √(2π)/λ Σ e^{−(2j−1)²π²/(8λ²)}
    const t = Math.exp(-1.2337005501361697 / (lambda * lambda));   // π²/8
    const t8 = Math.pow(t, 8);
    const f = 2.5066282746310002 / lambda * t * (1 + t8 * (1 + t8 * t8 * (1 + t8 * t8 * t8)));
    return 1 - f;
  }
  const e = Math.exp(-2 * lambda * lambda);
  const e3 = e * e * e;
  return 2 * e * (1 - e3 * (1 - e3 * e * e * (1 - e3 * e3 * e)));
}

