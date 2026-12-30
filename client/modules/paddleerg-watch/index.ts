import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

export type WatchHeartRateEvent = { bpm: number };
export type WatchSessionEvent = { state: string };

type WatchNativeModule = {
  startWatchApp(): Promise<boolean>;
  sendCommand(command: string): Promise<void>;
  isLiveHeartRateSupported(): boolean;
  addListener(
    event: 'onHeartRate',
    listener: (event: WatchHeartRateEvent) => void
  ): { remove: () => void };
  addListener(
    event: 'onSessionState',
    listener: (event: WatchSessionEvent) => void
  ): { remove: () => void };
};

const native =
  Platform.OS === 'ios'
    ? requireOptionalNativeModule<WatchNativeModule>('PaddleergWatch')
    : null;

export function isWatchCompanionAvailable(): boolean {
  return native != null && native.isLiveHeartRateSupported();
}

export async function startWatchApp(): Promise<boolean> {
  if (!native) return false;
  return native.startWatchApp();
}

export async function sendWatchCommand(command: 'pause' | 'resume' | 'end'): Promise<void> {
  if (!native) return;
  await native.sendCommand(command);
}

export function addWatchHeartRateListener(listener: (bpm: number) => void): { remove: () => void } {
  if (!native) return { remove: () => {} };
  const sub = native.addListener('onHeartRate', (event: WatchHeartRateEvent) => {
    if (typeof event?.bpm === 'number' && event.bpm > 0) listener(event.bpm);
  });
  return { remove: () => sub.remove() };
}

export function addWatchSessionListener(listener: (state: string) => void): { remove: () => void } {
  if (!native) return { remove: () => {} };
  const sub = native.addListener('onSessionState', (event: WatchSessionEvent) => {
    if (event?.state) listener(event.state);
  });
  return { remove: () => sub.remove() };
}
