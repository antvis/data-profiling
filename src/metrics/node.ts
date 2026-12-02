import { scalar } from '../types.js';
import { CHI_SQUARED_P_VALUE } from './dictionary.js';
import type { ChiSquareTest } from './distributions.js';
import type { EmitMetric } from './index.js';

export { groupedStatistics } from './grouped.js';
export { rowStatistics } from './rows.js';

export async function chiSquarePValues(tests: readonly ChiSquareTest[], emit: EmitMetric) {
  if (!tests.length) return;
  const { igamc } = await import('./probability.js');
  for (const { column, statistic, dof } of tests) {
    emit(CHI_SQUARED_P_VALUE, [column], scalar('number', dof === 0 ? NaN : igamc(dof / 2, statistic / 2)));
  }
}
