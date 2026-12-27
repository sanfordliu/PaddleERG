import { Redirect } from 'expo-router';
import { workoutScreenHref } from '@/src/workouts/freePaddle';

export default function HistoryRedirect() {
  return <Redirect href={workoutScreenHref('history')} />;
}
