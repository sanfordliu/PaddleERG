import type { AccountErrorKind } from '@/src/account/api';
import type { PendingWorkout } from '@/src/account/pendingStore';
import type { NoticeTone } from '@/src/components/Notice';

export interface SaveStatus {
  tone: NoticeTone;
  message: string;
  /** What the user can do about it. */
  action: 'sign-in' | 'retry' | null;
}

const KEPT = 'It is kept on this device';

/** What to say about a workout the server has not confirmed. It never says the workout is saved. */
export function pendingStatus(
  pending: Pick<PendingWorkout, 'status' | 'progress' | 'message' | 'onDevice'>,
  { signedIn, blocked }: { signedIn: boolean; blocked: AccountErrorKind | null }
): SaveStatus {
  if (pending.status === 'sending') {
    const percent = Math.round(pending.progress * 100);
    return {
      tone: 'info',
      message: `Saving to your account…${percent > 0 ? ` ${percent}%` : ''}`,
      action: null,
    };
  }
  const kept = pending.onDevice
    ? KEPT
    : 'This device could not store it, so keep this page open until it is saved';
  if (pending.status === 'failed') {
    return {
      tone: 'error',
      message: `Couldn’t save to your account. ${pending.message ?? ''} ${kept}.`.replace(/ {2,}/g, ' '),
      action: 'retry',
    };
  }
  const tone = pending.onDevice ? 'warning' : 'error';
  if (!signedIn || blocked === 'signin') {
    return {
      tone,
      message: `Not saved yet. Sign in to save it to your account. ${kept}.`,
      action: 'sign-in',
    };
  }
  const why =
    blocked === 'offline'
      ? 'There is no connection to the server.'
      : blocked === 'off'
        ? 'Accounts are not available right now.'
        : blocked
          ? 'The server had a problem.'
          : 'Waiting to send it.';
  const next = pending.onDevice ? 'Kept on this device and sent automatically' : kept;
  return {
    tone: blocked || !pending.onDevice ? tone : 'info',
    message: `Not saved yet. ${why} ${next}.`,
    action: blocked ? 'retry' : null,
  };
}
