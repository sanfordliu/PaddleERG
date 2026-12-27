import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, useIsFocused } from 'expo-router';
import { Button, Text, useTheme } from 'react-native-paper';
import { useAccountStore } from '@/src/account/accountStore';
import { usePendingStore, type PendingWorkout } from '@/src/account/pendingStore';
import { ImportNotice } from '@/src/components/ImportNotice';
import { Notice } from '@/src/components/Notice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { ConfirmModal } from '@/src/components/workouts/ConfirmModal';
import { signInAvailable, visibleAuthMethods } from '@/src/auth/config';
import { selectAuthEmail, selectAuthUserId, selectSignedIn, useAuthStore } from '@/src/store/authStore';
import { useWorkoutStore } from '@/src/store/workoutStore';
import { space } from '@/src/theme';

export default function AccountScreen() {
  const theme = useTheme();
  const hydrate = useAuthStore((s) => s.hydrate);
  const userId = useAuthStore(selectAuthUserId);
  const email = useAuthStore(selectAuthEmail);
  const signedIn = useAuthStore(selectSignedIn);
  const hydrated = useAuthStore((s) => s.hydrated);
  const config = useAuthStore((s) => s.config);
  const status = useAuthStore((s) => s.status);
  const error = useAuthStore((s) => s.error);
  const registerPasskey = useAuthStore((s) => s.registerPasskey);
  const logout = useAuthStore((s) => s.logout);
  const clearMessages = useAuthStore((s) => s.clearMessages);
  const methods = visibleAuthMethods(config);
  const live = useAccountStore((s) => s.live);
  const unsaved = useWorkoutStore((s) => live && s.phase !== 'idle' && !s.sessionSaved);
  const isWaiting = (p: PendingWorkout) => p.owner !== null && p.owner === userId;
  const waiting = usePendingStore((s) => s.pending.filter(isWaiting).length);
  const inPageOnly = usePendingStore((s) => s.pending.some((p) => isWaiting(p) && !p.onDevice));
  const [confirming, setConfirming] = useState(false);

  const signOut = () => {
    setConfirming(false);
    void logout().then(() => router.replace(signInAvailable(config) ? '/sign-in' : '/'));
  };

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  // Signing out in another tab must not move a screen that is open on top of this one.
  const focused = useIsFocused();
  useEffect(() => {
    if (!hydrated || !focused) return;
    if (!signInAvailable(config) && !signedIn) {
      router.replace('/');
      return;
    }
    if (!signedIn) router.replace('/sign-in');
  }, [focused, hydrated, signedIn, config]);

  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  return (
    <ScreenPanel title="Account" onClose={close} closeAccessibilityLabel="Close account">
      <View style={styles.wrap}>
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface }}>
          {email ?? 'Signed in'}
        </Text>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          {live
            ? 'Workouts you save go to this account, so you can see them on any device.'
            : 'Workouts are still saved on this device. Saving to your account is not available yet.'}
        </Text>
        {live ? (
          <Button
            mode="contained-tonal"
            icon="history"
            onPress={() => router.push({ pathname: '/workout', params: { tab: 'history' } })}>
            History
          </Button>
        ) : null}
        <Button
          mode="contained-tonal"
          icon="flag-outline"
          onPress={() => router.push({ pathname: '/settings', params: { tab: 'coaching' } })}>
          Coaching
        </Button>
        <ImportNotice always />
        {unsaved ? (
          <Notice
            tone="warning"
            message="Your workout isn’t saved yet. Save or discard it before you sign out."
          />
        ) : null}
        {error ? <Notice tone="error" message={error} onDismiss={clearMessages} /> : null}
        {status ? <Notice tone="info" message={status} onDismiss={clearMessages} /> : null}
        {methods.passkey ? (
          <Button
            mode="outlined"
            icon="key-variant"
            onPress={() => void registerPasskey().catch(() => undefined)}>
            Add a passkey
          </Button>
        ) : null}
        <Button
          mode="contained"
          disabled={unsaved}
          onPress={waiting > 0 ? () => setConfirming(true) : signOut}>
          Sign out
        </Button>
        <ConfirmModal
          visible={confirming}
          title="Sign out"
          message={`${waiting} ${waiting === 1 ? 'workout is' : 'workouts are'} not in your account yet. ${
            inPageOnly
              ? 'This device could not store everything, so workouts are lost if you close this page before you sign in again.'
              : `${waiting === 1 ? 'It stays' : 'They stay'} hidden on this device and will be sent the next time you sign in here.`
          }`}
          keepLabel="Stay signed in"
          confirmLabel="Sign out"
          onCancel={() => setConfirming(false)}
          onConfirm={signOut}
        />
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
