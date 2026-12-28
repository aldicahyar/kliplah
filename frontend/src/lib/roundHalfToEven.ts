/** Python-compatible banker's rounding (round half to even). */
export function roundHalfToEven(n: number): number {
  const f = Math.floor(n);
  const diff = n - f;
  // Exact on purpose: Python's round() has no tolerance, and one here picks other pixel sizes than the render.
  if (diff === 0.5) {
    return f % 2 === 0 ? f : f + 1;
  }
  return Math.round(n);
}
