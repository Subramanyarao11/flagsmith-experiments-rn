/**
 * Runtime configuration from EXPO_PUBLIC_* variables (see example/.env.example).
 * The client-side environment key is public by design: it ships in every app
 * build and can only read flags and send events.
 */
export interface AppConfig {
  environmentKey: string;
  /** Flagsmith API base, ending in /api/v1/ */
  apiUrl: string;
  /** Events base the SDK appends v1/events to, ending in /api/ */
  eventsApiUrl: string;
}

export const FLAG_NAME = 'event_delivery';
export const PURCHASE_EVENT = 'purchase';
export const GROUND_TRUTH_EVENT = 'purchase_confirmed';

const withTrailingSlash = (url: string) =>
  url.endsWith('/') ? url : `${url}/`;

export function readConfig(): AppConfig | { missing: string[] } {
  const environmentKey =
    process.env.EXPO_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY ?? '';
  const apiUrl = process.env.EXPO_PUBLIC_FLAGSMITH_API_URL ?? '';
  const missing = [
    !environmentKey && 'EXPO_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY',
    !apiUrl && 'EXPO_PUBLIC_FLAGSMITH_API_URL',
  ].filter((name): name is string => Boolean(name));
  if (missing.length > 0) {
    return { missing };
  }
  const api = withTrailingSlash(apiUrl);
  return {
    environmentKey,
    apiUrl: api,
    eventsApiUrl:
      process.env.EXPO_PUBLIC_FLAGSMITH_EVENTS_URL ?? api.replace(/v1\/$/, ''),
  };
}
