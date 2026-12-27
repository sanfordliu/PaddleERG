import { Redirect } from 'expo-router';

/** Old one-shot create URL. Workout building now uses the shared coaching chat. */
export default function CreateWorkoutsRedirect() {
  return <Redirect href={{ pathname: '/coach', params: { intent: 'workout' } }} />;
}
