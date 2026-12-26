import { useEffect } from 'react';
import { router } from 'expo-router';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { SignInPanel } from '@/src/components/auth/SignInPanel';
import { useAuthStore } from '@/src/store/authStore';

export default function SignInScreen() {
  const hydrate = useAuthStore((s) => s.hydrate);
  const tokens = useAuthStore((s) => s.tokens);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (tokens) router.replace('/account');
  }, [tokens]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  return (
    <ScreenPanel title="Sign in" onClose={close} closeAccessibilityLabel="Close sign in">
      <SignInPanel />
    </ScreenPanel>
  );
}
