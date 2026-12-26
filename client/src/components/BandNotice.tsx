import { useState } from 'react';
import { Notice } from '@/src/components/Notice';
import { TestWorkoutModal } from '@/src/components/TestWorkoutModal';
import { recentCounts, type BandKind } from '@/src/metrics/trainingBands';
import { describeChange } from '@/src/metrics/trainingNotes';
import { useAthleteStore } from '@/src/store/athleteStore';
import { useStravaStore } from '@/src/store/stravaStore';
import { trainingContext, useTrainingStore } from '@/src/store/trainingStore';

/** Workouts in a sport before the app suggests a test. */
const OFFER_TEST_AFTER = 3;
const OFFER_TEST_AGAIN_MS = 30 * 86_400_000;

/** What the last workouts did to the bands: a question, a note with undo, or a test offer. */
export function BandNotice() {
  const training = useTrainingStore();
  const sportType = useStravaStore((s) => s.sportType);
  const manualMaxHr = useAthleteStore((s) => s.hrZones.maxHr != null);
  const ownPace = useAthleteStore((s) => !!s.bands.pace?.userModified);
  const [testOpen, setTestOpen] = useState(false);
  const [openedAt] = useState(() => Date.now());

  const { asking, applied, accept, decline, undo, dismissNote, dismissTest } = training;
  const shown = (kind: BandKind) => !(kind === 'maxHr' && manualMaxHr);
  const question = Object.values(asking).find((c) => shown(c.kind));
  if (question) {
    return (
      <Notice
        message={describeChange(question, 'asking', ownPace)}
        actions={[
          { label: 'Change', onPress: () => accept(question.kind) },
          { label: 'Keep current', onPress: () => decline(question.kind) },
        ]}
      />
    );
  }

  const note = Object.values(applied).find((c) => !c.seen && shown(c.kind));
  if (note) {
    return (
      <Notice
        tone="success"
        message={describeChange(note, 'applied', ownPace)}
        actions={[{ label: 'Undo', onPress: () => undo(note.kind) }]}
        onDismiss={() => dismissNote(note.kind)}
      />
    );
  }

  const counts = recentCounts(training, sportType, trainingContext(), openedAt);
  const dismissed = openedAt - (training.testDismissedAt ?? 0) < OFFER_TEST_AGAIN_MS;
  const offer =
    counts.hard === 0 && counts.workouts >= OFFER_TEST_AFTER && !dismissed && !ownPace;
  if (!offer && !testOpen) return null;
  const state = training.bands[sportType] ? 'out of date' : 'still a starting estimate';
  return (
    <>
      <Notice
        message={`Your pace bands are ${state}. A 20-minute test workout can set them.`}
        actions={[{ label: 'See the test', onPress: () => setTestOpen(true) }]}
        onDismiss={dismissTest}
      />
      <TestWorkoutModal visible={testOpen} onClose={() => setTestOpen(false)} />
    </>
  );
}
