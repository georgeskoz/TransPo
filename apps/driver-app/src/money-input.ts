/** "12,50" or "12.50" → 1250 cents; null when it isn't an amount. */
export function parseCents(text: string): number | null {
  const t = text.replace(/[\s$]/g, '').replace(',', '.');
  if (!/^\d{1,6}(\.\d{0,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
