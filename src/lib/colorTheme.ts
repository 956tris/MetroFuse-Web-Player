import type { ThemeMode } from '../types/models';

const DYNAMIC_VARS = [
  '--md-surface',
  '--md-surface-container-lowest',
  '--md-surface-container-low',
  '--md-surface-container',
  '--md-surface-container-high',
  '--md-surface-container-highest',
  '--md-primary',
  '--md-on-primary',
  '--md-primary-container',
  '--md-on-primary-container',
  '--md-secondary',
  '--md-secondary-container',
  '--md-on-secondary-container',
  '--md-tertiary',
  '--md-tertiary-container',
  '--md-player-grad-1',
  '--md-player-grad-2',
  '--md-player-grad-3',
  '--md-primary-glow',
] as const;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        break;
      case g:
        h = ((b - r) / d + 2) / 6;
        break;
      case b:
        h = ((r - g) / d + 4) / 6;
        break;
    }
  }
  return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
}

export function clearDynamicTheme() {
  const root = document.documentElement;
  for (const name of DYNAMIC_VARS) {
    root.style.removeProperty(name);
  }
}

export function applyDynamicHue(hue: number, sat = 65) {
  const root = document.documentElement;
  const h = ((hue % 360) + 360) % 360;
  const tertiaryHue = (h + 42) % 360;
  const s = Math.min(82, Math.max(38, sat));

  root.style.setProperty('--md-surface', `hsl(${h} 18% 7%)`);
  root.style.setProperty('--md-surface-container-lowest', `hsl(${h} 20% 5%)`);
  root.style.setProperty('--md-surface-container-low', `hsl(${h} 17% 10%)`);
  root.style.setProperty('--md-surface-container', `hsl(${h} 16% 13%)`);
  root.style.setProperty('--md-surface-container-high', `hsl(${h} 15% 17%)`);
  root.style.setProperty('--md-surface-container-highest', `hsl(${h} 14% 22%)`);

  root.style.setProperty('--md-primary', `hsl(${h} ${s}% 82%)`);
  root.style.setProperty('--md-on-primary', `hsl(${h} ${Math.min(70, s)}% 18%)`);
  root.style.setProperty('--md-primary-container', `hsl(${h} ${Math.min(58, s)}% 30%)`);
  root.style.setProperty('--md-on-primary-container', `hsl(${h} ${s}% 92%)`);

  root.style.setProperty('--md-secondary', `hsl(${h} 28% 80%)`);
  root.style.setProperty('--md-secondary-container', `hsl(${h} 22% 28%)`);
  root.style.setProperty('--md-on-secondary-container', `hsl(${h} 35% 92%)`);

  root.style.setProperty('--md-tertiary', `hsl(${tertiaryHue} 62% 80%)`);
  root.style.setProperty('--md-tertiary-container', `hsl(${tertiaryHue} 38% 30%)`);

  root.style.setProperty('--md-player-grad-1', `hsl(${h} ${Math.min(54, s)}% 28%)`);
  root.style.setProperty('--md-player-grad-2', `hsl(${h} ${Math.min(46, s)}% 14%)`);
  root.style.setProperty('--md-player-grad-3', `hsl(${tertiaryHue} ${Math.min(48, s)}% 22%)`);
  root.style.setProperty('--md-primary-glow', `hsla(${h} ${s}% 76% / 0.28)`);
}

export async function extractSeedHueFromImage(imageUrl: string): Promise<{ hue: number; sat: number } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, 32, 32);
        const { data } = ctx.getImageData(0, 0, 32, 32);
        let bestScore = -1;
        let bestHue = 265;
        let bestSat = 60;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 128) continue;
          const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
          if (l < 15 || l > 88) continue;
          const score = s * (1 - Math.abs(l - 50) / 60);
          if (score > bestScore) {
            bestScore = score;
            bestHue = h;
            bestSat = s;
          }
        }
        resolve({ hue: bestHue, sat: bestSat });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = imageUrl;
  });
}

export async function applyTheme(mode: ThemeMode, artworkUrl?: string) {
  const root = document.documentElement;
  if (mode !== 'dynamic') {
    clearDynamicTheme();
    root.dataset.theme = mode;
    return;
  }
  root.dataset.theme = 'lavender';
  if (!artworkUrl) {
    clearDynamicTheme();
    return;
  }
  const seed = await extractSeedHueFromImage(artworkUrl);
  if (seed) {
    applyDynamicHue(seed.hue, seed.sat);
  } else {
    clearDynamicTheme();
  }
}
