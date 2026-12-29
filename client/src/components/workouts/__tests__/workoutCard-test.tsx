import type { ReactElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { PaperProvider } from 'react-native-paper';
import { paperTheme } from '@/src/theme';
import { PlanWorkoutTile } from '../WorkoutCard';

jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => ({
  __esModule: true,
  default: () => null,
}));

async function renderTile(ui: ReactElement) {
  return render(<PaperProvider theme={paperTheme}>{ui}</PaperProvider>);
}

describe('PlanWorkoutTile', () => {
  test('shows a disabled start when the erg is blocked', async () => {
    const onStart = jest.fn();
    await renderTile(
      <PlanWorkoutTile
        name="4-minute baseline test"
        lines={['Warm-up, 4-minute best effort, cool-down', '12:00 total']}
        highlight
        canStart={false}
        onStart={onStart}
      />
    );

    const start = screen.getByLabelText('Start 4-minute baseline test');
    expect(start).toBeDisabled();

    fireEvent.press(start);
    fireEvent.press(screen.getByText('4-minute baseline test'));
    expect(onStart).not.toHaveBeenCalled();
  });

  test('starts only from the play button when the workout can start', async () => {
    const onStart = jest.fn();
    await renderTile(
      <PlanWorkoutTile
        name="4-minute baseline test"
        lines={['Warm-up, 4-minute best effort, cool-down']}
        highlight
        canStart
        onStart={onStart}
      />
    );

    const start = screen.getByLabelText('Start 4-minute baseline test');
    expect(start).toBeEnabled();

    fireEvent.press(screen.getByText('4-minute baseline test'));
    expect(onStart).not.toHaveBeenCalled();

    fireEvent.press(start);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  test('later plan tiles have no start button', async () => {
    await renderTile(<PlanWorkoutTile name="Steady 20:00" lines={['20:00', '20:00 total']} />);
    expect(screen.queryByLabelText('Start Steady 20:00')).toBeNull();
  });
});
