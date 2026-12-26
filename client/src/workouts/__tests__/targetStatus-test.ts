import { liveTargetValue, targetStatus } from '@/src/workouts/targetStatus';

const pace = { type: 'pace', secondsPer500m: 150 } as const;
const power = { type: 'power', watts: 200 } as const;
const rate = { type: 'strokeRate', spm: 50 } as const;

test('a slower pace is under the target', () => {
  expect(targetStatus(pace, 152.6)).toEqual({ side: 'in', far: false, text: 'On target' });
  expect(targetStatus(pace, 156)).toEqual({ side: 'under', far: false, text: '6 s slow' });
  expect(targetStatus(pace, 135)).toEqual({ side: 'over', far: true, text: '15 s fast' });
});

test('power and stroke rate below the number are under the target', () => {
  expect(targetStatus(power, 192).side).toBe('in');
  expect(targetStatus(power, 180)).toEqual({ side: 'under', far: false, text: '20 W low' });
  expect(targetStatus(power, 240)).toEqual({ side: 'over', far: true, text: '40 W high' });
  expect(targetStatus(rate, 46)).toEqual({ side: 'under', far: false, text: '4 low' });
});

test('has no live value while the erg reports none or zero', () => {
  expect(liveTargetValue(pace, { instantaneousPaceSecondsPer500m: 0 })).toBeUndefined();
  expect(liveTargetValue(power, {})).toBeUndefined();
  expect(liveTargetValue(rate, { strokeRateSpm: 48 })).toBe(48);
});
