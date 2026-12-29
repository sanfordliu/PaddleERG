import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { isValidEmail } from '@/src/auth/config';

/** Device-local email from a previous successful sign-in. Not a token. */
export const REMEMBERED_EMAIL_KEY = 'paddleerg-remembered-email';

function normalizeRememberedEmail(value: string | null | undefined): string | null {
  if (!value) return null;
  const email = value.trim();
  return isValidEmail(email) ? email.toLowerCase() : null;
}

export async function loadRememberedEmail(): Promise<string | null> {
  try {
    const raw =
      Platform.OS === 'web'
        ? localStorage.getItem(REMEMBERED_EMAIL_KEY)
        : await SecureStore.getItemAsync(REMEMBERED_EMAIL_KEY);
    return normalizeRememberedEmail(raw);
  } catch {
    return null;
  }
}

export async function rememberSignInEmail(email: string | null | undefined): Promise<void> {
  const normalized = normalizeRememberedEmail(email);
  if (!normalized) return;
  try {
    if (Platform.OS === 'web') {
      localStorage.setItem(REMEMBERED_EMAIL_KEY, normalized);
      return;
    }
    await SecureStore.setItemAsync(REMEMBERED_EMAIL_KEY, normalized);
  } catch {
    // Remembering the email is optional. Sign-in already succeeded.
  }
}

export async function clearRememberedEmail(): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      localStorage.removeItem(REMEMBERED_EMAIL_KEY);
      return;
    }
    await SecureStore.deleteItemAsync(REMEMBERED_EMAIL_KEY);
  } catch {
    // Sign-out still succeeds if storage is unavailable.
  }
}
