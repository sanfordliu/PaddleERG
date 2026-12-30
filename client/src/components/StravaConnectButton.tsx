import { Linking, Platform, StyleSheet, View } from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { Button } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { useStravaStore } from '@/src/store/stravaStore';
import { accents, space } from '@/src/theme';

function isErrorStatus(status: string): boolean {
  return /missing|error|fail|mismatch/i.test(status) || status.startsWith('Upload error');
}

function isUploadStatus(status: string): boolean {
  return (
    status === 'Uploading to Strava…' ||
    status.startsWith('Upload ') ||
    /^Uploaded activity #/.test(status)
  );
}

/** Shared Strava OAuth connect control + inline config/status notices. */
export function StravaConnectButton({ showNotice = true }: { showNotice?: boolean }) {
  const beginOAuth = useStravaStore((s) => s.beginOAuth);
  const beginNativeOAuth = useStravaStore((s) => s.beginNativeOAuth);
  const status = useStravaStore((s) => s.status);
  const clearStatus = useStravaStore((s) => s.clearStatus);
  const setStatus = useStravaStore((s) => s.setStatus);

  const onPress = () => {
    void (async () => {
      try {
        if (Platform.OS === 'web') {
          window.location.href = beginOAuth();
          return;
        }
        const url = await beginNativeOAuth();
        await Linking.openURL(url);
      } catch (e) {
        setStatus(e instanceof Error ? e.message : String(e));
      }
    })();
  };

  return (
    <View style={styles.wrap}>
      <Button
        mode="contained"
        buttonColor={accents.strava}
        icon={({ size, color }) => <FontAwesome5 name="strava" size={size} color={color} />}
        onPress={onPress}>
        Connect Strava
      </Button>
      {showNotice && status && !isUploadStatus(status) ? (
        <Notice
          tone={isErrorStatus(status) ? 'error' : 'info'}
          message={status}
          onDismiss={clearStatus}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'stretch',
    gap: space.md,
    alignSelf: 'stretch',
  },
});
