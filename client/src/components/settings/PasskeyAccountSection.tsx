import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Text, useTheme } from 'react-native-paper';
import { ConfirmModal } from '@/src/components/workouts/ConfirmModal';
import { Notice } from '@/src/components/Notice';
import type { PasskeyCredential } from '@/src/auth/api';
import { useAuthStore } from '@/src/store/authStore';
import { space } from '@/src/theme';

function passkeyLabel(passkey: PasskeyCredential): string {
  return passkey.friendlyName?.trim() || 'Passkey';
}

function passkeyDetail(passkey: PasskeyCredential): string | null {
  const parts: string[] = [];
  if (passkey.createdAt != null) {
    const ms = passkey.createdAt < 1e12 ? passkey.createdAt * 1000 : passkey.createdAt;
    parts.push(
      `Added ${new Date(ms).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })}`
    );
  }
  if (passkey.authenticatorAttachment === 'platform') parts.push('This device');
  if (passkey.authenticatorAttachment === 'cross-platform') parts.push('Security key or phone');
  return parts.length ? parts.join(' · ') : null;
}

/** Lists registered passkeys and lets the signed-in user add or revoke one. */
export function PasskeyAccountSection({ userId }: { userId: string }) {
  const theme = useTheme();
  const registerPasskey = useAuthStore((s) => s.registerPasskey);
  const listPasskeys = useAuthStore((s) => s.listPasskeys);
  const revokePasskey = useAuthStore((s) => s.revokePasskey);
  const [passkeys, setPasskeys] = useState<PasskeyCredential[] | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingRevoke, setPendingRevoke] = useState<PasskeyCredential | null>(null);
  const [message, setMessage] = useState<{
    tone: 'info' | 'success' | 'error';
    text: string;
  } | null>(null);

  const refresh = useCallback(async () => {
    const next = await listPasskeys();
    setListFailed(false);
    setPasskeys(next);
  }, [listPasskeys]);

  useEffect(() => {
    let cancelled = false;
    void listPasskeys()
      .then((next) => {
        if (!cancelled) {
          setListFailed(false);
          setPasskeys(next);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setListFailed(true);
          setPasskeys(null);
          setMessage({
            tone: 'error',
            text: e instanceof Error ? e.message : 'Could not load passkeys.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [listPasskeys, userId]);

  const addPasskey = async () => {
    if (busy) return;
    setBusy(true);
    setMessage({ tone: 'info', text: 'Creating a passkey…' });
    try {
      await registerPasskey();
      await refresh();
      setMessage({
        tone: 'success',
        text: 'Passkey added. You can use it the next time you sign in.',
      });
    } catch (e) {
      setMessage({
        tone: 'error',
        text: e instanceof Error ? e.message : 'Could not add a passkey.',
      });
    } finally {
      setBusy(false);
    }
  };

  const confirmRevoke = async () => {
    const target = pendingRevoke;
    if (!target || busy) return;
    setPendingRevoke(null);
    setBusy(true);
    setMessage({ tone: 'info', text: 'Removing passkey…' });
    try {
      await revokePasskey(target.credentialId);
      await refresh();
      setMessage({
        tone: 'success',
        text: 'Passkey removed. You can still sign in with email.',
      });
    } catch (e) {
      setMessage({
        tone: 'error',
        text: e instanceof Error ? e.message : 'Could not remove that passkey.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <Text variant="titleSmall" style={{ color: theme.colors.onSurface }}>
        Passkeys
      </Text>
      {listFailed ? null : passkeys == null ? (
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          Loading passkeys…
        </Text>
      ) : passkeys.length === 0 ? (
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          No passkeys on this account yet.
        </Text>
      ) : (
        passkeys.map((passkey) => {
          const detail = passkeyDetail(passkey);
          return (
            <View
              key={passkey.credentialId}
              style={[styles.row, { borderColor: theme.colors.outlineVariant }]}>
              <View style={styles.rowText}>
                <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
                  {passkeyLabel(passkey)}
                </Text>
                {detail ? (
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    {detail}
                  </Text>
                ) : null}
              </View>
              <Button
                mode="outlined"
                textColor={theme.colors.error}
                disabled={busy}
                onPress={() => setPendingRevoke(passkey)}>
                Revoke
              </Button>
            </View>
          );
        })
      )}
      <Button
        mode="outlined"
        icon="key-variant"
        loading={busy}
        disabled={busy}
        onPress={() => void addPasskey()}>
        Add a passkey
      </Button>
      {message ? (
        <Notice
          tone={message.tone}
          message={message.text}
          onDismiss={busy ? undefined : () => setMessage(null)}
        />
      ) : null}
      <ConfirmModal
        visible={pendingRevoke != null}
        title="Revoke passkey"
        message={
          pendingRevoke
            ? `Remove ${passkeyLabel(pendingRevoke)} from this account? You can still sign in with email, and you can add a passkey again later.`
            : ''
        }
        keepLabel="Keep passkey"
        confirmLabel="Revoke"
        onCancel={() => setPendingRevoke(null)}
        onConfirm={() => void confirmRevoke()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
    gap: space.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
});
