import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Button, Icon, Switch, Text, TextInput, useTheme } from 'react-native-paper';
import { Notice } from '@/src/components/Notice';
import { ScreenPanel } from '@/src/components/ScreenPanel';
import { ConfirmModal } from '@/src/components/workouts/ConfirmModal';
import { DragHandle } from '@/src/components/workouts/DragHandle';
import { ItemMenu } from '@/src/components/workouts/ItemMenu';
import { NumberStepper } from '@/src/components/workouts/NumberStepper';
import { StepCard } from '@/src/components/workouts/StepCard';
import { useReorderDrag } from '@/src/components/workouts/useReorderDrag';
import { builtInWorkout, workoutMatchesDraft } from '@paddleerg/shared';
import { useHistoryStore } from '@/src/account/historyStore';
import { useAccountStore } from '@/src/account/accountStore';
import { currentUserId } from '@/src/store/authStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { useTrainingStore } from '@/src/store/trainingStore';
import { useWorkoutLibraryStore } from '@/src/store/workoutLibraryStore';
import {
  bestPacesFromAccount,
  checkEditedWorkout,
  declaredIntensityForSave,
  loadHistoryFromAccount,
} from '@/src/workouts/loadCheck';
import { useWorkoutPreviewStore } from '@/src/workouts/previewStore';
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
  moveItem,
  newRepeatBlock,
  newStepBlock,
  newWorkoutId,
  sameWorkout,
  toDraft,
  updateBlock,
  type DraftBlock,
} from '@/src/workouts/draft';

const SIDE_PANEL_BREAKPOINT = 900;

const parseRepeat = (text: string) => {
  const digits = text.replace(/\D/g, '');
  return digits ? Number(digits) : null;
};

export default function EditWorkoutScreen() {
  const { id, preview } = useLocalSearchParams<{ id?: string; preview?: string }>();
  const hydrated = useWorkoutLibraryStore((s) => s.hydrated);
  const saved = useWorkoutLibraryStore((s) => s.workouts.find((w) => w.id === id));
  const builtIn = id ? builtInWorkout(id)?.workout : undefined;
  const pending = useWorkoutPreviewStore((s) => s.preview);

  if (preview === '1' && pending) {
    return <WorkoutEditor key={`preview-${pending.workout.id}`} saved={undefined} builtIn={undefined} preview={pending} />;
  }
  if (id && !saved && !builtIn && !hydrated) return null;
  // Keyed so that opening another workout starts from its own values.
  return <WorkoutEditor key={id ?? 'new'} saved={saved} builtIn={builtIn} />;
}

function closeEditor() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

