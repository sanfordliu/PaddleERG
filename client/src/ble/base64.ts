const TABLE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function decodeBase64(value: string): Uint8Array {
  const clean = value.replace(/[^A-Za-z0-9+/=]/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const a = TABLE.indexOf(clean[i] ?? 'A');
    const b = TABLE.indexOf(clean[i + 1] ?? 'A');
    const c = clean[i + 2] === '=' ? -1 : TABLE.indexOf(clean[i + 2] ?? 'A');
    const d = clean[i + 3] === '=' ? -1 : TABLE.indexOf(clean[i + 3] ?? 'A');
    const n = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    bytes.push((n >> 16) & 255);
    if (c >= 0) bytes.push((n >> 8) & 255);
    if (d >= 0) bytes.push(n & 255);
  }
  return Uint8Array.from(bytes);
}

export function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += TABLE[(n >> 18) & 63] + TABLE[(n >> 12) & 63];
    out += i + 1 < bytes.length ? TABLE[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? TABLE[n & 63] : '=';
  }
  return out;
}
