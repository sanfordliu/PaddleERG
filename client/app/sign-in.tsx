import { useEffect } from 'react';
import { router } from 'expo-router';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { SignInPanel } from '@/src/components/auth/SignInPanel';
import { signInAvailable } from '@/src/auth/config';
import { useAuthStore } from '@/src/store/authStore';

export default function SignInScreen() {
  const hydrate = useAuthStore((s) => s.hydrate);
  const tokens = useAuthStore((s) => s.tokens);
  const hydrated = useAuthStore((s) => s.hydrated);
  const config = useAuthStore((s) => s.config);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (tokens) {
      router.replace('/account');
      return;
    }
    if (hydrated && !signInAvailable(config)) router.replace('/');
  }, [tokens, hydrated, config]);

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
