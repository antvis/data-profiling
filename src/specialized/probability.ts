import { createRequire } from 'node:module';

// Cephes exposes its adjacent TypeScript declarations outside the ESM export map.
const cephes: {
  igamc(shape: number, value: number): number;
  ndtr(value: number): number;
  ndtri(probability: number): number;
} = createRequire(import.meta.url)('cephes');

export const { igamc, ndtr, ndtri } = cephes;
