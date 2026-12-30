import { useEffect } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { AppModal } from '@/src/components/AppModal';
import { getBleManager } from '@/src/ble/blePlxSession';
import { useBleScanStore } from '@/src/ble/bleScanStore';
import type { BleDeviceInfo } from '@/src/ble/types';
import { space } from '@/src/theme';

/** Native Bluetooth has no browser chooser, so the app scans and lists devices. */
export function BleDevicePicker() {
  const theme = useTheme();
  const request = useBleScanStore((s) => s.request);
  const devices = useBleScanStore((s) => s.devices);
  const scanning = useBleScanStore((s) => s.scanning);
  const error = useBleScanStore((s) => s.error);
  const setDevices = useBleScanStore((s) => s.setDevices);
  const setScanning = useBleScanStore((s) => s.setScanning);
  const setError = useBleScanStore((s) => s.setError);
  const choose = useBleScanStore((s) => s.choose);
  const cancel = useBleScanStore((s) => s.cancel);

  useEffect(() => {
    if (!request || Platform.OS === 'web') return;
    const found = new Map<string, BleDeviceInfo>();
    const manager = getBleManager();
    setScanning(true);
    manager.startDeviceScan([request.serviceUuid], { allowDuplicates: false }, (scanError, device) => {
      if (scanError) {
        setError(scanError.message);
        return;
      }
      if (!device) return;
      found.set(device.id, { id: device.id, name: device.name ?? device.localName ?? null });
      setDevices([...found.values()]);
    });
    return () => {
      manager.stopDeviceScan();
      setScanning(false);
    };
  }, [request, setDevices, setError, setScanning]);

  if (Platform.OS === 'web') return null;

  return (
    <AppModal
      visible={request != null}
      title={request?.title ?? 'Choose device'}
      onClose={cancel}
      closeAccessibilityLabel="Cancel device scan">
      <View style={styles.wrap}>
        <Text style={{ color: theme.colors.onSurfaceVariant }}>
          {scanning ? 'Scanning for nearby devices…' : 'Scan finished.'}
        </Text>
        {error ? <Text style={{ color: theme.colors.error }}>{error}</Text> : null}
        {devices.length === 0 && !scanning ? (
          <Text style={{ color: theme.colors.onSurfaceVariant }}>No devices found.</Text>
        ) : null}
        {devices.map((device) => (
          <Button key={device.id} mode="contained-tonal" onPress={() => choose(device)}>
            {device.name || device.id}
          </Button>
        ))}
        <Button mode="outlined" onPress={cancel}>
          Cancel
        </Button>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.md, padding: space.md },
});
