import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { Button, Icon, Text, TextInput, useTheme } from 'react-native-paper';
import { SelectMenu } from '@/src/components/SelectMenu';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { Notice } from '@/src/components/Notice';
import { signInAvailable, visibleAuthMethods } from '@/src/auth/config';
import { ageFromBirthYear } from '@/src/metrics/bandDefaults';
import { useAuthStore } from '@/src/store/authStore';
import {
  useAthleteStore,
  type AthleteGender,
  type FitnessLevel,
} from '@/src/store/athleteStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { space } from '@/src/theme';

const GENDER_OPTIONS: { value: AthleteGender; label: string }[] = [
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'other', label: 'Other / prefer not to say' },
];

const FITNESS_OPTIONS: { value: FitnessLevel; label: string }[] = [
  { value: 'beginner', label: 'Beginner' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'advanced', label: 'Advanced' },
];

function RestingHeartRateField({
  restingHeartRateBpm,
  onCommit,
}: {
  restingHeartRateBpm: number | null;
  onCommit: (restingHeartRateBpm: number | null) => void;
}) {
  const [text, setText] = useState(restingHeartRateBpm != null ? String(restingHeartRateBpm) : '');

  const commit = () => {
    const t = text.trim();
    if (!t) {
      if (restingHeartRateBpm != null) onCommit(null);
      return;
    }
    const n = Number(t);
    if (!Number.isFinite(n) || n < 30 || n > 120) return;
    if (Math.round(n) !== restingHeartRateBpm) onCommit(Math.round(n));
  };

  return (
    <TextInput
      mode="outlined"
      dense
      label="Resting heart rate"
      value={text}
      onChangeText={setText}
      onBlur={commit}
      onSubmitEditing={commit}
      keyboardType="number-pad"
      style={styles.birthInput}
    />
  );
}

function BirthYearField({
  birthYear,
  onCommit,
}: {
  birthYear: number | null;
  onCommit: (birthYear: number | null) => void;
}) {
  const theme = useTheme();
  const [text, setText] = useState(birthYear != null ? String(birthYear) : '');
  const age = ageFromBirthYear(birthYear);

  const commit = () => {
    const t = text.trim();
    if (!t) {
      if (birthYear != null) onCommit(null);
      return;
    }
    const y = Number(t);
    if (!Number.isFinite(y) || y < 1900 || y > new Date().getFullYear()) return;
    if (Math.round(y) !== birthYear) onCommit(Math.round(y));
  };

  return (
    <View style={styles.birthRow}>
      <TextInput
        mode="outlined"
        dense
        label="Birth year"
        value={text}
        onChangeText={setText}
        onBlur={commit}
        onSubmitEditing={commit}
        keyboardType="number-pad"
        style={styles.birthInput}
      />
      <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
        Age: {age != null ? age : '—'}
      </Text>
    </View>
  );
}

