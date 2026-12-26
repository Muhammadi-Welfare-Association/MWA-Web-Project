// The admin switches as the website sees them, or null when they could not be read.
export async function readStatus(fetcher = fetch) {
  try {
    const response = await fetcher('/api/khadim-status', {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) return null;
    const status = await response.json();
    return {
      off: status.enabled === false,
      voice: status.voice === true,
      questions: status.questions === true
    };
  } catch {
    return null;
  }
}
