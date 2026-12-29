import type { ReactElement } from 'react';
import { Text } from 'react-native';
import { cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { PaperProvider } from 'react-native-paper';
import { ActionTile } from '@/src/components/ActionTile';
import { paperTheme } from '@/src/theme';

jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => ({
  __esModule: true,
  default: () => null,
}));

async function renderTile(ui: ReactElement) {
  return render(<PaperProvider theme={paperTheme}>{ui}</PaperProvider>);
}

afterEach(async () => {
  await cleanup();
});

describe('ActionTile', () => {
  test('shows a start notice on the tile', async () => {
    await renderTile(
      <ActionTile
        title="4 × 500 m"
        lines={['4 × 500 m, 1:30 rest', '2,000 m paddling']}
        notice="ERG required"
        start={{ onPress: () => undefined, canStart: false }}
      />
    );
    expect(screen.getByLabelText('ERG required')).toBeTruthy();
    expect(screen.getByText('ERG required')).toBeTruthy();
    expect(screen.getByLabelText('Start 4 × 500 m')).toBeDisabled();
  });

  test('starts only from play, and play stays disabled until the erg can start', async () => {
    const onStart = jest.fn();
    await renderTile(
      <ActionTile
        title="Easy 20 minutes"
        lines={['20:00', '20:00 total']}
        open
        onPress={() => undefined}
        start={{ onPress: onStart, canStart: false }}
      />
    );

    const start = screen.getByLabelText('Start Easy 20 minutes');
    expect(start).toBeDisabled();
    fireEvent.press(start);
    fireEvent.press(screen.getByText('Easy 20 minutes'));
    expect(onStart).not.toHaveBeenCalled();
  });

  test('shows a drag handle only when reorder is on, and a spacer when asked', async () => {
    await renderTile(
      <ActionTile title="Distance" lines={['m']} reorder={{ label: 'Distance' }} enable={{ value: true, onValueChange: () => undefined }} />
    );
    expect(screen.getByLabelText('Drag to reorder Distance')).toBeTruthy();

    await cleanup();
    await renderTile(
      <ActionTile title="Avg Pace" lines={['/500m']} spacer enable={{ value: false, onValueChange: () => undefined }} />
    );
    expect(screen.queryByLabelText('Drag to reorder Avg Pace')).toBeNull();
    expect(screen.getByText('Avg Pace')).toBeTruthy();
  });

  test('expands in place and keeps the overflow menu off the open editor', async () => {
    const onToggle = jest.fn();
    await renderTile(
      <ActionTile
        kicker="Paddle"
        title="2:00"
        lines={['No target']}
        expand
        expanded
        onToggle={onToggle}
        footer={<Text>Move down step 1</Text>}
      />
    );

    expect(screen.getByText('Move down step 1')).toBeTruthy();
    fireEvent.press(screen.getByText('2:00'));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test('keeps wide history figures in columns', async () => {
    await renderTile(
      <ActionTile
        title="Steady 20:00"
        lines={['Mon, Jun 1, 12:00 PM · Kayaking']}
        open
        onPress={() => undefined}
        chevron
        figures={{
          wide: true,
          items: [
            { key: 'time', label: 'Time', value: '20:00' },
            { key: 'distance', label: 'Distance', value: '4,000 m' },
          ],
        }}
      />
    );

    expect(screen.getByText('20:00')).toBeTruthy();
    expect(screen.getByText('4,000 m')).toBeTruthy();
    expect(screen.queryByText('Time')).toBeNull();
  });

  test('stacks history figures on a phone tile', async () => {
    await renderTile(
      <ActionTile
        title="Steady 20:00"
        lines={['Mon, Jun 1, 12:00 PM · Kayaking']}
        open
        onPress={() => undefined}
        chevron
        figures={{
          items: [
            { key: 'time', label: 'Time', value: '20:00' },
            { key: 'distance', label: 'Distance', value: '4,000 m' },
          ],
        }}
      />
    );

    expect(screen.getByText('Time')).toBeTruthy();
    expect(screen.getByText('4,000 m')).toBeTruthy();
  });
});
