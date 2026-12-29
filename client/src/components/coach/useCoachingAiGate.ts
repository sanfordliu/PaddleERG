import { useState } from 'react';
import { router } from 'expo-router';
import { AccountRequestError } from '@/src/account/api';
import {
  acceptCoachingDisclaimer,
  ensureCoachingAiConsent,
  isCoachingDisclaimerAccepted,
} from '@/src/account/coachingDisclaimer';
import { currentUserId } from '@/src/store/authStore';

export type CoachingAiIntent = 'goal' | 'workout' | 'plan';

/** First AI tap shows the disclaimer. Accept records it, turns hidden consent on, and opens chat. */
export function useCoachingAiGate() {
  const [visible, setVisible] = useState(false);
  const [pendingIntent, setPendingIntent] = useState<CoachingAiIntent | null>(null);
  const [pendingExtra, setPendingExtra] = useState<{ planMode?: 'new' | 'edit'; planId?: string } | undefined>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const openChat = (intent: CoachingAiIntent, extra?: { planMode?: 'new' | 'edit'; planId?: string }) => {
    router.push({ pathname: '/coach', params: { intent, ...extra } });
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } catch (e) {
      setNotice(e instanceof AccountRequestError ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const request = (intent: CoachingAiIntent, extra?: { planMode?: 'new' | 'edit'; planId?: string }) => {
    const userId = currentUserId();
    if (!userId) return;
    void run(async () => {
      if (await isCoachingDisclaimerAccepted(userId)) {
        await ensureCoachingAiConsent(userId);
        openChat(intent, extra);
        return;
      }
      setPendingIntent(intent);
      setPendingExtra(extra);
      setVisible(true);
    });
  };

  const cancel = () => {
    setVisible(false);
    setPendingIntent(null);
    setPendingExtra(undefined);
  };

  const accept = () =>
    run(async () => {
      const userId = currentUserId();
      if (!userId || !pendingIntent) return;
      await acceptCoachingDisclaimer(userId);
      await ensureCoachingAiConsent(userId);
      const intent = pendingIntent;
      const extra = pendingExtra;
      setVisible(false);
      setPendingIntent(null);
      setPendingExtra(undefined);
      openChat(intent, extra);
    });

  return { visible, busy, notice, request, cancel, accept };
}
