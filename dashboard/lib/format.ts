/** Display helpers. */
import type { Framework, Platform } from './types';

export const PLATFORM_LABEL: Record<Platform, string> = { android: 'Android', ios: 'iOS' };
export const FRAMEWORK_LABEL: Record<Framework, string> = {
  expo: 'Expo',
  'react-native': 'React Native',
};

export const count = (n: number) => n.toLocaleString('en-US');

/** "2 h ago", "Yesterday", or a date, for a past ISO time. */
export function timeAgo(iso: string, now: Date = new Date()): string {
  const s = Math.max(0, (now.getTime() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return 'Yesterday';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
