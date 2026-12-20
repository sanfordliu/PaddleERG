import { shouldOpenShareAfterSave } from '@/src/store/saveShare';

describe('shouldOpenShareAfterSave', () => {
  test('opens share only when save succeeded and the toggle is on', () => {
    expect(shouldOpenShareAfterSave(true, true)).toBe(true);
    expect(shouldOpenShareAfterSave(true, false)).toBe(false);
    expect(shouldOpenShareAfterSave(false, true)).toBe(false);
    expect(shouldOpenShareAfterSave(false, false)).toBe(false);
  });
});
