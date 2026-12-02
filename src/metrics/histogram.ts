export const maxAutomaticChiBins = 100_000;

export function automaticBins(low: number, high: number, q1: number, q3: number, observations: number, limit: number) {
  const span = high - low;
  const scale = Math.max(Math.abs(low), Math.abs(high));
  const relativeIqr = Number.isFinite(span)
    ? (q3 - q1) / span
    : (q3 / scale - q1 / scale) / (high / scale - low / scale);
  const freedmanDiaconis = q3 > q1 ? Math.cbrt(observations) / (2 * relativeIqr) : 0;
  return Math.min(limit, Math.ceil(Math.max(freedmanDiaconis, Math.log2(observations) + 1)));
}

export function histogramEdges(low: number, high: number, bins: number) {
  if (low === high) {
    const padding = low === 0 ? 0.5 : Math.max(Math.abs(low) * 0.1, Number.MIN_VALUE);
    return [Math.max(-Number.MAX_VALUE, low - padding), Math.min(Number.MAX_VALUE, high + padding)];
  }
  const span = high - low;
  const step = span / bins;
  const edges = [low];
  for (let i = 1; i < bins; i++) {
    const position = i / bins;
    const edge = Number.isFinite(span)
      ? low + (step ? i * step : position * span)
      : (1 - position) * low + position * high;
    if (edge > edges[edges.length - 1] && edge < high) edges.push(edge);
  }
  edges.push(high);
  return edges;
}

export function binDensity(count: number, total: number, low: number, high: number) {
  const width = high - low;
  const share = count / total;
  return Number.isFinite(width) ? share / width : share / (high / 2 - low / 2) / 2;
}
