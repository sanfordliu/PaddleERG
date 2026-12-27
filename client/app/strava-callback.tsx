import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Link, useLocalSearchParams, useRouter } from 'expo-router';
import { ActivityIndicator, Button, Text } from 'react-native-paper';
import { useStravaStore } from '@/src/store/stravaStore';
import { readStravaCallback } from '@/src/strava/callback';
import { accents } from '@/src/theme';

export default function StravaCallbackScreen() {
  const params = useLocalSearchParams<{
    sid?: string;
    error?: string;
    connected?: string;
    state?: string;
  }>();
  const completeOAuthSession = useStravaStore((s) => s.completeOAuthSession);
  const completeServerConnect = useStravaStore((s) => s.completeServerConnect);
  const setStatus = useStravaStore((s) => s.setStatus);
  const router = useRouter();
  const [message, setMessage] = useState('Finishing Strava connection…');
  const [done, setDone] = useState(false);
  const { sid, error, connected, state } = params;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = readStravaCallback({ sid, error, connected, state });
      if (result.kind === 'error' || result.kind === 'missing-session') {
        setStatus(result.message);
        setMessage(result.message);
        setDone(true);
        return;
      }
      try {
        if (result.kind === 'server-connected') await completeServerConnect();
        else await completeOAuthSession(result.sid);
        if (!cancelled) {
          setMessage('Connected to Strava.');
          setDone(true);
          setTimeout(() => router.replace('/'), 800);
        }
      } catch (e) {
        if (!cancelled) {
          const msg = e instanceof Error ? e.message : String(e);
          setStatus(msg);
          setMessage(msg);
          setDone(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sid, error, connected, state, completeOAuthSession, completeServerConnect, setStatus, router]);

  return (
    <View style={styles.wrap}>
      {!done ? <ActivityIndicator color={accents.strava} size="large" /> : null}
      <Text variant="bodyLarge" style={styles.text}>
        {message}
      </Text>
      {done ? (
        <Link href="/" asChild>
          <Button mode="contained">Continue</Button>
        </Link>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 16,
  },
  text: { textAlign: 'center' },
});
