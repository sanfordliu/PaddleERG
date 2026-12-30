import { Button } from 'react-native-paper';
import { isBleConnectAvailable } from '@/src/ble/adapter';
import { useWorkoutStore } from '@/src/store/workoutStore';

type ConnectKind = 'erg' | 'hr';

interface Props {
  kind?: ConnectKind;
  label?: string;
  connectedLabel?: string;
}

export function ConnectButton({ kind = 'erg', label, connectedLabel }: Props) {
  const connection = useWorkoutStore((s) => s.connection);
  const hrConnection = useWorkoutStore((s) => s.hrConnection);
  const chooseFtmsDevice = useWorkoutStore((s) => s.chooseFtmsDevice);
  const chooseHrDevice = useWorkoutStore((s) => s.chooseHrDevice);

  const isHr = kind === 'hr';
  const state = isHr ? hrConnection : connection;
  const busy = state === 'connecting';
  const connected = state === 'connected';
  const disabled = !isBleConnectAvailable(isHr ? 'hr' : 'erg') || busy;
  const defaultLabel = isHr ? 'Connect HR' : 'Connect ERG';

  // Avoid Paper `loading` on web: its ActivityIndicator uses RN Animated with
  // useNativeDriver, which is unsupported and spams the console.
  return (
    <Button
      mode={connected && connectedLabel ? 'contained-tonal' : 'contained'}
      icon={isHr ? 'heart' : 'bluetooth'}
      disabled={disabled || (connected && Boolean(connectedLabel))}
      compact
      onPress={() => {
        void (isHr ? chooseHrDevice() : chooseFtmsDevice());
      }}>
      {busy ? 'Connecting…' : connected && connectedLabel ? connectedLabel : (label ?? defaultLabel)}
    </Button>
  );
}
