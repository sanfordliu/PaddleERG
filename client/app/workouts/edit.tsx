import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Button, Icon, Switch, Text, TextInput, useTheme } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { ConfirmModal } from '@/src/components/workouts/ConfirmModal';
import { ItemMenu } from '@/src/components/workouts/ItemMenu';
import { NumberStepper } from '@/src/components/workouts/NumberStepper';
import { StartBlocked } from '@/src/components/workouts/StartBlocked';
import { StepCard } from '@/src/components/workouts/StepCard';
import { builtInWorkout } from '@paddleerg/shared';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import { space } from '@/src/theme';
import {
  parseWorkout,
  WORKOUT_FORMAT_VERSION,
  WORKOUT_LIMITS,
  type StructuredWorkout,
} from '@/src/workouts/core/format';
import { suggestedName, totalsDetail } from '@/src/workouts/core/labels';
import {
  addStep,
  applyAction,
  fromDraft,
  isPlainStep,
  newRepeatBlock,
  newStepBlock,
  newWorkoutId,
  sameWorkout,
  toDraft,
  updateBlock,
  type DraftBlock,
} from '@/src/workouts/draft';
import { useStartWorkout } from '@/src/workouts/useStartWorkout';

const SIDE_PANEL_BREAKPOINT = 900;

const parseRepeat = (text: string) => {
  const digits = text.replace(/\D/g, '');
  return digits ? Number(digits) : null;
};

export default function EditWorkoutScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const hydrated = useWorkoutLibraryStore((s) => s.hydrated);
  const saved = useWorkoutLibraryStore((s) => s.workouts.find((w) => w.id === id));
  const builtIn = id ? builtInWorkout(id)?.workout : undefined;

  if (id && !saved && !builtIn && !hydrated) return null;
  // Keyed so that opening another workout starts from its own values.
  return <WorkoutEditor key={id ?? 'new'} saved={saved} builtIn={builtIn} />;
}

function closeEditor() {
  if (router.canGoBack()) router.back();
  else router.replace('/workouts');
}

