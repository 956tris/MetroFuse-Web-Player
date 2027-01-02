export type AppInterface = 'default' | 'roselight' | 'metroflow';

const storageKey = 'metrofuse.appInterface';

export function loadAppInterface(): AppInterface {
  try {
    const value = localStorage.getItem(storageKey);
    if (value === 'roselight' || value === 'metroflow') return value;
  } catch {
    return 'default';
  }
  return 'default';
}

export function saveAppInterface(value: AppInterface) {
  try {
    localStorage.setItem(storageKey, value);
  } catch {
    // The current session still uses the selected interface.
  }
}
