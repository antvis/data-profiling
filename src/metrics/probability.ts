import { createRequire } from 'node:module';

// Cephes exposes its adjacent TypeScript declarations outside the ESM export map.
const cephes: {
  igamc(shape: number, value: number): number;
  lgam(value: number): number;
  ndtr(value: number): number;
  ndtri(probability: number): number;
} = createRequire(import.meta.url)('cephes');

export const { ndtr, ndtri } = cephes;

export function chiSquareSurvival(statistic: number, degreesOfFreedom: number): number {
  if (degreesOfFreedom === 0) return NaN;
  const shape = degreesOfFreedom / 2;
  const x = statistic / 2;
  try {
    return cephes.igamc(shape, x);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (error.message === 'cephes reports "underflow range error" in igam') return 1;
    if (error.message !== 'cephes reports "underflow range error" in igamc') throw error;
  }

  // DLMF 8.9.2. Apply the exponential after the continued fraction to retain subnormal p-values.
  const exponent = shape * Math.log(x) - x - cephes.lgam(shape);
  let denominator = x + 1 - shape;
  let c = Infinity;
  let d = 1 / denominator;
  let fraction = d;
  for (let i = 1; i <= 10_000; i++) {
    const numerator = i * (shape - i);
    denominator += 2;
    c = denominator + numerator / c;
    d = 1 / (denominator + numerator * d);
    const change = c * d;
    fraction *= change;
    if (Math.abs(change - 1) <= 4 * Number.EPSILON) return Math.exp(exponent + Math.log(fraction));
  }
  throw new Error('Chi-square upper tail did not converge');
}
