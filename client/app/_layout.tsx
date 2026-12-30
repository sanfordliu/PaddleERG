import { DarkTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { PaperProvider } from 'react-native-paper';
import 'react-native-reanimated';
import { startAccount } from '@/src/account/session';
import { SafetyNotice } from '@/src/components/SafetyNotice';
import { BleDevicePicker } from '@/src/components/BleDevicePicker';
import { WorkoutRuntime } from '@/src/components/WorkoutRuntime';
import { paperTheme } from '@/src/theme';

export { ErrorBoundary } from 'expo-router';

export const unstable_settings = {
  anchor: 'index',
};

SplashScreen.preventAutoHideAsync();

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: paperTheme.colors.background,
    card: paperTheme.colors.elevation.level2,
    text: paperTheme.colors.onBackground,
    border: paperTheme.colors.outlineVariant,
    primary: paperTheme.colors.secondary,
  },
};

export default function RootLayout() {
  useEffect(() => {
    void SplashScreen.hideAsync();
    void startAccount();
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const color = paperTheme.colors.background;
    document.documentElement.style.backgroundColor = color;
    document.documentElement.style.colorScheme = 'dark';
    document.body.style.backgroundColor = color;
    const root = document.getElementById('root');
    if (root) root.style.backgroundColor = color;
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: paperTheme.colors.background }}>
      <PaperProvider theme={paperTheme}>
        <ThemeProvider value={navTheme}>
          <Stack>
            <Stack.Screen name="index" options={{ headerShown: false }} />
            <Stack.Screen name="workout" options={{ headerShown: false }} />
            <Stack.Screen
              name="settings"
              options={{ presentation: 'modal', headerShown: false }}
            />
            <Stack.Screen name="workouts/index" options={{ headerShown: false }} />
            <Stack.Screen name="workouts/edit" options={{ headerShown: false }} />
            <Stack.Screen name="workouts/today" options={{ headerShown: false }} />
            <Stack.Screen name="workouts/choose" options={{ headerShown: false }} />
            <Stack.Screen name="coach" options={{ headerShown: false }} />
            <Stack.Screen name="history/index" options={{ headerShown: false }} />
            <Stack.Screen name="history/[id]" options={{ headerShown: false }} />
            <Stack.Screen
              name="strava-callback"
              options={{
                title: 'Strava',
                headerStyle: { backgroundColor: paperTheme.colors.elevation.level2 },
                headerTintColor: paperTheme.colors.onBackground,
              }}
            />
            <Stack.Screen name="sign-in" options={{ headerShown: false }} />
            <Stack.Screen name="account" options={{ headerShown: false }} />
            <Stack.Screen
              name="auth-callback"
              options={{
                title: 'Sign in',
                headerStyle: { backgroundColor: paperTheme.colors.elevation.level2 },
                headerTintColor: paperTheme.colors.onBackground,
              }}
            />
          </Stack>
          <WorkoutRuntime />
          <BleDevicePicker />
          <SafetyNotice />
        </ThemeProvider>
      </PaperProvider>
    </GestureHandlerRootView>
  );
}
