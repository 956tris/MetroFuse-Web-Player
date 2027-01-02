import type { AudioFormatInfo } from '../types/models';

interface AudioQualityBadgeProps {
  format?: AudioFormatInfo;
  fallbackLabel?: string;
}

type QualityTier = 'hires' | 'lossless' | 'hq' | 'standard';

function getQualityTier(format?: AudioFormatInfo): QualityTier {
  if (format?.hiRes) return 'hires';
  if (format?.lossless) return 'lossless';
  if ((format?.bitrateKbps ?? 0) >= 256) return 'hq';
  return 'standard';
}

function compactSourceLabel(sourceLabel: string | undefined, codec: string): string | null {
  if (!sourceLabel) return null;
  const cleaned = sourceLabel
    .replace(/^metrofuse\s+/i, '')
    .replace(/\s+extension$/i, '')
    .replace(/\s*\(javascript\)$/i, '')
    .replace(/\s+music$/i, '')
    .trim();
  if (!cleaned || cleaned.toLowerCase() === codec.toLowerCase()) return null;
  return cleaned;
}

/**
 * Custom MetroFuse tier-aware audio quality pill:
 * - Inner tinted codec capsule with custom wave/bars emblem
 * - Distinct subtle themes: Hi-Res (gold), Lossless (lavender), HQ (emerald), Standard (frosted glass)
 * - Tabular dot-separated specs (bit depth, kHz, kbps) + compact source name
 */
export function AudioQualityBadge({ format, fallbackLabel }: AudioQualityBadgeProps) {
  if (!format && !fallbackLabel) return null;

  const codec = format?.codec?.toUpperCase() || fallbackLabel || 'AUDIO';
  const tier = getQualityTier(format);
  const capsuleLabel = tier === 'hires' && codec === 'FLAC' ? 'HI-RES FLAC' : codec;

  const specs: string[] = [];
  if (format?.bitDepth) specs.push(`${format.bitDepth}-bit`);
  if (format?.sampleRateHz) {
    const khz = format.sampleRateHz / 1000;
    specs.push(`${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`);
  }
  if (format?.bitrateKbps) {
    specs.push(`${Math.round(format.bitrateKbps).toLocaleString()} kbps`);
  }

  const source = compactSourceLabel(format?.sourceLabel, codec);

  const tooltip = [
    tier === 'hires'
      ? 'Hi-Res Lossless'
      : tier === 'lossless'
        ? 'Lossless'
        : tier === 'hq'
          ? 'High Quality'
          : 'Source format',
    codec,
    format?.bitDepth ? `${format.bitDepth}-bit` : null,
    format?.sampleRateHz ? `Sample rate: ${format.sampleRateHz.toLocaleString()} Hz` : null,
    format?.bitrateKbps ? `Bitrate: ${Math.round(format.bitrateKbps)} kbps` : null,
    format?.sourceLabel ? `Source: ${format.sourceLabel}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const isLossless = tier === 'hires' || tier === 'lossless';

  return (
    <span className={`mf-quality-badge mf-tier-${tier}`} title={tooltip} aria-label={tooltip}>
      <span className="mf-quality-capsule">
        {isLossless ? (
          <svg
            width="12"
            height="12"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden="true"
            className="mf-quality-icon"
          >
            <path
              d="M1.5 7C2.6 3.5 4.2 3.5 5.2 7C6.2 10.5 7.8 10.5 8.8 7C9.8 3.5 11.4 3.5 12.5 7"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
            <circle cx="7" cy="7" r="1.15" fill="currentColor" />
          </svg>
        ) : (
          <svg
            width="11"
            height="11"
            viewBox="0 0 12 12"
            aria-hidden="true"
            className="mf-quality-icon"
          >
            <rect x="0.8" y="4.2" width="1.6" height="3.6" rx="0.8" fill="currentColor" />
            <rect x="3.7" y="1.4" width="1.6" height="9.2" rx="0.8" fill="currentColor" />
            <rect x="6.6" y="2.8" width="1.6" height="6.4" rx="0.8" fill="currentColor" />
            <rect x="9.5" y="4.8" width="1.6" height="2.4" rx="0.8" fill="currentColor" />
          </svg>
        )}
        <span className="mf-quality-codec">{capsuleLabel}</span>
      </span>

      {specs.length > 0 && (
        <span className="mf-quality-specs">{specs.join(' · ')}</span>
      )}

      {source && (
        <>
          <span className="mf-quality-dot" aria-hidden="true" />
          <span className="mf-quality-source">{source}</span>
        </>
      )}
    </span>
  );
}
