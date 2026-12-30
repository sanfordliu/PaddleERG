import {
  CROSS_TRAINER_DATA,
  FTMS_SERVICE,
  KNOWN_CHARACTERISTICS,
  ROWER_DATA,
  normalizeUuid,
} from './constants';
import { BlePlxSession, ensureBluetoothPoweredOn } from './blePlxSession';
import { bytesToHex } from './ftms';
import type { BleAdapter, GattServiceInfo, NotificationEvent } from './types';
import type { Subscription } from 'react-native-ble-plx';

const FTMS_NOTIFY_CHARS = new Set([normalizeUuid(ROWER_DATA), normalizeUuid(CROSS_TRAINER_DATA)]);
const REMEMBERED_DEVICE_KEY = 'paddleerg-ble-device';

class FtmsNativeSession extends BlePlxSession implements BleAdapter {
  private notifyHandler: ((event: NotificationEvent) => void) | null = null;
  private readonly subscriptions: Subscription[] = [];

  protected rememberStorageKey(): string {
    return REMEMBERED_DEVICE_KEY;
  }

  protected requiredServiceUuid(): string {
    return FTMS_SERVICE;
  }

  protected missingServiceMessage(): string {
    return 'Not an FTMS machine (missing service 00001826-…).';
  }

  protected scanTitle(): string {
    return 'Choose ERG';
  }

  protected clearNotificationBindings(): void {
    this.subscriptions.length = 0;
    this.notifyHandler = null;
  }

  protected async stopNotificationsInternal(): Promise<void> {
    for (const sub of this.subscriptions) sub.remove();
    this.clearNotificationBindings();
  }

  async requestFtmsDevice() {
    await this.loadRemembered();
    await ensureBluetoothPoweredOn();
    return this.requestFilteredDevice();
  }

  async discover(): Promise<GattServiceInfo[]> {
    if (!this.device) throw new Error('Not connected');
    const services = await this.device.services();
    const result: GattServiceInfo[] = [];
    for (const service of services) {
      const chars = await this.device.characteristicsForService(service.uuid);
      result.push({
        uuid: normalizeUuid(service.uuid),
        characteristics: chars.map((c) => ({
          uuid: normalizeUuid(c.uuid),
          name: KNOWN_CHARACTERISTICS[normalizeUuid(c.uuid)],
          properties: [
            c.isReadable ? 'read' : null,
            c.isWritableWithResponse ? 'write' : null,
            c.isWritableWithoutResponse ? 'writeWithoutResponse' : null,
            c.isNotifiable ? 'notify' : null,
            c.isIndicatable ? 'indicate' : null,
          ].filter((value): value is string => value != null),
        })),
      });
    }
    return result;
  }

  async startNotifications(onNotification: (event: NotificationEvent) => void): Promise<void> {
    if (!this.device) throw new Error('Not connected');
    await this.stopNotificationsInternal();
    this.notifyHandler = onNotification;
    const chars = await this.device.characteristicsForService(FTMS_SERVICE);
    for (const char of chars) {
      if (!FTMS_NOTIFY_CHARS.has(normalizeUuid(char.uuid))) continue;
      if (!char.isNotifiable && !char.isIndicatable) continue;
      const sub = this.device.monitorCharacteristicForService(FTMS_SERVICE, char.uuid, (error, next) => {
        if (error || !next?.value || !this.notifyHandler) return;
        const bytes = this.bytesFromCharacteristic(next.value);
        if (!bytes) return;
        this.notifyHandler({
          serviceUuid: next.serviceUUID ?? FTMS_SERVICE,
          characteristicUuid: next.uuid,
          value: bytes,
          hex: bytesToHex(bytes),
          receivedAt: Date.now(),
        });
      });
      this.subscriptions.push(sub);
    }
    if (this.subscriptions.length === 0) {
      throw new Error('Connected, but no FTMS rower/cross-trainer data characteristic found.');
    }
  }

  async stopNotifications(): Promise<void> {
    await this.stopNotificationsInternal();
  }
}

export function createNativeBleAdapter(): BleAdapter {
  const session = new FtmsNativeSession();
  void session.loadRemembered();
  return session;
}
