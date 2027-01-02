import type { AppInterface } from '../lib/appInterface';

export function ReferenceGlyph({ appInterface, name, size = 20 }: {
  appInterface: Exclude<AppInterface, 'default'>;
  name: string;
  size?: number;
}) {
  return (
    <svg width={size} height={size} aria-hidden="true" focusable="false">
      <use href={`/reference-icons/${appInterface}.svg#${name}`} width="100%" height="100%" />
    </svg>
  );
}