function AccountCard() {
  const theme = useTheme();
  const authConfig = useAuthStore((s) => s.config);
  const authLogout = useAuthStore((s) => s.logout);
  const registerPasskey = useAuthStore((s) => s.registerPasskey);
  const userId = useAuthStore((s) => s.sessionUser?.userId ?? s.tokens?.sub ?? null);
  const accountSignedIn = Boolean(userId);
  const email = useAuthStore((s) => s.sessionUser?.email ?? s.tokens?.email ?? null);
  const showAccount = signInAvailable(authConfig) || accountSignedIn;
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState<{
    userId: string | null;
    tone: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);

  const addPasskey = async () => {
    if (passkeyBusy) return;
    setPasskeyBusy(true);
    setPasskeyMessage({ userId, tone: 'info', text: 'Creating a passkey…' });
    try {
      await registerPasskey();
      setPasskeyMessage({
        userId,
        tone: 'success',
        text: 'Passkey added. You can use it the next time you sign in.',
      });
    } catch (e) {
      setPasskeyMessage({
        userId,
        tone: 'error',
        text: e instanceof Error ? e.message : 'Could not add a passkey.',
      });
    } finally {
      setPasskeyBusy(false);
    }
  };

  if (!showAccount) return null;

  return (
    <View
      style={[
        styles.accountCard,
        { borderColor: theme.colors.outlineVariant, borderRadius: theme.roundness },
      ]}>
      <View style={styles.accountIcon}>
        <Icon source="account-outline" size={28} color={theme.colors.secondary} />
      </View>
      <View style={styles.accountText}>
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface }}>
          PaddleERG account
        </Text>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          {accountSignedIn ? `Signed in${email ? ` as ${email}` : ''}` : 'Not signed in'}
        </Text>
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {accountSignedIn
            ? 'Workouts you save go to this account, so you can see them on any device.'
            : 'Sign in to save workouts to your account and see them on any device.'}
        </Text>
      </View>
      <View style={styles.accountAction}>
        {accountSignedIn ? (
          <>
            {visibleAuthMethods(authConfig).passkey ? (
              <Button
                mode="outlined"
                icon="key-variant"
                loading={passkeyBusy}
                disabled={passkeyBusy}
                onPress={() => void addPasskey()}>
                Add a passkey
              </Button>
            ) : null}
            <Button
              mode="outlined"
              textColor={theme.colors.error}
              disabled={passkeyBusy}
              onPress={() => void authLogout()}>
              Sign out
            </Button>
          </>
        ) : (
          <Button mode="contained" onPress={() => router.push('/sign-in')}>
            Sign in
          </Button>
        )}
      </View>
      {accountSignedIn && passkeyMessage?.userId === userId ? (
        <View style={styles.passkeyMessage}>
          <Notice
            tone={passkeyMessage.tone}
            message={passkeyMessage.text}
            onDismiss={passkeyBusy ? undefined : () => setPasskeyMessage(null)}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Account sign-in and athlete profile. */
export function AthleteTab() {
  const theme = useTheme();
  const sportType = useStravaStore((s) => s.sportType);
  const profile = useAthleteStore((s) => s.profile);
  const setProfile = useAthleteStore((s) => s.setProfile);
  const applyDefaults = useAthleteStore((s) => s.applyDefaults);

  return (
    <View>
      <SettingsSection
        title="Profile"
        hint="Account sign-in, plus details used to suggest targets for SPM, pace and power.">
        <View style={styles.profileFields}>
          <AccountCard />
          <BirthYearField
            key={`birth-${profile.birthYear ?? 'none'}`}
            birthYear={profile.birthYear}
            onCommit={(birthYear) => {
              setProfile({ birthYear });
              applyDefaults(sportType, false);
            }}
          />
          <RestingHeartRateField
            key={`resting-${profile.restingHeartRateBpm ?? 'none'}`}
            restingHeartRateBpm={profile.restingHeartRateBpm}
            onCommit={(restingHeartRateBpm) => setProfile({ restingHeartRateBpm })}
          />
          <View style={styles.field}>
            <Text variant="labelLarge" style={{ color: theme.colors.onSurface }}>
              Gender
            </Text>
            <SelectMenu
              value={(profile.gender ?? 'other') as AthleteGender}
              options={GENDER_OPTIONS}
              onChange={(value) => {
                setProfile({ gender: value });
                applyDefaults(sportType, false);
              }}
              accessibilityLabel="Gender"
            />
          </View>
          <View style={styles.field}>
            <Text variant="labelLarge" style={{ color: theme.colors.onSurface }}>
              Fitness level
            </Text>
            <SelectMenu
              value={profile.fitnessLevel}
              options={FITNESS_OPTIONS}
              onChange={(value) => {
                setProfile({ fitnessLevel: value });
                applyDefaults(sportType, false);
              }}
              accessibilityLabel="Fitness level"
            />
          </View>
        </View>
      </SettingsSection>

    </View>
  );
}

const styles = StyleSheet.create({
  profileFields: {
    marginHorizontal: space.md,
    gap: space.lg,
  },
  accountCard: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.md,
    padding: space.lg,
    borderWidth: 1,
  },
  accountIcon: {
    width: 40,
    alignItems: 'center',
  },
  accountText: {
    flex: 1,
    minWidth: 180,
    gap: 2,
  },
  accountAction: {
    flexShrink: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
  },
  passkeyMessage: {
    width: '100%',
  },
  birthRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.lg,
  },
  birthInput: {
    width: 160,
  },
  field: {
    gap: space.sm,
    alignItems: 'flex-start',
  },
});
