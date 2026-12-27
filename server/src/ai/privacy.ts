const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const STRAVA = /\bstrava\b/i;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i;

/** Fields that must never appear in an AI request. */
const FORBIDDEN_KEYS = new Set([
  'email',
  'userId',
  'accountId',
  'stravaId',
  'athleteId',
  'deviceName',
  'ergName',
  'samples',
  'notes',
  'birthYear',
]);

export function containsPrivateData(value: unknown, path = ''): string | null {
  if (typeof value === 'string') {
    if (EMAIL.test(value) || STRAVA.test(value) || UUID.test(value)) return path || 'value';
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = containsPrivateData(value[i], `${path}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) return key;
      const found = containsPrivateData(child, path ? `${path}.${key}` : key);
      if (found) return found;
    }
  }
  return null;
}

export function assertNoPrivateData(value: unknown): void {
  const found = containsPrivateData(value);
  if (found) {
    throw new Error(`AI request included private data at ${found}`);
  }
}
