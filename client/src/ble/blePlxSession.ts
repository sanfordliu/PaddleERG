import AsyncStorage from '@react-native-async-storage/async-storage';
import { BleManager, State, type Device, type Subscription } from 'react-native-ble-plx';
import { decodeBase64 } from './base64';
import { requestNativeBleDevice } from './bleScanStore';
import { normalizeUuid } from './constants';
import type { BleDeviceInfo, ConnectionLostHandler } from './types';

let manager: BleManager | null = null;

export function getBleManager(): BleManager {
  manager ??= new BleManager();
  return manager;
}

export function nativeBleAvailable(): boolean {
  try {
    getBleManager();
    return true;
  } catch {
    return false;
  }
}

function deviceInfo(device: Device): BleDeviceInfo {
  return { id: device.id, name: device.name ?? device.localName ?? null };
}

async function readRemembered(key: string): Promise<BleDeviceInfo | null> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: string; name?: string | null };
    if (!parsed?.id) return null;
    return { id: parsed.id, name: parsed.name ?? null };
  } catch {
    return null;
  }
}

async function writeRemembered(key: string, info: BleDeviceInfo | null) {
  try {
    if (info) await AsyncStorage.setItem(key, JSON.stringify(info));
    else await AsyncStorage.removeItem(key);
  } catch {
    // Remembering a device is best-effort.
  }
}

export abstract class BlePlxSession {
  protected device: Device | null = null;
  protected remembered: BleDeviceInfo | null = null;
  protected connectionLostHandler: ConnectionLostHandler | null = null;
  protected intentionalDisconnect = false;
  protected connected = false;

  private disconnectSub: Subscription | null = null;
  private autoReconnectActive = false;
  private autoReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private autoReconnectAttempt = 0;
  private autoReconnectCallback: ((device: BleDeviceInfo) => void) | null = null;
  private connectInFlight = false;
  private rememberedLoaded = false;

  protected abstract rememberStorageKey(): string;
  protected abstract requiredServiceUuid(): string;
  protected abstract missingServiceMessage(): string;
  protected abstract scanTitle(): string;
  protected abstract clearNotificationBindings(): void;
  protected abstract stopNotificationsInternal(): Promise<void>;

  isAvailable(): boolean {
    return nativeBleAvailable();
  }

  /** Public so tests and adapters can restore the last device id. */
  async loadRemembered(): Promise<void> {
    if (this.rememberedLoaded) return;
    this.remembered = await readRemembered(this.rememberStorageKey());
    this.rememberedLoaded = true;
  }

  protected async finishConnect(device: Device): Promise<BleDeviceInfo> {
    this.intentionalDisconnect = false;
    this.disconnectSub?.remove();
    const connected = (await device.isConnected()) ? device : await device.connect();
    await connected.discoverAllServicesAndCharacteristics();
    const services = await connected.services();
    const wanted = normalizeUuid(this.requiredServiceUuid());
    if (!services.some((service) => normalizeUuid(service.uuid) === wanted)) {
      this.intentionalDisconnect = true;
      try {
        await connected.cancelConnection();
      } catch {}
      this.intentionalDisconnect = false;
      throw new Error(this.missingServiceMessage());
    }
    this.device = connected;
    this.connected = true;
    const info = deviceInfo(connected);
    this.remembered = info;
    await writeRemembered(this.rememberStorageKey(), info);
    this.disconnectSub = connected.onDisconnected(() => this.handleUnexpectedDisconnect());
    return info;
  }

  protected async requestFilteredDevice(): Promise<BleDeviceInfo> {
    this.stopAutoReconnect();
    const picked = await requestNativeBleDevice(this.requiredServiceUuid(), this.scanTitle());
    const found = await getBleManager().devices([picked.id]);
    const device = found[0] ?? (await this.deviceFromScan(picked.id));
    if (!device) throw new Error('The selected Bluetooth device is no longer available.');
    return this.finishConnect(device);
  }

  private async deviceFromScan(id: string): Promise<Device | null> {
    return new Promise((resolve) => {
      const manager = getBleManager();
      const timer = setTimeout(() => {
        manager.stopDeviceScan();
        resolve(null);
      }, 8000);
      manager.startDeviceScan([this.requiredServiceUuid()], { allowDuplicates: false }, (error, device) => {
        if (error || !device) return;
        if (device.id === id) {
          clearTimeout(timer);
          manager.stopDeviceScan();
          resolve(device);
        }
      });
    });
  }

