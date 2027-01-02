import type { AudioQualityPreset } from '../types/models';

interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
  saveData?: boolean;
}

function getNetworkConnection(): NetworkInformationLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return (navigator as unknown as { connection?: NetworkInformationLike }).connection;
}

/**
 * Returns true when the browser reports Data Saver, a slow cellular connection
 * (`slow-2g`, `2g`, `3g`), or a measured downlink below 2.0 Mbps.
 */
export function isSlowOrConstrainedNetwork(): boolean {
  const conn = getNetworkConnection();
  if (!conn) return false;
  if (conn.saveData === true) return true;
  if (conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g' || conn.effectiveType === '3g') {
    return true;
  }
  if (typeof conn.downlink === 'number' && conn.downlink > 0 && conn.downlink < 2.0) {
    return true;
  }
  return false;
}

/**
 * Resolves the effective audio quality preset for stream requests.
 * When `pref` is `'AUTO'`, selects `'LOW'` on slow/constrained networks and `'HIGH'` otherwise.
 */
export function getEffectiveQuality(pref: AudioQualityPreset): AudioQualityPreset {
  if (pref !== 'AUTO') return pref;
  return isSlowOrConstrainedNetwork() ? 'LOW' : 'HIGH';
}
