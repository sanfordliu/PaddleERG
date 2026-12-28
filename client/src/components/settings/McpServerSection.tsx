import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Button, Switch, Text, useTheme } from 'react-native-paper';
import { AccountRequestError, accountApi } from '@/src/account/api';
import { useAccountStore } from '@/src/account/accountStore';
import { Notice } from '@/src/components/Notice';
import { SettingsSection } from '@/src/components/settings/SettingsSection';
import { currentUserId, useAuthStore } from '@/src/store/authStore';
import { API_URL, apiUrl } from '@/src/strava/config';
import { space } from '@/src/theme';

function mcpServerUrl(path = '/mcp'): string {
  if (API_URL) return apiUrl(path);
  if (typeof window !== 'undefined' && window.location?.origin) {
    return new URL(path, window.location.origin).toString();
  }
  return apiUrl(path);
}

function McpSettings({ userId, live }: { userId: string | null; live: boolean }) {
  const theme = useTheme();
  const focused = useIsFocused();
  const [enabled, setEnabled] = useState(false);
  const [hasToken, setHasToken] = useState(false);
  const [canReveal, setCanReveal] = useState(false);
  const [shownToken, setShownToken] = useState<string | null>(null);
  const [path, setPath] = useState('/mcp');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const generation = useRef(0);
  const muted = { color: theme.colors.onSurfaceVariant };

  useEffect(() => {
    const current = ++generation.current;
    void (async () => {
      if (!focused || !userId || !live) return;
      try {
        const mcp = await accountApi.getMcp(userId);
        if (generation.current !== current) return;
        setEnabled(mcp.enabled);
        setHasToken(mcp.hasToken);
        setCanReveal(Boolean(mcp.canRevealToken));
        setPath(mcp.path || '/mcp');
        setLoaded(true);
      } catch (e) {
        if (generation.current === current) {
          setNotice(e instanceof AccountRequestError ? e.message : 'Could not load MCP server settings.');
        }
      }
    })();
    return () => {
      generation.current = current + 1;
      setShownToken(null);
      setNotice(null);
    };
  }, [focused, live, userId]);

  const run = async (work: (active: () => boolean) => Promise<void>) => {
    const current = generation.current;
    const active = () => generation.current === current && currentUserId() === userId;
    setBusy(true);
    setNotice(null);
    try {
      await work(active);
    } catch (e) {
      if (active()) setNotice(e instanceof AccountRequestError ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection
      title="MCP server"
      hint="Connect Claude and other MCP clients using this server URL and your token.">
      {notice ? <Notice tone="error" message={notice} /> : null}
      {userId && live ? (
        <View style={styles.block}>
          <View style={styles.field}>
            <Text variant="labelLarge">Server URL</Text>
            <Text variant="bodyMedium" selectable style={[muted, styles.breakable]}>
              {mcpServerUrl(path)}
            </Text>
          </View>
          <View style={styles.row}>
            <Text variant="bodyLarge">Allow MCP access</Text>
            <Switch
              value={enabled}
              onValueChange={(value) =>
                void run(async (active) => {
                  const next = await accountApi.putMcp(userId, value);
                  if (!active()) return;
                  setEnabled(next.enabled);
                  setHasToken(next.hasToken);
                  setCanReveal(Boolean(next.canRevealToken));
                  if (!next.hasToken) setShownToken(null);
                })
              }
              disabled={busy || !loaded}
              accessibilityLabel="Allow MCP access"
            />
          </View>
          {hasToken ? (
            <View style={styles.field}>
              <Text variant="labelLarge">Token</Text>
              {canReveal ? (
                <View style={styles.tokenRow}>
                  <Text
                    variant="bodyMedium"
                    selectable={shownToken != null}
                    accessibilityLabel={shownToken != null ? undefined : 'Hidden MCP token'}
                    style={[muted, styles.token, styles.breakable]}>
                    {shownToken ?? '••••••••••••••••••••'}
                  </Text>
                  <Button
                    mode="outlined"
                    compact
                    icon={shownToken != null ? 'eye-off-outline' : 'eye-outline'}
                    disabled={busy}
                    accessibilityLabel={shownToken != null ? 'Hide MCP token' : 'Show MCP token'}
                    onPress={() => {
                      if (shownToken != null) {
                        setShownToken(null);
                        return;
                      }
                      void run(async (active) => {
                        const result = await accountApi.revealMcpToken(userId);
                        if (active()) setShownToken(result.token);
                      });
                    }}>
                    {shownToken != null ? 'Hide' : 'Show'}
                  </Button>
                </View>
              ) : (
                <Text variant="bodyMedium" style={muted}>
                  Your existing token still works, but it cannot be shown again. It will become available
                  to show after an MCP client uses it. You can also replace it with a new token.
                </Text>
              )}
            </View>
          ) : null}
          <Button
            mode="contained-tonal"
            disabled={busy || !loaded}
            onPress={() =>
              void run(async (active) => {
                await accountApi.createMcpToken(userId);
                if (!active()) return;
                setShownToken(null);
                setHasToken(true);
                setCanReveal(true);
                setEnabled(true);
              })
            }>
            {hasToken ? 'Replace token' : 'Create token'}
          </Button>
          {hasToken ? (
            <Button
              mode="outlined"
              disabled={busy || !loaded}
              onPress={() =>
                void run(async (active) => {
                  await accountApi.revokeMcpToken(userId);
                  if (!active()) return;
                  setShownToken(null);
                  setHasToken(false);
                  setCanReveal(false);
                })
              }>
              Revoke token
            </Button>
          ) : null}
        </View>
      ) : (
        <Notice message="Sign in to manage MCP access." />
      )}
    </SettingsSection>
  );
}

export function McpServerSection() {
  useAuthStore((s) => s.sessionUser);
  useAuthStore((s) => s.tokens);
  const userId = currentUserId();
  const live = useAccountStore((s) => s.live);
  return <McpSettings key={`${userId ?? 'none'}:${live}`} userId={userId} live={live} />;
}

const styles = StyleSheet.create({
  block: { gap: space.md, marginHorizontal: space.md },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md },
  field: { gap: space.xs },
  tokenRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  token: { flex: 1, minWidth: 0 },
  breakable: { overflowWrap: 'anywhere' } as object,
});