  protected async attemptReconnect(): Promise<BleDeviceInfo | null> {
    await this.loadRemembered();
    const id = this.device?.id ?? this.remembered?.id;
    if (!id || this.connectInFlight) return null;
    this.connectInFlight = true;
    try {
      if (this.device && (await this.device.isConnected())) {
        this.connected = true;
        return deviceInfo(this.device);
      }
      const connected = await getBleManager().connectToDevice(id);
      return await this.finishConnect(connected);
    } catch {
      this.connected = false;
      return null;
    } finally {
      this.connectInFlight = false;
    }
  }

  async reconnectRememberedDevice(): Promise<BleDeviceInfo | null> {
    return this.attemptReconnect();
  }

  startAutoReconnect(onReconnected: (device: BleDeviceInfo) => void): void {
    this.stopAutoReconnectInternal();
    this.autoReconnectActive = true;
    this.autoReconnectCallback = onReconnected;
    this.autoReconnectAttempt = 0;
    void (async () => {
      if (!this.autoReconnectActive) return;
      const info = await this.attemptReconnect();
      if (info) {
        this.notifyReconnected(info);
        return;
      }
      this.autoReconnectAttempt = 1;
      this.scheduleAutoReconnect();
    })();
  }

  stopAutoReconnect(): void {
    this.stopAutoReconnectInternal();
  }

  hasLiveDevice(): boolean {
    return this.device != null;
  }

  hasRememberedDevice(): boolean {
    return this.device != null || this.remembered != null;
  }

  getRememberedDeviceInfo(): BleDeviceInfo | null {
    if (this.device) return deviceInfo(this.device);
    return this.remembered;
  }

  async disconnect(): Promise<void> {
    this.intentionalDisconnect = true;
    this.stopAutoReconnectInternal();
    await this.stopNotificationsInternal();
    this.disconnectSub?.remove();
    this.disconnectSub = null;
    if (this.device) {
      try {
        await this.device.cancelConnection();
      } catch {}
    }
    this.device = null;
    this.connected = false;
    this.remembered = null;
    await writeRemembered(this.rememberStorageKey(), null);
    this.intentionalDisconnect = false;
  }

  getConnectedDevice(): BleDeviceInfo | null {
    return this.connected && this.device ? deviceInfo(this.device) : null;
  }

  isLinkConnected(): boolean {
    return this.connected && this.device != null;
  }

  setConnectionLostHandler(handler: ConnectionLostHandler | null): void {
    this.connectionLostHandler = handler;
  }

  protected bytesFromCharacteristic(value: string | null): Uint8Array | null {
    if (!value) return null;
    return decodeBase64(value);
  }

  private handleUnexpectedDisconnect() {
    this.connected = false;
    this.clearNotificationBindings();
    if (!this.intentionalDisconnect) this.connectionLostHandler?.();
  }

  private stopAutoReconnectInternal() {
    this.autoReconnectActive = false;
    this.autoReconnectCallback = null;
    this.autoReconnectAttempt = 0;
    if (this.autoReconnectTimer) {
      clearTimeout(this.autoReconnectTimer);
      this.autoReconnectTimer = null;
    }
  }

  private notifyReconnected(info: BleDeviceInfo) {
    if (!this.autoReconnectActive) return;
    const cb = this.autoReconnectCallback;
    this.stopAutoReconnectInternal();
    cb?.(info);
  }

  private scheduleAutoReconnect() {
    if (!this.autoReconnectActive) return;
    const delayMs = Math.min(8_000, 750 * 2 ** Math.min(this.autoReconnectAttempt, 3));
    this.autoReconnectTimer = setTimeout(() => {
      void (async () => {
        if (!this.autoReconnectActive) return;
        const info = await this.attemptReconnect();
        if (info) {
          this.notifyReconnected(info);
          return;
        }
        this.autoReconnectAttempt += 1;
        this.scheduleAutoReconnect();
      })();
    }, delayMs);
  }
}

export async function ensureBluetoothPoweredOn(): Promise<void> {
  const state = await getBleManager().state();
  if (state !== State.PoweredOn) {
    throw new Error('Turn on Bluetooth to connect.');
  }
}
