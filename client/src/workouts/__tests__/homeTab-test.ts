import { defaultHomeTab, requestedHomeTab } from '../homeTab';

test('a missing tab waits for Home to choose', () => {
  expect(requestedHomeTab(undefined)).toBeNull();
  expect(requestedHomeTab('other')).toBeNull();
});

test('an explicit tab stays on that tab', () => {
  expect(requestedHomeTab('plan')).toBe('plan');
  expect(requestedHomeTab('workouts')).toBe('workouts');
  expect(requestedHomeTab(['log'])).toBe('log');
});

test('no plan opens Workouts, and a plan keeps Plan', () => {
  expect(defaultHomeTab(false)).toBe('workouts');
  expect(defaultHomeTab(true)).toBe('plan');
});