function WorkoutEditor({
  saved,
  builtIn,
  preview,
}: {
  saved: StructuredWorkout | undefined;
  builtIn: StructuredWorkout | undefined;
  preview?: import('@/src/workouts/previewStore').WorkoutPreview;
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const wide = width >= SIDE_PANEL_BREAKPOINT;
  const saveWorkout = useWorkoutLibraryStore((s) => s.saveWorkout);
  const deleteWorkout = useWorkoutLibraryStore((s) => s.deleteWorkout);
  const savedAi = useWorkoutLibraryStore((s) => (saved ? s.aiById[saved.id] : undefined));
  const history = useHistoryStore((s) => s.workouts);
  const loadHistory = useHistoryStore((s) => s.load);
  const sport = useStravaStore((s) => s.sportType);
  const threshold = useTrainingStore((s) => s.bands[sport]?.value ?? null);
  const live = useAccountStore((s) => s.live);
  const userId = currentUserId();

  const source = saved ?? builtIn ?? preview?.workout;
  const [id] = useState(() => saved?.id ?? preview?.workout.id ?? newWorkoutId());
  const [name, setName] = useState(source?.name ?? '');
  const [skipLastRest, setSkipLastRest] = useState(source?.skipLastRest ?? true);
  const [blocks, setBlocks] = useState<DraftBlock[]>(() =>
    source ? toDraft(source.blocks) : [newRepeatBlock()]
  );
  const [openStep, setOpenStep] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'leave' | 'delete' | 'load' | null>(null);
  const [loadWarning, setLoadWarning] = useState<string | null>(null);
  const [nestedDragKey, setNestedDragKey] = useState<string | null>(null);
  const [initial] = useState(() => ({ name, skipLastRest, blocks: fromDraft(blocks) }));
  const aiDraft = preview?.draft ?? savedAi?.draft ?? null;
  const aiThreshold = preview?.thresholdPaceSecondsPer500m ?? savedAi?.thresholdPaceSecondsPer500m ?? threshold;
  const blockDrag = useReorderDrag(
    blocks.map((block) => block.key),
    (from, to) => setBlocks((current) => moveItem(current, from, to))
  );
  const dragging = blockDrag.dragging || nestedDragKey != null;

  useEffect(() => {
    if (live && userId) void loadHistory();
  }, [live, loadHistory, userId]);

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

  const persist = (skipLoad = false) => {
    if (!checked.ok) return;
    const load = checkEditedWorkout(checked.workout, {
      history: loadHistoryFromAccount(history),
      bestPaceSecondsPer500m: bestPacesFromAccount(history),
      thresholdPaceSecondsPer500m: threshold,
      intensity: declaredIntensityForSave(checked.workout, {
        draft: aiDraft,
        thresholdPaceSecondsPer500m: threshold,
        builtInIntensity: builtIn ? builtInWorkout(builtIn.id)?.intensity : undefined,
      }),
    });
    if (!load.ok && !skipLoad) {
      setLoadWarning(load.message);
      setConfirming('load');
      return;
    }
    const edited = aiDraft ? !workoutMatchesDraft(checked.workout, aiDraft, aiThreshold) : false;
    saveWorkout(
      checked.workout,
      aiDraft
        ? { draft: aiDraft, edited, thresholdPaceSecondsPer500m: aiThreshold }
        : savedAi
          ? { ...savedAi, edited: true }
          : undefined
    );
    useWorkoutPreviewStore.getState().setPreview(null);
    closeEditor();
  };
  const save = () => persist(false);
  const addBlock = (block: DraftBlock) => {
    setBlocks((current) => [...current, block]);
    setOpenStep(block.steps[0].key);
  };

  const renderStep = (
    block: DraftBlock,
    stepIndex: number,
    blockIndex: number,
    stepDrag?: ReturnType<typeof useReorderDrag>
  ) => {
    const step = block.steps[stepIndex];
    const plain = isPlainStep(block);
    const drag = plain ? blockDrag : stepDrag;
    const dragKey = plain ? block.key : step.key;
    const dragLabel = plain ? `step ${blockIndex + 1}` : `step ${stepIndex + 1} in the repeat`;
    return (
      <View
        key={step.key}
        ref={drag ? drag.setRowRef(dragKey) : undefined}
        collapsable={false}>
        <StepCard
          step={step}
          open={openStep === step.key}
          onToggle={() => setOpenStep(openStep === step.key ? null : step.key)}
          onChange={(next) =>
            setBlocks((current) =>
              updateBlock(current, block.key, (b) => ({
                ...b,
                steps: b.steps.map((s) => (s.key === step.key ? next : s)),
              }))
            )
          }
          dragging={drag?.dragId === dragKey}
          dragOver={drag?.overId === dragKey && drag.dragId !== dragKey}
          dragHandle={
            drag ? (
              <DragHandle
                label={dragLabel}
                dragging={drag.dragId === dragKey}
                {...drag.handleProps(dragKey)}
              />
            ) : null
          }
          menu={
            plain ? (
              <ItemMenu
                label={`step ${blockIndex + 1}`}
                isFirst={blockIndex === 0}
                isLast={blockIndex === blocks.length - 1}
                onAction={(action) => setBlocks((current) => applyAction(current, block.key, action))}
                onRepeat={() =>
                  setBlocks((current) =>
                    updateBlock(current, block.key, (b) => ({ ...b, repeat: 2 }))
                  )
                }
              />
            ) : (
              <ItemMenu
                label={`step ${stepIndex + 1} in the repeat`}
                isFirst={stepIndex === 0}
                isLast={stepIndex === block.steps.length - 1}
                onAction={(action) =>
                  setBlocks((current) =>
                    updateBlock(current, block.key, (b) => ({
                      ...b,
                      steps: applyAction(b.steps, step.key, action),
                    }))
                  )
                }
              />
            )
          }
        />
      </View>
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
          <RepeatBlock
            key={block.key}
            block={block}
            blockIndex={blockIndex}
            blockCount={blocks.length}
            rowRef={blockDrag.setRowRef(block.key)}
            dragging={blockDrag.dragId === block.key}
            dragOver={blockDrag.overId === block.key && blockDrag.dragId !== block.key}
            handleProps={blockDrag.handleProps(block.key)}
            onOpenStep={setOpenStep}
            onChangeBlock={(next) =>
              setBlocks((current) => updateBlock(current, block.key, () => next))
            }
            onReorderSteps={(from, to) =>
              setBlocks((current) =>
                updateBlock(current, block.key, (b) => ({
                  ...b,
                  steps: moveItem(b.steps, from, to),
                }))
              )
            }
            onAction={(action) => setBlocks((current) => applyAction(current, block.key, action))}
            onDraggingChange={(active) =>
              setNestedDragKey((current) => (active ? block.key : current === block.key ? null : current))
            }
            renderStep={(stepIndex, stepDrag) => renderStep(block, stepIndex, blockIndex, stepDrag)}
          />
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
      {preview?.why ? <Notice message={preview.why} /> : null}
      {preview?.heartRateGuidance ? <Notice message={preview.heartRateGuidance} /> : null}
      {preview?.effortLabels.length &&
      workout.blocks.some((block) => block.steps.some((step) => step.kind === 'paddle' && !step.target)) ? (
        <Notice message={`Effort: ${preview.effortLabels.join(', ')}`} />
      ) : null}
      {loadWarning && confirming !== 'load' ? <Notice tone="warning" message={loadWarning} /> : null}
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
      <Button
        mode="contained"
        contentStyle={styles.action}
        disabled={!checked.ok}
        onPress={save}>
        Save
      </Button>
    </View>
  );

  return (
    <ScreenPanel
      title={saved ? 'Edit workout' : preview ? 'Preview workout' : 'New workout'}
      onClose={() => (changed ? setConfirming('leave') : closeEditor())}
      closeAccessibilityLabel="Close workout"
      scroll={false}>
      {wide ? (
        <View style={styles.wide}>
          <ScrollView
            style={styles.wideSteps}
            contentContainerStyle={styles.scroll}
            keyboardShouldPersistTaps="handled"
            scrollEnabled={!dragging}>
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
            keyboardShouldPersistTaps="handled"
            scrollEnabled={!dragging}>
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
        visible={confirming === 'load'}
        title="This workout is over a load limit"
        message={`${loadWarning ?? 'This workout goes over a load limit.'} Save it anyway?`}
        keepLabel="Keep editing"
        confirmLabel="Save anyway"
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          persist(true);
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

function RepeatBlock({
  block,
  blockIndex,
  blockCount,
  rowRef,
  dragging,
  dragOver,
  handleProps,
  onOpenStep,
  onChangeBlock,
  onReorderSteps,
  onAction,
  onDraggingChange,
  renderStep,
}: {
  block: DraftBlock;
  blockIndex: number;
  blockCount: number;
  rowRef: (node: unknown) => void;
  dragging: boolean;
  dragOver: boolean;
  handleProps: ReturnType<ReturnType<typeof useReorderDrag>['handleProps']>;
  onOpenStep: (key: string | null) => void;
  onChangeBlock: (block: DraftBlock) => void;
  onReorderSteps: (from: string, to: string) => void;
  onAction: (action: Parameters<typeof applyAction>[2]) => void;
  onDraggingChange: (dragging: boolean) => void;
  renderStep: (stepIndex: number, stepDrag: ReturnType<typeof useReorderDrag>) => ReactNode;
}) {
  const theme = useTheme();
  const onDraggingChangeRef = useRef(onDraggingChange);
  useEffect(() => {
    onDraggingChangeRef.current = onDraggingChange;
  }, [onDraggingChange]);
  const stepDrag = useReorderDrag(
    block.steps.map((step) => step.key),
    onReorderSteps
  );

  useEffect(() => {
    onDraggingChangeRef.current(stepDrag.dragging);
    return () => onDraggingChangeRef.current(false);
  }, [stepDrag.dragging]);

  return (
    <View
      ref={rowRef}
      collapsable={false}
      style={[
        styles.repeat,
        {
          backgroundColor: dragOver ? theme.colors.secondaryContainer : theme.colors.surface,
          borderColor: theme.colors.outlineVariant,
          opacity: dragging ? 0.4 : 1,
        },
      ]}>
      <View style={styles.repeatHeader}>
        <DragHandle label="this repeat" dragging={dragging} {...handleProps} />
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
          onChange={(repeat) => onChangeBlock({ ...block, repeat })}
        />
        <ItemMenu
          label="this repeat"
          isFirst={blockIndex === 0}
          isLast={blockIndex === blockCount - 1}
          onAction={onAction}
        />
      </View>
      {block.steps.map((_, stepIndex) => renderStep(stepIndex, stepDrag))}
      <Button
        icon="plus"
        textColor={theme.colors.secondary}
        style={styles.addInside}
        disabled={block.steps.length >= WORKOUT_LIMITS.stepsPerBlock}
        onPress={() => {
          const next = addStep(block);
          onChangeBlock(next);
          onOpenStep(next.steps[next.steps.length - 1].key);
        }}>
        Add step inside repeat
      </Button>
    </View>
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
