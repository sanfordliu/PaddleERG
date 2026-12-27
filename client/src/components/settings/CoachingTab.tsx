import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Button, Switch, Text, TextInput, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { Notice } from '@/src/components/Notice';
import { useCoachingAiGate } from '@/src/components/coach/useCoachingAiGate';
import { CoachingDisclaimerModal } from '@/src/components/settings/CoachingDisclaimerModal';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { apiUrl } from '@/src/strava/config';
import { space } from '@/src/theme';

/** Free-form goal, hidden AI consent, and MCP access. */
export function CoachingTab() {
  const theme = useTheme();
  const focused = useIsFocused();
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  const gate = useCoachingAiGate();
  const [text, setText] = useState('');
  const [version, setVersion] = useState<number | null>(null);
  const [available, setAvailable] = useState(false);
  /** Stored Coaching AI consent. Hidden on this screen; still loaded and kept. */
  const [consent, setConsent] = useState(false);
  const [mcpEnabled, setMcpEnabled] = useState(false);
  const [hasToken, setHasToken] = useState(false);
  const [shownToken, setShownToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const muted = { color: theme.colors.onSurfaceVariant };

  const load = async () => {
    if (!userId || !live) return;
    const [state, mcp] = await Promise.all([accountApi.getGoals(userId), accountApi.getMcp(userId)]);
    setText(state.text ?? '');
    setVersion(state.textVersion);
    setAvailable(state.ai.available);
    setConsent(state.ai.consent);
    setMcpEnabled(mcp.enabled);
    setHasToken(mcp.hasToken);
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!focused || !userId || !live) return;
      try {
        const [state, mcp] = await Promise.all([accountApi.getGoals(userId), accountApi.getMcp(userId)]);
        if (!active) return;
        setText(state.text ?? '');
        setVersion(state.textVersion);
        setAvailable(state.ai.available);
        setConsent(state.ai.consent);
        setMcpEnabled(mcp.enabled);
        setHasToken(mcp.hasToken);
      } catch (e) {
        if (active) setNotice(e instanceof AccountRequestError ? e.message : 'Could not load coaching details.');
      }
    })();
    return () => {
      active = false;
    };
  }, [focused, live, userId]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } catch (e) {
      setNotice(e instanceof AccountRequestError ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (!userId) return;
      const saved = await accountApi.putGoals(userId, { text, version });
      setText(saved.text ?? text);
      setVersion(saved.version);
      await load();
    });

  return (
    <View>
      <SettingsSection
        title="Goal"
        hint="Write the goal in your own words. Workout building reads this text with your profile, bands and recent training.">
        {!live ? (
          <Notice message="Account storage is not set up, so goals cannot be saved yet." />
        ) : !userId ? (
          <Notice message="Sign in to save a goal with your account and activity history." />
        ) : null}
        {notice || gate.notice ? <Notice message={notice ?? gate.notice ?? ''} /> : null}
        {userId && live && !available ? (
          <Notice message="AI is switched off. You can still write and save a goal yourself." />
        ) : null}
        {userId && live ? (
          <View style={styles.block}>
            {available ? (
              <Button
                mode="contained-tonal"
                icon="flag-outline"
                onPress={() => gate.request('goal')}
                disabled={busy || gate.busy}>
                Set goal with AI
              </Button>
            ) : null}
            <TextInput
              mode="outlined"
              label="Your goal"
              value={text}
              onChangeText={setText}
              multiline
              accessibilityLabel="Your goal"
            />
            <Button mode="contained" onPress={() => void save()} disabled={busy}>
              Save goal
            </Button>
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
              style={styles.hidden}>
              <Switch
                value={consent}
                disabled
                accessibilityLabel="Use AI for coaching"
              />
            </View>
          </View>
        ) : null}
      </SettingsSection>

      <SettingsSection
        title="MCP server"
        hint="Claude and other MCP clients can use this server with a token. The in-app chat uses your sign-in instead.">
        {userId && live ? (
          <View style={styles.block}>
            <Text variant="bodyMedium" style={muted}>
              Server URL: {apiUrl('/mcp')}
            </Text>
            <View style={styles.row}>
              <Text variant="bodyLarge">Allow MCP access</Text>
              <Switch
                value={mcpEnabled}
                onValueChange={(value) =>
                  void run(async () => {
                    if (!userId) return;
                    const next = await accountApi.putMcp(userId, value);
                    setMcpEnabled(next.enabled);
                  })
                }
                disabled={busy}
                accessibilityLabel="Allow MCP access"
              />
            </View>
            {shownToken ? (
              <Notice message={`Copy this token now. It will not be shown again. ${shownToken}`} />
            ) : null}
            <Button
              mode="contained-tonal"
              onPress={() =>
                void run(async () => {
                  if (!userId) return;
                  const created = await accountApi.createMcpToken(userId);
                  setShownToken(created.token);
                  setHasToken(true);
                  setMcpEnabled(created.enabled);
                })
              }
              disabled={busy}>
              {hasToken ? 'Replace token' : 'Create token'}
            </Button>
            {hasToken ? (
              <Button
                mode="outlined"
                onPress={() =>
                  void run(async () => {
                    if (!userId) return;
                    await accountApi.revokeMcpToken(userId);
                    setHasToken(false);
                    setShownToken(null);
                  })
                }
                disabled={busy}>
                Revoke token
              </Button>
            ) : null}
          </View>
        ) : (
          <Notice message="Sign in to manage MCP access." />
        )}
      </SettingsSection>

      <CoachingDisclaimerModal
        visible={gate.visible}
        busy={gate.busy}
        onCancel={gate.cancel}
        onAccept={() => void gate.accept()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: space.md, marginHorizontal: space.md },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md },
  hidden: { display: 'none', height: 0, width: 0, overflow: 'hidden', opacity: 0 },
});
