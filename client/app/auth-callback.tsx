import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Link, useLocalSearchParams, useRouter } from 'expo-router';
import { ActivityIndicator, Button, Text } from 'react-native-paper';
import { useAuthStore } from '@/src/store/authStore';
import { useWorkoutStore } from '@/src/store/workoutStore';

export default function AuthCallbackScreen() {
  const params = useLocalSearchParams<{ sid?: string; error?: string }>();
  const completeSocialSession = useAuthStore((s) => s.completeSocialSession);
  const router = useRouter();
  const [message, setMessage] = useState('Finishing sign-in…');
  const [done, setDone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (params.error) {
        setMessage(`Sign-in error: ${params.error}`);
        setDone(true);
        return;
      }
      if (!params.sid) {
        setMessage('No session id received from the server.');
        setDone(true);
        return;
      }
      try {
        await completeSocialSession(String(params.sid));
        if (!cancelled) {
          setMessage('Signed in.');
          setDone(true);
          const next = useWorkoutStore.getState().phase === 'idle' ? '/account' : '/';
          setTimeout(() => router.replace(next), 800);
        }
      } catch (e) {
        if (!cancelled) {
          setMessage(e instanceof Error ? e.message : String(e));
          setDone(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [params.sid, params.error, completeSocialSession, router]);

  return (
    <View style={styles.wrap}>
      {!done ? <ActivityIndicator size="large" /> : null}
      <Text variant="bodyLarge" style={styles.text}>
        {message}
      </Text>
      {done ? (
        <Link href="/sign-in" asChild>
          <Button mode="contained">Back to sign in</Button>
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
