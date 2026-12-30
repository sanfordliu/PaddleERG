import type { ReactElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { PaperProvider } from 'react-native-paper';
import { paperTheme } from '@/src/theme';
import { LibraryWorkoutCard, PlanWorkoutTile } from '../WorkoutCard';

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
        notice="ERG required"
        onStart={onStart}
      />
    );

    expect(screen.getByText('ERG required')).toBeTruthy();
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

describe('LibraryWorkoutCard', () => {
  test('opens from the body and starts only from play', async () => {
    const onOpen = jest.fn();
    const onStart = jest.fn();
    await renderTile(
      <LibraryWorkoutCard
        name="Easy 20 minutes"
        lines={['20:00', '20:00 total']}
        wide={false}
        canStart
        onStart={onStart}
        onOpen={onOpen}
      />
    );

    await fireEvent.press(screen.getByLabelText('Edit Easy 20 minutes'));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Start Easy 20 minutes'));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  test('free paddle starts without opening an editor', async () => {
    const onStart = jest.fn();
    await renderTile(
      <LibraryWorkoutCard
        name="Free paddle"
        lines={['Just start paddling', 'No steps or targets']}
        wide={false}
        canStart={false}
        onStart={onStart}
      />
    );

    expect(screen.queryByLabelText('Edit Free paddle')).toBeNull();
    expect(screen.getByLabelText('Start Free paddle')).toBeDisabled();
    await fireEvent.press(screen.getByText('Free paddle'));
    expect(onStart).not.toHaveBeenCalled();
  });
});
