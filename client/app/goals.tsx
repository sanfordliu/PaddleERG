import { Redirect } from 'expo-router';

/** Old goals conversation URL. Coaching now lives on Settings and the shared chat. */
export default function GoalsRedirect() {
  return <Redirect href={{ pathname: '/coach', params: { intent: 'goal' } }} />;
}
