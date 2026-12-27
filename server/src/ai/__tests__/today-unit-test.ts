import { parseTodayPick } from '../todayParse';
import { todayPrompt } from '../todayPrompt';
import { containsPrivateData } from '../privacy';

test('plain text replies must start with a shortlist label', () => {
  expect(parseTodayPick('B\nA steady session fits after yesterday.', ['A', 'B', 'C'])).toEqual({
    label: 'B',
    reason: 'A steady session fits after yesterday.',
  });
  expect(() => parseTodayPick('Z\nNope.', ['A', 'B'])).toThrow(/labels/);
  expect(() => parseTodayPick('A\nHold 2:30 /500m today.', ['A'])).toThrow(/pace/);
  expect(() => parseTodayPick('A\nWrite to coach@example.com please.', ['A'])).toThrow(/private/);
  expect(() => parseTodayPick('A\nNo.', ['A'])).toThrow(/sentences/);
  expect(() =>
    parseTodayPick('A\nOne. Two. Three.', ['A'])
  ).toThrow(/sentences/);
});

test('the today prompt carries summaries and no private fields', () => {
  const prompt = todayPrompt({
    feeling: 'good',
    otherTraining: 'none',
    goals: null,
    bands: {
      sport: 'Kayaking',
      thresholdPaceSecondsPer500m: 150,
      paceBands: [],
      maxHeartRateBpm: 180,
      maxHeartRateSource: 'age',
    },
    ageRange: '40-49',
    recentTraining: [],
    allowedLoad: {
      newUser: true,
      maxSessionMinutes: 30,
      hardSessionsLast7Days: 0,
      hardAllowedToday: false,
      remainingWeeklyMinutes: null,
    },
    candidates: [{ label: 'A', intensity: 'easy', minutes: 20, paddleMeters: null, steps: [] }],
  });
  expect(prompt.system).toContain("pick today's paddle-erg workout");
  expect(prompt.user).toContain('"label":"A"');
  expect(prompt.user).not.toMatch(/birthYear|strava|email|samples|accountId|workout name/i);
  expect(containsPrivateData(JSON.parse(prompt.user))).toBeNull();
});
