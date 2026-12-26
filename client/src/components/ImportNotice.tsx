import { useState } from 'react';
import { useAccountStore } from '@/src/account/accountStore';
import { usePendingStore } from '@/src/account/pendingStore';
import { importDeviceWorkouts, unclaimedCount } from '@/src/account/session';
import { Notice } from '@/src/components/Notice';
import { selectAuthEmail, selectAuthUserId, useAuthStore } from '@/src/store/authStore';
import { useWorkoutStore } from '@/src/store/workoutStore';

/** Offers to move this device's workouts to the account. Asks, because they can be someone else's. */
export function ImportNotice({ always = false }: { always?: boolean }) {
  const [state, setState] = useState<'idle' | 'busy' | { error: string }>('idle');
  const user = useAuthStore(selectAuthUserId);
  const email = useAuthStore(selectAuthEmail);
  const live = useAccountStore((s) => s.live);
  const dismissed = useAccountStore((s) => !!user && s.importDismissedBy.includes(user));
  const dismissImport = useAccountStore((s) => s.dismissImport);
  const savedWorkouts = useWorkoutStore((s) => s.savedWorkouts);
  const openId = useWorkoutStore((s) =>
    s.lastSavedSummary && 'id' in s.lastSavedSummary ? s.lastSavedSummary.id : null
  );
  const pending = usePendingStore((s) => s.pending);
  const count = unclaimedCount(savedWorkouts, pending, openId);

  if (!live || !user || count === 0 || (dismissed && !always)) return null;

  const add = () => {
    setState('busy');
    importDeviceWorkouts(user).then(
      () => setState('idle'),
      (e: unknown) => setState({ error: e instanceof Error ? e.message : 'Something went wrong.' })
    );
  };
  if (state === 'busy') return <Notice message="Preparing your workouts…" />;
  const what = count === 1 ? '1 workout is' : `${count} workouts are`;
  return (
    <Notice
      tone={typeof state === 'object' ? 'error' : 'info'}
      message={
        typeof state === 'object'
          ? state.error
          : `${what} only on this device. Add ${count === 1 ? 'it' : 'them'} to ${email ?? 'your account'}?`
      }
      actions={[
        { label: typeof state === 'object' ? 'Try again' : 'Add to my account', onPress: add },
        ...(dismissed ? [] : [{ label: 'Not now', onPress: () => dismissImport(user) }]),
      ]}
    />
  );
}
