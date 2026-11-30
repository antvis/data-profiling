import type { MetricValue } from '../types.js';
import type { Translate } from './language.js';

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escape = (value: string) => value.replace(/[&<>"']/g, (char) => entities[char]);
export const label = (value: string, t: Translate) => t(value) !== value ? t(value) : value.replaceAll('_', ' ').replace(/^./, (char) => char.toUpperCase());
export const shortNumber = new Intl.NumberFormat('en', { maximumSignificantDigits: 5 });

export function text(value: MetricValue, t: Translate): string {
  if (value.type === 'null') return t('Undefined');
  if (value.type === 'duration') return `${value.value.amount} ${t('ns')}`;
  if (value.type === 'object') return `{${Object.entries(value.value).map(([key, item]) => `${key}: ${text(item, t)}`).join(', ')}}`;
  if (value.type === 'list') return `[${value.value.map((item) => text(item, t)).join(', ')}]`;
  if (value.type === 'boolean') return t(String(value.value));
  return value.value === '' ? t('(empty string)') : String(value.value);
}

/** Use finite approximations for chart geometry while retaining the original metric values. */
export function numeric(value: MetricValue | undefined): number | undefined {
  if (!value || !['integer', 'decimal', 'number'].includes(value.type)) return undefined;
  const number = Number(value.value);
  return Number.isFinite(number) ? number : undefined;
}
