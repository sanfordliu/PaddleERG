import { useEffect } from 'react';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { SignInPanel } from '@/src/components/auth/SignInPanel';
import { signInAvailable } from '@/src/auth/config';
import { selectSignedIn, useAuthStore } from '@/src/store/authStore';
import { useWorkoutStore } from '@/src/store/workoutStore';

export default function SignInScreen() {
  const { from } = useLocalSearchParams<{ from?: string }>();
  const hydrate = useAuthStore((s) => s.hydrate);
  const signedIn = useAuthStore(selectSignedIn);
  const hydrated = useAuthStore((s) => s.hydrated);
  const config = useAuthStore((s) => s.config);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  const focused = useIsFocused();
  useEffect(() => {
    if (!focused) return;
    if (signedIn) {
      // Go back to the screen that asked, so it is not open twice.
      if (from === 'history') router.dismissTo('/history');
      // Home Log tab asked, so land back on that tab.
      else if (from === 'log') router.dismissTo({ pathname: '/', params: { tab: 'log' } });
      // Home Plan tab asked, so land back on that tab.
      else if (from === 'plan') router.dismissTo({ pathname: '/', params: { tab: 'plan' } });
      // An open workout is waiting to be saved.
      else if (useWorkoutStore.getState().phase !== 'idle') router.dismissTo('/workout');
      else router.replace('/account');
      return;
    }
    if (hydrated && !signInAvailable(config)) router.replace('/');
  }, [focused, signedIn, hydrated, config, from]);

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
