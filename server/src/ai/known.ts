export type AgeRange = 'under-20' | '20-29' | '30-39' | '40-49' | '50-59' | '60-69' | '70-plus';

export function ageRangeFromBirthYear(birthYear: unknown, now = new Date()): AgeRange | null {
  if (typeof birthYear !== 'number' || !Number.isInteger(birthYear)) return null;
  const age = now.getFullYear() - birthYear;
  if (age < 0 || age > 120) return null;
  if (age < 20) return 'under-20';
  if (age < 30) return '20-29';
  if (age < 40) return '30-39';
  if (age < 50) return '40-49';
  if (age < 60) return '50-59';
  if (age < 70) return '60-69';
  return '70-plus';
}
