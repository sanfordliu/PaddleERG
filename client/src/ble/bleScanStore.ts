import { create } from 'zustand';
import type { BleDeviceInfo } from './types';

export interface BleScanRequest {
  serviceUuid: string;
  title: string;
}

interface BleScanState {
  request: BleScanRequest | null;
  devices: BleDeviceInfo[];
  scanning: boolean;
  error: string | null;
  open: (request: BleScanRequest) => Promise<BleDeviceInfo>;
  setDevices: (devices: BleDeviceInfo[]) => void;
  setScanning: (scanning: boolean) => void;
  setError: (error: string | null) => void;
  choose: (device: BleDeviceInfo) => void;
  cancel: () => void;
}

let pending: {
  resolve: (device: BleDeviceInfo) => void;
  reject: (error: Error) => void;
} | null = null;

export const useBleScanStore = create<BleScanState>((set) => ({
  request: null,
  devices: [],
  scanning: false,
  error: null,
  open(request) {
    pending?.reject(new Error('User cancelled'));
    set({ request, devices: [], scanning: true, error: null });
    return new Promise<BleDeviceInfo>((resolve, reject) => {
      pending = { resolve, reject };
    });
  },
  setDevices(devices) {
    set({ devices });
  },
  setScanning(scanning) {
    set({ scanning });
  },
  setError(error) {
    set({ error, scanning: false });
  },
  choose(device) {
    const current = pending;
    pending = null;
    set({ request: null, devices: [], scanning: false, error: null });
    current?.resolve(device);
  },
  cancel() {
    const current = pending;
    pending = null;
    set({ request: null, devices: [], scanning: false, error: null });
    current?.reject(new Error('User cancelled'));
  },
}));

export function requestNativeBleDevice(serviceUuid: string, title: string): Promise<BleDeviceInfo> {
  return useBleScanStore.getState().open({ serviceUuid, title });
}
