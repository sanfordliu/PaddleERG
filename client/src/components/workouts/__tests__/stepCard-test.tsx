import type { ReactElement } from 'react';
import { Text } from 'react-native';
import { cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { PaperProvider } from 'react-native-paper';
import { paperTheme } from '@/src/theme';
import { ItemActions } from '../ItemMenu';
import { StepCard } from '../StepCard';
import type { DraftStep } from '@/src/workouts/draft';

jest.mock('@expo/vector-icons/MaterialCommunityIcons', () => ({
  __esModule: true,
  default: () => null,
}));

const step: DraftStep = {
  key: 's1',
  kind: 'paddle',
  end: { type: 'time', seconds: 120 },
  target: null,
};

async function renderCard(ui: ReactElement) {
  return render(<PaperProvider theme={paperTheme}>{ui}</PaperProvider>);
}

afterEach(() => {
  cleanup();
});

describe('StepCard actions', () => {
  test('keeps the overflow menu on a collapsed step', async () => {
    await renderCard(
      <StepCard
        step={step}
        open={false}
        onToggle={() => undefined}
        onChange={() => undefined}
        menu={<Text>Actions for step 1 in the repeat</Text>}
        actions={<Text>Move down step 1 in the repeat</Text>}
      />
    );

    expect(screen.getByText('Actions for step 1 in the repeat')).toBeTruthy();
    expect(screen.queryByText('Move down step 1 in the repeat')).toBeNull();
  });

  test('moves actions to the bottom of an expanded step', async () => {
    await renderCard(
      <StepCard
        step={step}
        open
        onToggle={() => undefined}
        onChange={() => undefined}
        menu={<Text>Actions for step 1 in the repeat</Text>}
        actions={<Text>Move down step 1 in the repeat</Text>}
      />
    );

    expect(screen.queryByText('Actions for step 1 in the repeat')).toBeNull();
    expect(screen.getByText('Move down step 1 in the repeat')).toBeTruthy();
  });
});

describe('ItemActions', () => {
  test('keeps every nested-step action and disables Move up on the first step', async () => {
    await renderCard(
      <ItemActions label="step 1 in the repeat" isFirst isLast={false} onAction={() => undefined} />
    );

    expect(screen.getByLabelText('Move up step 1 in the repeat')).toBeDisabled();
    expect(screen.getByLabelText('Move down step 1 in the repeat')).toBeEnabled();
    expect(screen.getByLabelText('Duplicate step 1 in the repeat')).toBeTruthy();
    expect(screen.getByLabelText('Delete step 1 in the repeat')).toBeTruthy();
    expect(screen.queryByText('Repeat this step')).toBeNull();
  });

  test('shows Repeat this step for a plain step', async () => {
    const onRepeat = jest.fn();
    await renderCard(
      <ItemActions
        label="step 1"
        isFirst
        isLast
        onAction={() => undefined}
        onRepeat={onRepeat}
      />
    );

    fireEvent.press(screen.getByText('Repeat this step'));
    expect(onRepeat).toHaveBeenCalledTimes(1);
  });
});
