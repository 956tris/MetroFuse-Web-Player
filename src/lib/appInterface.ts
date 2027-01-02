export type AppInterface = 'default' | 'roselight' | 'metroflow';
export type InterfacePalette = 'reference' | 'custom';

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

export function loadInterfacePalette(): InterfacePalette {
  try {
    return localStorage.getItem('metrofuse.interfacePalette') === 'custom' ? 'custom' : 'reference';
  } catch {
    return 'reference';
  }
}

export function saveInterfacePalette(value: InterfacePalette) {
  try {
    localStorage.setItem('metrofuse.interfacePalette', value);
  } catch {
    // The current session still uses the selected palette.
  }
}
