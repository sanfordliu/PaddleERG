import { router } from 'expo-router';
import { retryPending, usePendingStore, type PendingWorkout } from '@/src/account/pendingStore';
import { pendingStatus } from '@/src/account/saveStatus';
import { Notice } from '@/src/components/Notice';
import { selectSignedIn, useAuthStore } from '@/src/store/authStore';

/** Progress or problem of one workout that is not in the account yet. */
export function PendingNotice({ pending }: { pending: PendingWorkout }) {
  const blocked = usePendingStore((s) => s.blocked);
  const signedIn = useAuthStore(selectSignedIn);
  const { tone, message, action } = pendingStatus(pending, { signedIn, blocked });
  const actions = {
    'sign-in': { label: 'Sign in', onPress: () => router.push('/sign-in') },
    retry: { label: 'Try again', onPress: () => retryPending(pending.id) },
  };
  return <Notice tone={tone} message={message} actions={action ? [actions[action]] : undefined} />;
}

/** Whether the workout on the open summary is in the account. */
export function AccountSaveNotice({ id, confirmed }: { id: string; confirmed: boolean }) {
  const pending = usePendingStore((s) => s.pending.find((p) => p.id === id));
  if (pending) return <PendingNotice pending={pending} />;
  return confirmed ? (
    <Notice tone="success" message="Saved to your account." />
  ) : (
    <Notice message="Saving to your account…" />
  );
}
