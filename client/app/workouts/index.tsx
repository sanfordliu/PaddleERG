import { Redirect } from 'expo-router';
import { workoutScreenHref } from '@/src/workouts/freePaddle';

export default function WorkoutsRedirect() {
  return <Redirect href={workoutScreenHref('workouts')} />;
}
