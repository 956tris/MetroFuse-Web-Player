import type { AudioFormatInfo } from '../types/models';

interface AudioQualityBadgeProps {
  format?: AudioFormatInfo;
  fallbackLabel?: string;
}

/**
 * Exact 1:1 port of MetroFuse Desktop `PlayerAudioQualityBadge` (AudioQualityBadge.kt):
 * - RoundedCornerShape(7.dp), contentColor 8% bg, 18% 1px border, horizontal 8px / vertical 4px padding
 * - Exact 4-bar rounded glyph at heights [0.45, 0.90, 0.65, 0.35] inside 12x12px
 * - Bold 11px codec + 1px x 11px 22% divider + 11px 75% detail segments (bit depth, kHz, kbps)
 */
export function AudioQualityBadge({ format, fallbackLabel }: AudioQualityBadgeProps) {
  if (!format && !fallbackLabel) return null;

  const codec = format?.codec?.toUpperCase() || fallbackLabel || 'AUDIO';
  const details: string[] = [];
  if (format?.bitDepth) details.push(`${format.bitDepth}-bit`);
  if (format?.sampleRateHz) {
    const khz = format.sampleRateHz / 1000;
    details.push(`${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`);
  }
  if (format?.bitrateKbps) {
    details.push(`${Math.round(format.bitrateKbps).toLocaleString()} kbps`);
  }

  const tooltip = [
    'Source format',
    codec,
    format?.bitDepth ? `${format.bitDepth}-bit` : null,
    format?.sampleRateHz ? `Sample rate: ${format.sampleRateHz.toLocaleString()} Hz` : null,
    format?.bitrateKbps ? `Bitrate: ${Math.round(format.bitrateKbps)} kbps` : null,
    format?.sourceLabel ? `Source: ${format.sourceLabel}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const rawCompactSource = format?.sourceLabel
    ? format.sourceLabel
        .replace(/^metrofuse\s+/i, '')
        .replace(/\s+extension$/i, '')
        .replace(/\s+music$/i, '')
        .trim()
    : null;
  const compactSource =
    rawCompactSource && rawCompactSource.toLowerCase() !== codec.toLowerCase() ? rawCompactSource : null;

  const bars = [0.45, 0.9, 0.65, 0.35];

  return (
    <span className="desktop-quality-badge" title={tooltip} aria-label={tooltip}>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style={{ flexShrink: 0 }}>
        {bars.map((h, i) => {
          const barH = 12 * h;
          const y = (12 - barH) / 2;
          return (
            <rect
              key={i}
              x={i * 3 + 0.5}
              y={y}
              width="1.6"
              height={barH}
              rx="0.8"
              fill="currentColor"
              fillOpacity="0.85"
            />
          );
        })}
      </svg>
      <span className="desktop-quality-codec">{codec}</span>
      {details.length > 0 && <span className="desktop-quality-divider" aria-hidden="true" />}
      {details.map((d) => (
        <span key={d} className="desktop-quality-detail">
          {d}
        </span>
      ))}
      {compactSource && (
        <>
          <span className="desktop-quality-divider" aria-hidden="true" />
          <span className="desktop-quality-detail" style={{ opacity: 0.9 }}>
            {compactSource}
          </span>
        </>
      )}
    </span>
  );
}
