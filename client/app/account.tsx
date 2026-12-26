import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Text, useTheme } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { signInAvailable, visibleAuthMethods } from '@/src/auth/config';
import { useAuthStore } from '@/src/store/authStore';
import { space } from '@/src/theme';

export default function AccountScreen() {
  const theme = useTheme();
  const hydrate = useAuthStore((s) => s.hydrate);
  const tokens = useAuthStore((s) => s.tokens);
  const hydrated = useAuthStore((s) => s.hydrated);
  const config = useAuthStore((s) => s.config);
  const status = useAuthStore((s) => s.status);
  const error = useAuthStore((s) => s.error);
  const registerPasskey = useAuthStore((s) => s.registerPasskey);
  const logout = useAuthStore((s) => s.logout);
  const clearMessages = useAuthStore((s) => s.clearMessages);
  const methods = visibleAuthMethods(config);

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (!hydrated) return;
    if (!signInAvailable(config) && !tokens) {
      router.replace('/');
      return;
    }
    if (!tokens) router.replace('/sign-in');
  }, [hydrated, tokens, config]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  return (
    <ScreenPanel title="Account" onClose={close} closeAccessibilityLabel="Close account">
      <View style={styles.wrap}>
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface }}>
          {tokens?.email ?? 'Signed in'}
        </Text>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          This account is the sign-in step for saving workout history. History storage is not
          included yet.
        </Text>
        {error ? <Notice tone="error" message={error} onDismiss={clearMessages} /> : null}
        {status ? <Notice tone="info" message={status} onDismiss={clearMessages} /> : null}
        {methods.passkey ? (
          <Button mode="outlined" icon="key-variant" onPress={() => void registerPasskey()}>
            Add a passkey
          </Button>
        ) : null}
        <Button
          mode="contained"
          onPress={() => {
            void logout().then(() =>
              router.replace(signInAvailable(config) ? '/sign-in' : '/')
            );
          }}>
          Sign out
        </Button>
      </View>
    </ScreenPanel>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    gap: space.md,
    padding: space.lg,
  },
});
