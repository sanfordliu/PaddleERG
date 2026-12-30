const mockMemory = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockMemory.get(key) ?? null,
    setItem: async (key: string, value: string) => void mockMemory.set(key, value),
    removeItem: async (key: string) => void mockMemory.delete(key),
  },
}));

import { encodeBase64 } from '@/src/ble/base64';
import { createNativeBleAdapter } from '@/src/ble/nativeBle';
import { createNativeHrBleAdapter } from '@/src/ble/hrNativeBle';
import { FTMS_SERVICE, HEART_RATE_SERVICE } from '@/src/ble/constants';
import { useBleScanStore } from '@/src/ble/bleScanStore';

const mockBle = (
  globalThis as {
    __paddleergMockBle?: {
      devices: Map<string, unknown>;
      mockDevice: (id: string, service: string) => unknown;
      setState: (state: string) => void;
      hideCachedDevices: (hide: boolean) => void;
    };
  }
).__paddleergMockBle!;

async function waitForScan() {
  for (let i = 0; i < 20; i += 1) {
    if (useBleScanStore.getState().request) return;
    await Promise.resolve();
  }
  throw new Error('Bluetooth scan did not start');
}

describe('native BLE sessions', () => {
  beforeEach(() => {
    mockMemory.clear();
    mockBle.devices.clear();
    mockBle.setState('PoweredOn');
    mockBle.hideCachedDevices(false);
    useBleScanStore.getState().cancel();
  });

  test('scan store resolves the chosen device and cancels a pending pick', async () => {
    const pending = useBleScanStore.getState().open({ serviceUuid: FTMS_SERVICE, title: 'Choose ERG' });
    useBleScanStore.getState().setDevices([{ id: 'erg-1', name: 'Whipr' }]);
    useBleScanStore.getState().choose({ id: 'erg-1', name: 'Whipr' });
    await expect(pending).resolves.toEqual({ id: 'erg-1', name: 'Whipr' });

    const cancelled = useBleScanStore.getState().open({ serviceUuid: HEART_RATE_SERVICE, title: 'HR' });
    useBleScanStore.getState().cancel();
    await expect(cancelled).rejects.toThrow(/cancelled/);
  });

  test('FTMS adapter connects after a scan pick and parses notifications', async () => {
    const device = mockBle.mockDevice('erg-1', FTMS_SERVICE) as {
      emit: (value: string) => void;
    };
    mockBle.devices.set('erg-1', device);
    const adapter = createNativeBleAdapter();
    const pending = adapter.requestFtmsDevice();
    await waitForScan();
    useBleScanStore.getState().choose({ id: 'erg-1', name: 'Whipr' });
    await expect(pending).resolves.toEqual({ id: 'erg-1', name: 'erg-1' });
    expect(adapter.hasLiveDevice()).toBe(true);
    const services = await adapter.discover();
    expect(services[0]?.uuid).toContain('1826');

    const seen: Uint8Array[] = [];
    await adapter.startNotifications((event) => seen.push(event.value));
    device.emit(encodeBase64(Uint8Array.from([0x00, 0x10])));
    expect(seen).toHaveLength(1);
    await adapter.stopNotifications();
    await adapter.disconnect();
    expect(adapter.hasLiveDevice()).toBe(false);
  });

  test('heart-rate adapter reports BPM from the strap characteristic', async () => {
    const device = mockBle.mockDevice('hr-1', HEART_RATE_SERVICE) as {
      emit: (value: string) => void;
    };
    mockBle.devices.set('hr-1', device);
    const adapter = createNativeHrBleAdapter();
    const pending = adapter.requestHeartRateDevice();
    await waitForScan();
    useBleScanStore.getState().choose({ id: 'hr-1', name: 'Polar' });
    await expect(pending).resolves.toMatchObject({ id: 'hr-1' });

    const bpms: number[] = [];
    await adapter.startNotifications((bpm) => bpms.push(bpm));
    device.emit(encodeBase64(Uint8Array.from([0x00, 141])));
    expect(bpms).toEqual([141]);
    await adapter.disconnect();
  });

  test('refuses Bluetooth when the radio is off and rejects a device without FTMS', async () => {
    mockBle.setState('PoweredOff');
    const adapter = createNativeBleAdapter();
    await expect(adapter.requestFtmsDevice()).rejects.toThrow(/Turn on Bluetooth/);

    mockBle.setState('PoweredOn');
    const device = mockBle.mockDevice('other', '0000180f-0000-1000-8000-00805f9b34fb');
    mockBle.devices.set('other', device);
    const pending = adapter.requestFtmsDevice();
    await waitForScan();
    useBleScanStore.getState().choose({ id: 'other', name: 'Other' });
    await expect(pending).rejects.toThrow(/Not an FTMS machine/);
  });

  test('reconnects a remembered erg and reports an unexpected drop', async () => {
    const device = mockBle.mockDevice('erg-2', FTMS_SERVICE) as {
      drop: () => void;
    };
    mockBle.devices.set('erg-2', device);
    mockMemory.set('paddleerg-ble-device', JSON.stringify({ id: 'erg-2', name: 'Whipr' }));
    const adapter = createNativeBleAdapter();
    const lost = jest.fn();
    adapter.setConnectionLostHandler(lost);
    await expect(adapter.reconnectRememberedDevice()).resolves.toMatchObject({ id: 'erg-2' });
    expect(adapter.hasRememberedDevice()).toBe(true);
    expect(adapter.getRememberedDeviceInfo()?.id).toBe('erg-2');
    device.drop();
    expect(lost).toHaveBeenCalled();
    const reconnected = jest.fn();
    adapter.startAutoReconnect(reconnected);
    await Promise.resolve();
    await Promise.resolve();
    adapter.stopAutoReconnect();
  });

  test('falls back to a scan when the remembered device is not in the manager cache', async () => {
    const device = mockBle.mockDevice('erg-3', FTMS_SERVICE);
    const adapter = createNativeBleAdapter();
    const pending = adapter.requestFtmsDevice();
    await waitForScan();
    mockBle.hideCachedDevices(true);
    mockBle.devices.set('erg-3', device);
    useBleScanStore.getState().choose({ id: 'erg-3', name: 'Whipr' });
    await expect(pending).resolves.toMatchObject({ id: 'erg-3' });
    await adapter.disconnect();
  });
});
