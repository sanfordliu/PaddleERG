import { Platform } from 'react-native';
import type { BleAdapter, HrBleAdapter } from './types';
import { createWebBluetoothAdapter } from './webBluetooth';
import { createNativeBleAdapter } from './nativeBle';
import { createHrWebBluetoothAdapter } from './hrWebBluetooth';
import { createNativeHrBleAdapter } from './hrNativeBle';

let singleton: BleAdapter | null = null;
let hrSingleton: HrBleAdapter | null = null;

export function bleAdapterKind(os: typeof Platform.OS = Platform.OS): 'web' | 'native' {
  return os === 'web' ? 'web' : 'native';
}

export function getBleAdapter(): BleAdapter {
  if (!singleton) {
    singleton = bleAdapterKind() === 'web' ? createWebBluetoothAdapter() : createNativeBleAdapter();
  }
  return singleton;
}

export function getHrBleAdapter(): HrBleAdapter {
  if (!hrSingleton) {
    hrSingleton =
      bleAdapterKind() === 'web' ? createHrWebBluetoothAdapter() : createNativeHrBleAdapter();
  }
  return hrSingleton;
}

export function resetBleAdaptersForTests(): void {
  singleton = null;
  hrSingleton = null;
}

export function isWebBluetoothSupported(): boolean {
  return Platform.OS === 'web' && typeof navigator !== 'undefined' && !!navigator.bluetooth;
}

/** Connect buttons use adapter availability, including native Bluetooth. */
export function isBleConnectAvailable(kind: 'erg' | 'hr' = 'erg'): boolean {
  return kind === 'hr' ? getHrBleAdapter().isAvailable() : getBleAdapter().isAvailable();
}
