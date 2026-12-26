import { formatPace } from '@/src/metrics/catalog';
import { paceBands, type BandChange } from '@/src/metrics/trainingBands';
import { STRAVA_SPORT_OPTIONS } from '@/src/strava/config';

const sportLabel = (kind: BandChange['kind']) =>
  STRAVA_SPORT_OPTIONS.find((o) => o.value === kind)?.label ?? kind;

const REASON: Record<BandChange['reason'], string> = {
  first: 'Based on your first hard effort of 10 minutes or more.',
  'best-effort': 'You set a new best effort.',
  'high-heart-rate': 'Your heart rate held above the old maximum for 10 seconds.',
  'hard-efforts-lower': 'Your hard efforts on the last 3 days all came in lower.',
};

export function steadyRange(threshold: number): string {
  const steady = paceBands(threshold)[1];
  return `${formatPace(steady.fast)}–${formatPace(steady.slow)}`;
}

/** One change in plain words: what it is, the old and new value, and why. */
export function describeChange(
  change: BandChange,
  status: 'applied' | 'asking',
  /** The user set their own pace target, which the change does not touch. */
  ownPaceTarget = false
): string {
  const { kind, from, next, reason } = change;
  const kept = ownPaceTarget && kind !== 'maxHr' ? ' Your own pace target stays as it is.' : '';
  const why = `${REASON[reason]}${kept}`;
  if (kind === 'maxHr') {
    return status === 'applied'
      ? `Max heart rate changed from ${from} to ${next.value} bpm. ${why}`
      : `Change your max heart rate from ${from} to ${next.value} bpm? ${why}`;
  }
  const sport = sportLabel(kind);
  const to = steadyRange(next.value);
  if (from == null) {
    return status === 'applied'
      ? `${sport}: steady pace is now ${to} /500m. ${why}`
      : `${sport}: set your steady pace to ${to} /500m? ${why}`;
  }
  return status === 'applied'
    ? `${sport}: steady pace changed from ${steadyRange(from)} to ${to} /500m. ${why}`
    : `${sport}: change your steady pace from ${steadyRange(from)} to ${to} /500m? ${why}`;
}
