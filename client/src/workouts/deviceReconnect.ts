import type { BleDeviceInfo, ConnectionState } from '@/src/ble/types';
import type { WorkoutPhase } from '@/src/store/workoutSession';

/** Shown on Home while start stays off. */
export const ERG_START_NOTICE = 'A workout cannot start until the erg is connected.';

export const HR_DROP_NOTICE =
  'Heart-rate monitor disconnected. Reconnect it to keep using the strap.';

export function workoutSessionOpen(phase: WorkoutPhase, leadIn: boolean): boolean {
  return leadIn || phase === 'active' || phase === 'paused';
}

/** Live workout needs a chooser when the erg is not connected, including after a reload. */
export function showErgReconnect(connection: ConnectionState, sessionOpen: boolean): boolean {
  return sessionOpen && connection !== 'connected' && connection !== 'connecting';
}

/** Offer the strap again only when this workout already had one. */
export function showHrReconnect(
  hrConnection: ConnectionState,
  hrDevice: BleDeviceInfo | null,
  sessionOpen: boolean
): boolean {
  return (
    sessionOpen &&
    hrDevice != null &&
    hrConnection !== 'connected' &&
    hrConnection !== 'connecting'
  );
}

export function canResumeWorkout(connection: ConnectionState): boolean {
  return connection === 'connected';
}
