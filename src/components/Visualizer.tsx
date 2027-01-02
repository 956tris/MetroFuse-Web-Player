import { useEffect, useRef } from 'react';
import { audioEngine } from '../lib/audioEngine';

interface VisualizerProps {
  isPlaying: boolean;
  height?: number;
  barCount?: number;
}

export function Visualizer({ isPlaying, height = 64, barCount = 36 }: VisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let phase = 0;
    let disposed = false;

    const render = () => {
      if (disposed || document.hidden) {
        rafId = 0;
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(100, Math.floor(rect.width));
      const h = Math.max(24, Math.floor(rect.height));

      if (canvas.width !== width * dpr || canvas.height !== h * dpr) {
        canvas.width = width * dpr;
        canvas.height = h * dpr;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, h);

      const style = getComputedStyle(document.documentElement);
      const primary = style.getPropertyValue('--md-primary').trim() || '#d0bcff';
      const tertiary = style.getPropertyValue('--md-tertiary').trim() || '#efb8c8';

      const analyser = audioEngine.getAnalyser();
      let bins: Uint8Array<ArrayBuffer> | null = null;
      if (analyser && isPlaying) {
        bins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
        analyser.getByteFrequencyData(bins);
      }

      const gap = 3;
      const barWidth = Math.max(3, (width - gap * (barCount - 1)) / barCount);
      const grad = ctx.createLinearGradient(0, h, 0, 0);
      grad.addColorStop(0, primary);
      grad.addColorStop(1, tertiary);
      ctx.fillStyle = grad;

      phase += isPlaying ? 0.06 : 0.015;

      for (let i = 0; i < barCount; i++) {
        let energy = 0.08 + 0.06 * Math.sin(phase + i * 0.45);
        if (bins && bins.length > 0) {
          const binIdx = Math.min(bins.length - 1, Math.floor((i / barCount) * (bins.length * 0.72)));
          const val = bins[binIdx] / 255;
          energy = Math.max(0.08, val);
        }
        const barHeight = Math.max(4, energy * (h - 4));
        const x = i * (barWidth + gap);
        const y = h - barHeight;
        const radius = Math.min(barWidth / 2, 4);

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, [radius, radius, 2, 2]);
        ctx.fill();
      }

      rafId = requestAnimationFrame(render);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else if (!disposed && !rafId) {
        rafId = requestAnimationFrame(render);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (!document.hidden) {
      rafId = requestAnimationFrame(render);
    }

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [isPlaying, barCount]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        width: '100%',
        height: `${height}px`,
        display: 'block',
        borderRadius: '12px',
      }}
      aria-label="Live audio frequency spectrum visualizer"
    />
  );
}
