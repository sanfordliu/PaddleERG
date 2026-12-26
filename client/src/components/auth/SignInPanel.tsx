import { useEffect, useMemo, useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';
import { Button, Divider, Text, TextInput, useTheme } from 'react-native-paper';
import { FontAwesome5 } from '@expo/vector-icons';
import { Notice } from '@/src/components/Notice';
import { isValidEmail, passwordMeetsPolicy } from '@/src/auth/config';
import { useAuthStore } from '@/src/store/authStore';
import { space } from '@/src/theme';

type Mode = 'signin' | 'signup' | 'confirm' | 'otp' | 'reset';

function openUrl(url: string) {
  if (Platform.OS === 'web') window.location.href = url;
  else void Linking.openURL(url);
}

export function SignInPanel() {
  const theme = useTheme();
  const tokens = useAuthStore((s) => s.tokens);
  const config = useAuthStore((s) => s.config);
  const status = useAuthStore((s) => s.status);
  const error = useAuthStore((s) => s.error);
  const loadConfig = useAuthStore((s) => s.loadConfig);
  const clearMessages = useAuthStore((s) => s.clearMessages);
  const signInPassword = useAuthStore((s) => s.signInPassword);
  const signUpWithEmail = useAuthStore((s) => s.signUpWithEmail);
  const confirmAccount = useAuthStore((s) => s.confirmAccount);
  const resendCode = useAuthStore((s) => s.resendCode);
  const requestEmailCode = useAuthStore((s) => s.requestEmailCode);
  const confirmEmailCode = useAuthStore((s) => s.confirmEmailCode);
  const signInPasskey = useAuthStore((s) => s.signInPasskey);
  const beginSocial = useAuthStore((s) => s.beginSocial);
  const requestPasswordReset = useAuthStore((s) => s.requestPasswordReset);
  const resetPassword = useAuthStore((s) => s.resetPassword);

  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [otpSession, setOtpSession] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    clearMessages();
    void loadConfig().catch(() => undefined);
  }, [clearMessages, loadConfig]);

  const methods = config?.methods ?? { email: true, google: true, apple: true, passkey: true };
  const configured = config?.configured ?? false;
  const emailOk = isValidEmail(email);

  const setupNote = useMemo(() => {
    if (config && !config.configured) {
      return 'Sign-in is ready in the app. Finish Cognito setup on the server to complete a live sign-in.';
    }
    return null;
  }, [config]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch {
      // Store already records the error.
    } finally {
      setBusy(false);
    }
  };

  const switchMode = (next: Mode) => {
    clearMessages();
    setMode(next);
  };

  if (tokens) {
    return (
      <View style={styles.wrap}>
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface }}>
          Signed in{tokens.email ? ` as ${tokens.email}` : ''}
        </Text>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          Workout history will use this account. History storage is not part of this change.
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <Text variant="headlineSmall" style={{ color: theme.colors.onBackground, fontWeight: '700' }}>
        {mode === 'signup' ? 'Create an account' : mode === 'reset' ? 'Reset password' : 'Sign in'}
      </Text>
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        History needs a sign-in first. Use email, Google, Apple, or a passkey.
      </Text>

      {setupNote ? <Notice tone="info" message={setupNote} /> : null}
      {error ? <Notice tone="error" message={error} onDismiss={clearMessages} /> : null}
      {status ? <Notice tone="info" message={status} onDismiss={clearMessages} /> : null}

      <TextInput
        label="Email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        keyboardType="email-address"
        autoComplete="email"
        mode="outlined"
        accessibilityLabel="Email"
      />

      {mode === 'signin' || mode === 'signup' ? (
        <TextInput
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete={mode === 'signup' ? 'new-password' : 'password'}
          mode="outlined"
          accessibilityLabel="Password"
        />
      ) : null}

      {mode === 'confirm' || mode === 'otp' || mode === 'reset' ? (
        <TextInput
          label={mode === 'otp' ? 'Sign-in code' : 'Confirmation code'}
          value={code}
          onChangeText={setCode}
          keyboardType="number-pad"
          mode="outlined"
          accessibilityLabel="Confirmation code"
        />
      ) : null}

      {mode === 'reset' ? (
        <TextInput
          label="New password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          mode="outlined"
          accessibilityLabel="New password"
        />
      ) : null}

      {mode === 'signin' ? (
        <Button
          mode="contained"
          disabled={busy || !emailOk || !password}
          onPress={() =>
            void run(async () => {
              await signInPassword(email.trim(), password);
            })
          }>
          Sign in with email
        </Button>
      ) : null}

      {mode === 'signup' ? (
        <Button
          mode="contained"
          disabled={busy || !emailOk || !passwordMeetsPolicy(password)}
          onPress={() =>
            void run(async () => {
              const next = await signUpWithEmail(email.trim(), password);
              setMode(next === 'confirm_required' ? 'confirm' : 'signin');
            })
          }>
          Create account
        </Button>
      ) : null}

      {mode === 'confirm' ? (
        <>
          <Button
            mode="contained"
            disabled={busy || !code.trim()}
            onPress={() =>
              void run(async () => {
                await confirmAccount(email.trim(), code.trim());
                setMode('signin');
              })
            }>
            Confirm email
          </Button>
          <Button mode="text" disabled={busy} onPress={() => void run(() => resendCode(email.trim()))}>
            Resend code
          </Button>
        </>
      ) : null}

      {mode === 'otp' ? (
        <Button
          mode="contained"
          disabled={busy || !code.trim() || !otpSession}
          onPress={() =>
            void run(() => confirmEmailCode(email.trim(), otpSession, code.trim()))
          }>
          Confirm sign-in code
        </Button>
      ) : null}

      {mode === 'reset' ? (
        <Button
          mode="contained"
          disabled={busy || !code.trim() || !passwordMeetsPolicy(password)}
          onPress={() =>
            void run(async () => {
              await resetPassword(email.trim(), code.trim(), password);
              setMode('signin');
            })
          }>
          Update password
        </Button>
      ) : null}

      {mode === 'signin' && methods.email ? (
        <Button
          mode="outlined"
          disabled={busy || !emailOk}
          onPress={() =>
            void run(async () => {
              const session = await requestEmailCode(email.trim());
              if (session) {
                setOtpSession(session);
                setMode('otp');
              }
            })
          }>
          Email me a sign-in code
        </Button>
      ) : null}

      {mode === 'signin' && methods.passkey ? (
        <Button
          mode="outlined"
          icon="key-variant"
          disabled={busy || !emailOk}
          onPress={() => void run(() => signInPasskey(email.trim()))}>
          Sign in with a passkey
        </Button>
      ) : null}

      {mode === 'signin' ? (
        <>
          <Divider style={styles.divider} />
          {methods.google ? (
            <Button
              mode="outlined"
              icon={({ size, color }) => <FontAwesome5 name="google" size={size} color={color} />}
              disabled={busy}
              onPress={() => {
                if (!configured) {
                  useAuthStore.setState({
                    error:
                      'Google sign-in needs Cognito plus Google OAuth credentials on the server.',
                  });
                  return;
                }
                try {
                  openUrl(beginSocial('Google'));
                } catch (e) {
                  useAuthStore.setState({
                    error: e instanceof Error ? e.message : String(e),
                  });
                }
              }}>
              Continue with Google
            </Button>
          ) : (
            <Notice
              tone="warning"
              message="Google sign-in is supported by Cognito. Add Google developer credentials to enable it."
            />
          )}
          {methods.apple ? (
            <Button
              mode="outlined"
              icon={({ size, color }) => <FontAwesome5 name="apple" size={size} color={color} />}
              disabled={busy}
              onPress={() => {
                if (!configured) {
                  useAuthStore.setState({
                    error:
                      'Apple sign-in needs Cognito plus Apple Sign In credentials on the server.',
                  });
                  return;
                }
                try {
                  openUrl(beginSocial('SignInWithApple'));
                } catch (e) {
                  useAuthStore.setState({
                    error: e instanceof Error ? e.message : String(e),
                  });
                }
              }}>
              Continue with Apple
            </Button>
          ) : (
            <Notice
              tone="warning"
              message="Apple sign-in is supported by Cognito. Add Apple Sign In credentials to enable it."
            />
          )}
        </>
      ) : null}

      <View style={styles.links}>
        {mode !== 'signin' ? (
          <Button mode="text" onPress={() => switchMode('signin')}>
            Back to sign in
          </Button>
        ) : (
          <>
            <Button mode="text" onPress={() => switchMode('signup')}>
              Create an account
            </Button>
            <Button
              mode="text"
              disabled={!emailOk}
              onPress={() =>
                void run(async () => {
                  await requestPasswordReset(email.trim());
                  setMode('reset');
                })
              }>
              Forgot password
            </Button>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    gap: space.md,
    padding: space.lg,
  },
  divider: { marginVertical: space.xs },
  links: { gap: space.xs },
});