function WorkoutEditor({
  saved,
  builtIn,
}: {
  saved: StructuredWorkout | undefined;
  builtIn: StructuredWorkout | undefined;
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const wide = width >= SIDE_PANEL_BREAKPOINT;
  const saveWorkout = useWorkoutLibraryStore((s) => s.saveWorkout);
  const deleteWorkout = useWorkoutLibraryStore((s) => s.deleteWorkout);
  const { blocked, start } = useStartWorkout();

  const source = saved ?? builtIn;
  const [id] = useState(() => saved?.id ?? newWorkoutId());
  const [name, setName] = useState(source?.name ?? '');
  const [skipLastRest, setSkipLastRest] = useState(source?.skipLastRest ?? true);
  const [blocks, setBlocks] = useState<DraftBlock[]>(() =>
    source ? toDraft(source.blocks) : [newRepeatBlock()]
  );
  const [openStep, setOpenStep] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'leave' | 'delete' | null>(null);
  const [initial] = useState(() => ({ name, skipLastRest, blocks: fromDraft(blocks) }));

  const plainBlocks = fromDraft(blocks);
  const autoName = suggestedName({ blocks: plainBlocks });
  const workout: StructuredWorkout = {
    version: WORKOUT_FORMAT_VERSION,
    id,
    name: name.trim() || autoName,
    blocks: plainBlocks,
    skipLastRest,
  };
  const checked = parseWorkout(workout);
  const changed = !sameWorkout({ name, skipLastRest, blocks: plainBlocks }, initial);

  const save = () => {
    if (!checked.ok) return;
    saveWorkout(checked.workout);
    closeEditor();
  };
  const saveAndStart = () => {
    if (!checked.ok) return;
    saveWorkout(checked.workout);
    start(checked.workout);
  };
  const addBlock = (block: DraftBlock) => {
    setBlocks([...blocks, block]);
    setOpenStep(block.steps[0].key);
  };

  const renderStep = (block: DraftBlock, stepIndex: number, blockIndex: number) => {
    const step = block.steps[stepIndex];
    const plain = isPlainStep(block);
    return (
      <StepCard
        key={step.key}
        step={step}
        open={openStep === step.key}
        onToggle={() => setOpenStep(openStep === step.key ? null : step.key)}
        onChange={(next) =>
          setBlocks(
            updateBlock(blocks, block.key, (b) => ({
              ...b,
              steps: b.steps.map((s) => (s.key === step.key ? next : s)),
            }))
          )
        }
        menu={
          plain ? (
            <ItemMenu
              label={`step ${blockIndex + 1}`}
              isFirst={blockIndex === 0}
              isLast={blockIndex === blocks.length - 1}
              onAction={(action) => setBlocks(applyAction(blocks, block.key, action))}
              onRepeat={() =>
                setBlocks(updateBlock(blocks, block.key, (b) => ({ ...b, repeat: 2 })))
              }
            />
          ) : (
            <ItemMenu
              label={`step ${stepIndex + 1} in the repeat`}
              isFirst={stepIndex === 0}
              isLast={stepIndex === block.steps.length - 1}
              onAction={(action) =>
                setBlocks(
                  updateBlock(blocks, block.key, (b) => ({
                    ...b,
                    steps: applyAction(b.steps, step.key, action),
                  }))
                )
              }
            />
          )
        }
      />
    );
  };

  const nameField = (
    <TextInput
      mode="outlined"
      label="Name (optional)"
      accessibilityLabel="Workout name"
      placeholder={autoName}
      value={name}
      maxLength={WORKOUT_LIMITS.nameLength}
      onChangeText={setName}
    />
  );

  const steps = (
    <>
      {blocks.map((block, blockIndex) =>
        isPlainStep(block) ? (
          renderStep(block, 0, blockIndex)
        ) : (
          <View
            key={block.key}
            style={[
              styles.repeat,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.outlineVariant },
            ]}>
            <View style={styles.repeatHeader}>
              <Icon source="repeat" size={20} color={theme.colors.secondary} />
              <Text variant="titleMedium" style={styles.repeatTitle}>
                Repeat
              </Text>
              <NumberStepper
                compact
                label="Repeat count"
                value={block.repeat}
                {...WORKOUT_LIMITS.repeat}
                step={1}
                format={(n) => `${n}×`}
                parse={parseRepeat}
                onChange={(repeat) =>
                  setBlocks(updateBlock(blocks, block.key, (b) => ({ ...b, repeat })))
                }
              />
              <ItemMenu
                label="this repeat"
                isFirst={blockIndex === 0}
                isLast={blockIndex === blocks.length - 1}
                onAction={(action) => setBlocks(applyAction(blocks, block.key, action))}
              />
            </View>
            {block.steps.map((_, stepIndex) => renderStep(block, stepIndex, blockIndex))}
            <Button
              icon="plus"
              textColor={theme.colors.secondary}
              style={styles.addInside}
              disabled={block.steps.length >= WORKOUT_LIMITS.stepsPerBlock}
              onPress={() => {
                const next = addStep(block);
                setBlocks(updateBlock(blocks, block.key, () => next));
                setOpenStep(next.steps[next.steps.length - 1].key);
              }}>
              Add step inside repeat
            </Button>
          </View>
        )
      )}
      <View style={styles.pair}>
        <Button
          mode="outlined"
          icon="plus"
          style={styles.half}
          onPress={() => addBlock(newStepBlock())}>
          Step
        </Button>
        <Button
          mode="outlined"
          icon="repeat"
          style={styles.half}
          onPress={() => addBlock(newRepeatBlock(2))}>
          Repeat
        </Button>
      </View>
    </>
  );

  const options = (
    <>
      <View style={styles.optionRow}>
        <Text variant="bodyLarge" style={styles.optionLabel}>
          Skip the last rest
        </Text>
        <Switch
          value={skipLastRest}
          onValueChange={setSkipLastRest}
          accessibilityLabel="Skip the last rest"
        />
      </View>
      <View style={[styles.total, { backgroundColor: theme.colors.surface }]}>
        <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
          Total
        </Text>
        <Text variant="titleMedium" style={styles.totalValue}>
          {blocks.length > 0 ? totalsDetail(workout) : 'No steps yet'}
        </Text>
      </View>
      {!checked.ok && blocks.length > 0 ? (
        <Notice tone="warning" message={checked.errors[0].message} />
      ) : null}
      {saved ? (
        <Button
          icon="delete-outline"
          textColor={theme.colors.error}
          onPress={() => setConfirming('delete')}>
          Delete workout
        </Button>
      ) : null}
    </>
  );

  const actions = (
    <View style={styles.actions}>
      {blocked ? <StartBlocked reason={blocked} /> : null}
      <View style={styles.pair}>
        <Button
          mode="outlined"
          style={styles.half}
          contentStyle={styles.action}
          disabled={!checked.ok}
          onPress={save}>
          Save
        </Button>
        <Button
          mode="contained"
          icon="play"
          buttonColor={theme.colors.tertiary}
          textColor={theme.colors.onTertiary}
          style={styles.half}
          contentStyle={styles.action}
          disabled={!checked.ok || blocked != null}
          onPress={saveAndStart}>
          Save and start
        </Button>
      </View>
    </View>
  );

  return (
    <ScreenPanel
      title={saved ? 'Edit workout' : 'New workout'}
      onClose={() => (changed ? setConfirming('leave') : closeEditor())}
      closeAccessibilityLabel="Close workout"
      scroll={false}>
      {wide ? (
        <View style={styles.wide}>
          <ScrollView
            style={styles.wideSteps}
            contentContainerStyle={styles.scroll}
            keyboardShouldPersistTaps="handled">
            {steps}
          </ScrollView>
          <ScrollView style={styles.widePanel} contentContainerStyle={styles.scroll}>
            {nameField}
            {options}
            {actions}
          </ScrollView>
        </View>
      ) : (
        <>
          <ScrollView
            style={styles.fill}
            contentContainerStyle={[styles.scroll, styles.narrow]}
            keyboardShouldPersistTaps="handled">
            {nameField}
            {steps}
            {options}
          </ScrollView>
          <View style={styles.narrow}>{actions}</View>
        </>
      )}

      <ConfirmModal
        visible={confirming === 'leave'}
        title="Leave without saving"
        message="Your changes to this workout will be lost."
        keepLabel="Keep editing"
        confirmLabel="Leave without saving"
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          closeEditor();
        }}
      />
      <ConfirmModal
        visible={confirming === 'delete'}
        title="Delete workout"
        message={`Delete “${workout.name}”? Sessions you recorded with it stay saved.`}
        keepLabel="Keep workout"
        confirmLabel="Delete"
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          deleteWorkout(id);
          closeEditor();
        }}
      />
    </ScreenPanel>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { gap: space.md, paddingTop: space.xs, paddingBottom: space.xl },
  narrow: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: space.sm },
  wide: {
    flex: 1,
    flexDirection: 'row',
    gap: space.xl,
    width: '100%',
    maxWidth: 1200,
    alignSelf: 'center',
    paddingHorizontal: space.lg,
    minHeight: 0,
  },
  wideSteps: { flex: 3 },
  widePanel: { flex: 2 },
  repeat: { borderWidth: 1, borderRadius: 12, padding: space.sm, gap: space.sm },
  repeatHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.xs,
  },
  repeatTitle: { flex: 1, fontWeight: '700' },
  addInside: { alignSelf: 'flex-start' },
  pair: { flexDirection: 'row', gap: space.md },
  half: { flex: 1 },
  action: { minHeight: 48 },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 },
  optionLabel: { flex: 1 },
  total: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    borderRadius: 12,
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
  },
  totalValue: { fontWeight: '700', flexShrink: 1, textAlign: 'right' },
  actions: { gap: space.md, paddingVertical: space.sm },
});
