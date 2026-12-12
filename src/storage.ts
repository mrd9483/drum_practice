import type { SessionConfig } from './engine';
import { parseStoredConfig, parseStoredPattern } from './config';
import { parseHistory, type HistoryEntry } from './history';
import type { NoteEntry } from './notation/pattern';

const CONFIG_KEY = 'metro-practice.config.v1';
const PATTERN_KEY = 'metro.pattern.v2';
const HISTORY_KEY = 'metro-practice.history.v1';

export function readKey(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeKey(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage unavailable (private mode / quota): persistence is best-effort.
  }
}

export const loadConfig = (): SessionConfig => parseStoredConfig(readKey(CONFIG_KEY));
export const saveConfig = (c: SessionConfig): void => writeKey(CONFIG_KEY, JSON.stringify(c));
export const loadPattern = (config: SessionConfig): NoteEntry[] =>
  parseStoredPattern(readKey(PATTERN_KEY), config);
export const savePattern = (entries: readonly NoteEntry[]): void =>
  writeKey(PATTERN_KEY, JSON.stringify(entries));
export const loadHistory = (): HistoryEntry[] => parseHistory(readKey(HISTORY_KEY));
export const saveHistory = (h: readonly HistoryEntry[]): void =>
  writeKey(HISTORY_KEY, JSON.stringify(h));
export const clearHistory = (): void => writeKey(HISTORY_KEY, null);
