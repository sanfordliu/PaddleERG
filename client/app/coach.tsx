import { StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useTheme } from 'react-native-paper';
import { CoachChat } from '@/src/components/coach/CoachChat';
import { Notice } from '@/src/components/Notice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { useAccountStore } from '@/src/account/accountStore';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { space } from '@/src/theme';

export default function CoachScreen() {
  const params = useLocalSearchParams<{ intent?: string; planMode?: string; planId?: string }>();
  const intent = params.intent === 'workout' ? 'workout' : params.intent === 'plan' ? 'plan' : 'goal';
  const planMode = params.planMode === 'new' || params.planMode === 'edit' ? params.planMode : undefined;
  const planId = typeof params.planId === 'string' ? params.planId : undefined;
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  const theme = useTheme();
  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace(intent === 'goal' || planMode ? '/settings?tab=plans' : '/');
  };

  const title =
    intent === 'workout'
      ? 'Create workout with AI'
      : planMode === 'new'
        ? 'Create Plan with AI'
        : planMode === 'edit'
          ? 'Edit plan'
          : intent === 'plan'
            ? 'Plan with AI'
            : 'Set goal with AI';

  return (
    <ScreenPanel
      title={title}
      onClose={close}
      closeAccessibilityLabel="Close coaching chat"
      scroll={false}>
      <View style={[styles.column, { backgroundColor: theme.colors.background }]}>
        {!live ? (
          <Notice message="Account storage is not set up, so coaching chat cannot run yet." />
        ) : !userId ? (
          <Notice message="Sign in to use coaching chat." />
        ) : (
          <CoachChat intent={intent} planMode={planMode} planId={planId} />
        )}
      </View>
    </ScreenPanel>
  );
}

const styles = StyleSheet.create({
  column: {
    flex: 1,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    paddingHorizontal: space.sm,
    paddingBottom: space.md,
    minHeight: 0,
  },
});
