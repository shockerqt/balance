/** es-CL number formatting used by the artboards (1.603, 77,5). */

export function formatInt(value: number): string {
  return Math.round(value).toLocaleString('es-CL');
}

export function formatDecimal(value: number, digits = 1): string {
  return value.toLocaleString('es-CL', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatAmount(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : formatDecimal(rounded);
}
