import type { Subscription } from 'react-native-ble-plx';
import { HEART_RATE_MEASUREMENT, HEART_RATE_SERVICE, normalizeUuid } from './constants';
import { parseHeartRateMeasurement } from './heartRate';
import { BlePlxSession, ensureBluetoothPoweredOn } from './blePlxSession';
import type { HrBleAdapter } from './types';

const HR_MEASUREMENT = normalizeUuid(HEART_RATE_MEASUREMENT);
const REMEMBERED_HR_KEY = 'paddleerg-ble-hr-device';

class HrNativeSession extends BlePlxSession implements HrBleAdapter {
  private bpmHandler: ((bpm: number) => void) | null = null;
  private subscription: Subscription | null = null;

  protected rememberStorageKey(): string {
    return REMEMBERED_HR_KEY;
  }

  protected requiredServiceUuid(): string {
    return HEART_RATE_SERVICE;
  }

  protected missingServiceMessage(): string {
    return 'Not a heart rate monitor (missing service 0000180d-…).';
  }

  protected scanTitle(): string {
    return 'Choose heart-rate strap';
  }

  protected clearNotificationBindings(): void {
    this.subscription = null;
    this.bpmHandler = null;
  }

  protected async stopNotificationsInternal(): Promise<void> {
    this.subscription?.remove();
    this.clearNotificationBindings();
  }

  async requestHeartRateDevice() {
    await this.loadRemembered();
    await ensureBluetoothPoweredOn();
    return this.requestFilteredDevice();
  }

  async startNotifications(onBpm: (bpm: number) => void): Promise<void> {
    if (!this.device) throw new Error('Not connected');
    await this.stopNotificationsInternal();
    this.bpmHandler = onBpm;
    const chars = await this.device.characteristicsForService(HEART_RATE_SERVICE);
    const char = chars.find((item) => normalizeUuid(item.uuid) === HR_MEASUREMENT);
    if (!char) throw new Error('Heart rate characteristic was not found.');
    if (!char.isNotifiable && !char.isIndicatable) {
      throw new Error('Heart rate characteristic does not support notifications.');
    }
    this.subscription = this.device.monitorCharacteristicForService(
      HEART_RATE_SERVICE,
      char.uuid,
      (error, next) => {
        if (error || !next?.value || !this.bpmHandler) return;
        const bytes = this.bytesFromCharacteristic(next.value);
        if (!bytes) return;
        const bpm = parseHeartRateMeasurement(bytes);
        if (bpm != null) this.bpmHandler(bpm);
      }
    );
  }

  async stopNotifications(): Promise<void> {
    await this.stopNotificationsInternal();
  }
}

export function createNativeHrBleAdapter(): HrBleAdapter {
  const session = new HrNativeSession();
  void session.loadRemembered();
  return session;
}
