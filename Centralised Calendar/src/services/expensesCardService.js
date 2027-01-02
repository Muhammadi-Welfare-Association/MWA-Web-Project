import { auth } from '../firebase/firebase.js';

export async function fetchEventExpensesSummary(eventId) {
  const user = auth.currentUser;
  const headers = { Accept: 'application/json' };
  if (user) headers.Authorization = 'Bearer ' + (await user.getIdToken());
  const response = await fetch(`/api/expenses/events/${encodeURIComponent(eventId)}/summary`, {
    method: 'GET',
    headers,
    cache: 'no-store',
    signal: AbortSignal.timeout(30000)
  });
  if (auth.currentUser?.uid !== user?.uid) {
    throw Error('Your session changed. Reopen the event.');
  }
  if (response.status === 403 || response.status === 401) {
    return { unauthorized: true };
  }
  const data = await response.json();
  if (!response.ok) {
    throw Error(data.error || 'Could not load event expenses summary.');
  }
  return data;
}
