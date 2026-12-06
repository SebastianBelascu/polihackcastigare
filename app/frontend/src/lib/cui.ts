// Validarea CUI/CIF (cifra de control cu cheia 753217532), aceeași ca în backend (app/core/company.py).

export function validCui(value: string): boolean {
  const digits = value.trim().toUpperCase().replace(/^RO/, '').trim();
  if (!/^\d{2,10}$/.test(digits)) return false;
  const body = digits.slice(0, -1).padStart(9, '0');
  const key = [7, 5, 3, 2, 1, 7, 5, 3, 2];
  const total = key.reduce((sum, k, i) => sum + k * Number(body[i]), 0);
  return ((total * 10) % 11) % 10 === Number(digits.at(-1));
}
