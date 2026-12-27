import { accountApi } from '@/src/account/api';

/** Same meaning as the Coaching tab paragraph this disclaimer replaced. */
export const COACHING_AI_DISCLAIMER =
  'Coaching AI sends your goal in your own words, finished pace and heart rate bands, an age range, recent PaddleERG training summaries, and today’s allowed load. It goes to Amazon Bedrock, starting in US East (N. Virginia). Processing may also run in Ohio or Oregon. Names, email, account IDs, birth year, Strava IDs, device names and second-by-second readings are not sent. Workout names are written by the app.';

type SettingsData = {
  shareOnSave?: boolean;
  stravaSportType?: string;
  coachingAiDisclaimerAccepted?: boolean;
};

function settingsData(data: unknown): SettingsData {
  return data && typeof data === 'object' ? (data as SettingsData) : {};
}

/** True when this account has already accepted the Coaching AI disclaimer. */
export async function isCoachingDisclaimerAccepted(userId: string): Promise<boolean> {
  const doc = await accountApi.getSettings(userId);
  return settingsData(doc?.data).coachingAiDisclaimerAccepted === true;
}

/** Turns the stored Coaching AI consent on. The Settings toggle is hidden; the value stays. */
export async function ensureCoachingAiConsent(userId: string): Promise<void> {
  const status = await accountApi.getAi(userId);
  if (status.consent) return;
  await accountApi.putAiConsent(userId, true);
}

/** Records acceptance on the account settings document. */
export async function acceptCoachingDisclaimer(userId: string): Promise<void> {
  const save = async () => {
    const doc = await accountApi.getSettings(userId);
    const data = settingsData(doc?.data);
    await accountApi.putSettings(userId, {
      shareOnSave: data.shareOnSave,
      stravaSportType: data.stravaSportType,
      coachingAiDisclaimerAccepted: true,
      version: doc?.version ?? null,
    });
  };
  try {
    await save();
  } catch (e) {
    const retry = e && typeof e === 'object' && 'kind' in e && (e as { kind?: string }).kind === 'retry';
    if (!retry) throw e;
    await save();
  }
}
