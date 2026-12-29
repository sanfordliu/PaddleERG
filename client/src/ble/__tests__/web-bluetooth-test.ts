import { Platform } from 'react-native';
import { CROSS_TRAINER_DATA, FTMS_SERVICE, HEART_RATE_MEASUREMENT, HEART_RATE_SERVICE, ROWER_DATA } from '@/src/ble/constants';
import { createHrWebBluetoothAdapter } from '@/src/ble/hrWebBluetooth';
import { createWebBluetoothAdapter } from '@/src/ble/webBluetooth';

class FakeTarget {
  private listeners = new Map<string, Set<(ev: Event) => void>>();
  addEventListener(type: string, fn: (ev: Event) => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(fn);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, fn: (ev: Event) => void) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, target: unknown = this) {
    for (const fn of this.listeners.get(type) ?? []) fn({ target } as Event);
  }
}

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

function fakeChar(uuid: string, bytes: Uint8Array, notify = true) {
  const target = new FakeTarget();
  const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Object.assign(target, {
    uuid,
    properties: {
      read: true,
      write: false,
      writeWithoutResponse: false,
      notify,
      indicate: false,
    },
    value,
    service: { uuid },
    startNotifications: async () => undefined,
    stopNotifications: async () => undefined,
  });
}

function fakeDevice(serviceUuid: string, chars: ReturnType<typeof fakeChar>[], missing = false) {
  const target = new FakeTarget();
  const service = {
    uuid: serviceUuid,
    getCharacteristics: async () => chars,
    getCharacteristic: async (uuid: string) => {
      const found = chars.find((c) => c.uuid === uuid || c.uuid.replace(/-/g, '').includes(uuid.replace(/-/g, '').slice(-4)));
      if (!found) throw new Error('missing characteristic');
      return found;
    },
  };
  const gatt = {
    connected: false,
    connect: async () => {
      gatt.connected = true;
      return gatt;
    },
    disconnect: () => {
      gatt.connected = false;
      target.dispatch('gattserverdisconnected');
    },
    getPrimaryService: async () => {
      if (missing) throw new Error('no service');
      return service;
    },
    getPrimaryServices: async () => [service],
  };
  return Object.assign(target, { id: 'dev-1', name: 'Erg', gatt });
}

