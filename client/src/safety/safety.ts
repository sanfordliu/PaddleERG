import AsyncStorage from '@react-native-async-storage/async-storage';
import { accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { currentUserId } from '@/src/store/authStore';

export const SAFETY_STORAGE_KEY = 'paddleerg.safetyAcknowledged';
export const PARQ_URL = 'https://eparmedx.com/print-versions-of-par-q/';

export const SAFETY_NOTICE =
  'PaddleERG cannot see training you do elsewhere or your health history. These limits lower risk. They do not make a workout safe for everyone. If you have chest pain, faint, or get unusually short of breath, stop and get medical help.';

export async function isSafetyAcknowledged(): Promise<boolean> {
  const stored = await AsyncStorage.getItem(SAFETY_STORAGE_KEY);
  if (stored === '1') return true;
  const userId = currentUserId();
  if (!userId || !useAccountStore.getState().live) return false;
  try {
    const remote = await accountApi.getSafety(userId);
    if (remote.acknowledged) {
      await AsyncStorage.setItem(SAFETY_STORAGE_KEY, '1');
      return true;
    }
  } catch {
    // The device copy is enough to decide whether to show the notice.
  }
  return false;
}

export async function acknowledgeSafety(): Promise<void> {
  await AsyncStorage.setItem(SAFETY_STORAGE_KEY, '1');
  const userId = currentUserId();
  if (!userId || !useAccountStore.getState().live) return;
  try {
    await accountApi.putSafety(userId);
  } catch {
    // The device copy still records the acknowledgement.
  }
}
