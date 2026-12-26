import { useEffect } from 'react';
import { router, useLocalSearchParams } from 'expo-router';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { SignInPanel } from '@/src/components/auth/SignInPanel';
import { signInAvailable } from '@/src/auth/config';
import { useAuthStore } from '@/src/store/authStore';
import { useWorkoutStore } from '@/src/store/workoutStore';

export default function SignInScreen() {
  const { from } = useLocalSearchParams<{ from?: string }>();
  const hydrate = useAuthStore((s) => s.hydrate);
  const tokens = useAuthStore((s) => s.tokens);
  const hydrated = useAuthStore((s) => s.hydrated);
  const config = useAuthStore((s) => s.config);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (tokens) {
      if (from === 'history') router.replace('/history');
      // An open workout is waiting to be saved.
      else router.replace(useWorkoutStore.getState().phase === 'idle' ? '/account' : '/');
      return;
    }
    if (hydrated && !signInAvailable(config)) router.replace('/');
  }, [tokens, hydrated, config, from]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  if (!hydrated || !signInAvailable(config)) {
    return (
      <ScreenPanel title="Sign in" onClose={close} closeAccessibilityLabel="Close sign in">
        {null}
      </ScreenPanel>
    );
  }

  return (
    <ScreenPanel title="Sign in" onClose={close} closeAccessibilityLabel="Close sign in">
      <SignInPanel />
    </ScreenPanel>
  );
}
