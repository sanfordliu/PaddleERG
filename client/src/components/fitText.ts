import { Platform } from 'react-native';

let measureCanvas: HTMLCanvasElement | null = null;

function measureTextWidth(text: string, fontSize: number): number {
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    if (!measureCanvas) measureCanvas = document.createElement('canvas');
    const ctx = measureCanvas.getContext('2d');
    if (ctx) {
      ctx.font = `700 ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
      return ctx.measureText(text).width;
    }
  }
  return text.length * fontSize * 0.62;
}

/** Largest bold font size at which `text` fits on one line in the box. */
export function fitFontSize(text: string, boxW: number, boxH: number): number {
  if (boxW <= 0 || boxH <= 0 || !text) return 24;
  const maxByHeight = boxH * 0.8;
  const maxByWidthGuess = boxW * 0.98;
  let hi = Math.min(maxByHeight, maxByWidthGuess, 400);
  let lo = 12;
  if (measureTextWidth(text, hi) <= boxW * 0.98) {
    return Math.max(12, Math.floor(hi));
  }
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (measureTextWidth(text, mid) <= boxW * 0.98) lo = mid;
    else hi = mid;
  }
  return Math.max(12, Math.floor(lo));
}
