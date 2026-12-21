import type { Language, UnitMode } from '../types';
import type { TranslationDict } from '../i18n/es';

export function formatDateTime(timestamp: number, lang: Language): string {
  const locale = lang === 'zh' ? 'zh-CN' : 'es-ES';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

export function formatDateOnly(timestamp: number, lang: Language): string {
  const locale = lang === 'zh' ? 'zh-CN' : 'es-ES';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(timestamp));
}

export function formatFileDateStamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(
    date.getHours()
  )}${pad(date.getMinutes())}`;
}

export function formatQuantityLabel(
  quantity: number,
  unitMode: UnitMode,
  unitsPerBale: number | null | undefined,
  t: TranslationDict
): string {
  if (unitMode === 'FARDO') {
    const baleLabel = Math.abs(quantity) === 1 ? t.common.bale : t.common.bales;
    if (unitsPerBale !== null && unitsPerBale !== undefined && unitsPerBale > 0) {
      const totalUnits = quantity * unitsPerBale;
      const unitLabel = Math.abs(totalUnits) === 1 ? t.common.unit : t.common.units;
      return `${quantity} ${baleLabel} (${totalUnits} ${unitLabel})`;
    }
    return `${quantity} ${baleLabel}`;
  }
  const unitLabel = Math.abs(quantity) === 1 ? t.common.unit : t.common.units;
  return `${quantity} ${unitLabel}`;
}

export function startOfDay(date: Date = new Date()): number {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function endOfDay(date: Date = new Date()): number {
  const d = new Date(date);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

export function sanitizeFilename(value: string): string {
  return value
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 48);
}