describe('web bluetooth adapters', () => {
  const { OS } = Platform;
  const originalNav = globalThis.navigator;
  const originalStorage = globalThis.localStorage;

  beforeEach(() => {
    Platform.OS = 'web';
    Object.assign(globalThis, { localStorage: memoryStorage() });
  });

  afterEach(() => {
    Platform.OS = OS;
    Object.assign(globalThis, { navigator: originalNav, localStorage: originalStorage });
  });

  test('connects an FTMS machine, notifies, and disconnects', async () => {
    const rower = fakeChar(ROWER_DATA, new Uint8Array([0, 1, 2]));
    const ignored = fakeChar(CROSS_TRAINER_DATA, new Uint8Array([1]), false);
    const device = fakeDevice(FTMS_SERVICE, [rower, ignored]);
    Object.assign(globalThis, {
      navigator: {
        bluetooth: {
          requestDevice: async () => device,
        },
      },
    });
    localStorage.setItem('paddleerg-ble-device-id', 'legacy');
    const adapter = createWebBluetoothAdapter();
    expect(adapter.isAvailable()).toBe(true);
    const info = await adapter.requestFtmsDevice();
    expect(info).toEqual({ id: 'dev-1', name: 'Erg' });
    expect(adapter.hasLiveDevice()).toBe(true);
    expect(adapter.isLinkConnected()).toBe(true);
    expect(adapter.getConnectedDevice()?.id).toBe('dev-1');
    expect(adapter.getRememberedDeviceInfo()?.name).toBe('Erg');
    expect(await adapter.discover()).toEqual([
      expect.objectContaining({ uuid: FTMS_SERVICE }),
    ]);
    const seen: number[] = [];
    await adapter.startNotifications((event) => seen.push(event.value.length));
    rower.dispatch('characteristicvaluechanged', rower);
    expect(seen).toEqual([3]);
    await adapter.stopNotifications();
    let lost = 0;
    adapter.setConnectionLostHandler(() => {
      lost += 1;
    });
    device.gatt.disconnect();
    expect(lost).toBe(1);
    expect(await adapter.reconnectRememberedDevice()).toEqual({ id: 'dev-1', name: 'Erg' });
    await adapter.disconnect();
    expect(adapter.hasLiveDevice()).toBe(false);
    expect(adapter.hasRememberedDevice()).toBe(false);
  });

  test('reports missing bluetooth, gatt, and FTMS service', async () => {
    Object.assign(globalThis, { navigator: {} });
    const adapter = createWebBluetoothAdapter();
    expect(adapter.isAvailable()).toBe(false);
    await expect(adapter.requestFtmsDevice()).rejects.toThrow(/Web Bluetooth/);

    const noGatt = Object.assign(new FakeTarget(), { id: 'x', name: null });
    Object.assign(globalThis, {
      navigator: { bluetooth: { requestDevice: async () => noGatt } },
    });
    await expect(createWebBluetoothAdapter().requestFtmsDevice()).rejects.toThrow(/no GATT/);

    const missing = fakeDevice(FTMS_SERVICE, [], true);
    Object.assign(globalThis, {
      navigator: { bluetooth: { requestDevice: async () => missing } },
    });
    await expect(createWebBluetoothAdapter().requestFtmsDevice()).rejects.toThrow(/FTMS/);

    const silent = fakeDevice(FTMS_SERVICE, [fakeChar(ROWER_DATA, new Uint8Array([1]), false)]);
    Object.assign(globalThis, {
      navigator: { bluetooth: { requestDevice: async () => silent } },
    });
    const quiet = createWebBluetoothAdapter();
    await quiet.requestFtmsDevice();
    await expect(quiet.startNotifications(() => undefined)).rejects.toThrow(/characteristic/);
    await expect(createWebBluetoothAdapter().discover()).rejects.toThrow(/Not connected/);
  });

  test('auto-reconnect notifies after a drop', async () => {
    jest.useFakeTimers();
    const device = fakeDevice(FTMS_SERVICE, [fakeChar(ROWER_DATA, new Uint8Array([1]))]);
    Object.assign(globalThis, {
      navigator: { bluetooth: { requestDevice: async () => device } },
    });
    const adapter = createWebBluetoothAdapter();
    await adapter.requestFtmsDevice();
    device.gatt.connected = false;
    const again = jest.fn();
    adapter.startAutoReconnect(again);
    await Promise.resolve();
    await jest.runOnlyPendingTimersAsync();
    adapter.stopAutoReconnect();
    jest.useRealTimers();
  });

  test('connects a heart rate strap and reads bpm', async () => {
    const hr = fakeChar(HEART_RATE_MEASUREMENT, new Uint8Array([0, 88]));
    const device = fakeDevice(HEART_RATE_SERVICE, [hr]);
    Object.assign(globalThis, {
      navigator: { bluetooth: { requestDevice: async () => device } },
    });
    const adapter = createHrWebBluetoothAdapter();
    expect(adapter.isAvailable()).toBe(true);
    await adapter.requestHeartRateDevice();
    const bpms: number[] = [];
    await adapter.startNotifications((bpm) => bpms.push(bpm));
    hr.dispatch('characteristicvaluechanged', hr);
    expect(bpms).toEqual([88]);
    await adapter.stopNotifications();
    await adapter.disconnect();

    const mute = fakeDevice(HEART_RATE_SERVICE, [
      fakeChar(HEART_RATE_MEASUREMENT, new Uint8Array([0, 70]), false),
    ]);
    Object.assign(globalThis, {
      navigator: { bluetooth: { requestDevice: async () => mute } },
    });
    const quiet = createHrWebBluetoothAdapter();
    await quiet.requestHeartRateDevice();
    await expect(quiet.startNotifications(() => undefined)).rejects.toThrow(/notifications/);
    await expect(createHrWebBluetoothAdapter().startNotifications(() => undefined)).rejects.toThrow(
      /Not connected/
    );
  });
});
