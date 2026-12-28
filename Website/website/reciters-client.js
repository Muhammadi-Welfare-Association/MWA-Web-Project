import { auth } from '@calendar/firebase/firebase.js';
import { appCheckHeaders } from './app-check-headers.js';
/**
 * Coordinator requests carry the admin's own sign-in. Public pages send none, except the form for
 * someone already signed in to My MWA, which passes that account's token.
 */
export const moduleApi = (base) => async (path, body, memberToken) => {
  const admin = path.startsWith('/admin/'),
    user = admin ? auth.currentUser : null,
    headers = { 'Content-Type': 'application/json' };
  if (user) headers.Authorization = 'Bearer ' + (await user.getIdToken());
  else if (memberToken && !admin) headers.Authorization = 'Bearer ' + memberToken;
  if (body && !admin) Object.assign(headers, await appCheckHeaders());
  let response;
  try {
    response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(30000)
    });
  } catch (error) {
    if (error.name === 'TimeoutError')
      throw Error('This took too long. Your change may have been saved; refresh before retrying.');
    throw Error('Could not reach MWA. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (admin && auth.currentUser?.uid !== user?.uid)
    throw Error('Your session changed. Refresh before continuing.');
  if (!response.ok) throw Error(data.error || 'This could not be completed. Please try again.');
  return data;
};
export const recitersApi = moduleApi('/api/reciters');
