import { router } from 'expo-router';
import { HistoryContent } from '@/src/components/history/HistoryContent';
import { ScreenPanel } from '@/src/components/ScreenPanel';

export default function HistoryScreen() {
  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  return (
    <ScreenPanel title="History" onClose={close}>
      <HistoryContent signInFrom="history" />
    </ScreenPanel>
  );
}
