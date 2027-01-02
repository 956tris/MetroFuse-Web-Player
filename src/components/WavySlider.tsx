import { useEffect, useRef, useState } from 'react';
import { useSpringValue } from '../lib/springMotion';

interface WavySliderProps {
  value: number; // current position ms
  max: number; // duration ms
  isPlaying: boolean;
  onSeek: (nextValue: number) => void;
  height?: number;
  trackThickness?: number;
}

/**
 * 1:1 Web port of MetroFuse Desktop `WavyProgress.kt` + `PlaybackProgressSlider.kt`:
 * - Spring-animated wave amplitude (smoothly flattens to 0 when paused, springs to 1 when playing)
 * - Exact 40px wavelength, 4px rounded stroke, 1,000ms wave cycle
 * - 8px radius round thumb with Material 3 gap between active wave and inactive track
 * - Material 3 stop-indicator dot at the trailing end of the inactive track
 */
export function WavySlider({
  value,
  max,
  isPlaying,
  onSeek,
  height = 24,
  trackThickness = 4,
}: WavySliderProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dragFraction, setDragFraction] = useState<number | null>(null);
  const phaseRef = useRef(0);

  // Smooth spring amplitude matching Compose ProgressAnimationSpec
  const amplitude = useSpringValue(isPlaying ? 1 : 0, { dampingRatio: 0.78, stiffness: 220, precision: 0.004 });

  const liveFraction = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const fraction = dragging && dragFraction !== null ? dragFraction : liveFraction;

  const fractionRef = useRef(fraction);
  const amplitudeRef = useRef(amplitude);
  const playingRef = useRef(isPlaying);
  const draggingRef = useRef(dragging);
  fractionRef.current = fraction;
  amplitudeRef.current = amplitude;
  playingRef.current = isPlaying;
  draggingRef.current = dragging;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let last = performance.now();
    let disposed = false;

    const draw = (now: number) => {
      if (disposed || document.hidden) {
        raf = 0;
        return;
      }

      const dtMs = Math.min(64, now - last);
      last = now;

      // Exact cycleMillis = 1000L from WavyProgress.kt
      if (playingRef.current && !draggingRef.current && amplitudeRef.current > 0.01) {
        phaseRef.current = (phaseRef.current + dtMs / 1000) % 1;
      }

      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(10, rect.width);
      const h = Math.max(16, rect.height);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const primary = getComputedStyle(document.documentElement).getPropertyValue('--md-primary').trim() || '#d0bcff';
      const centerY = h / 2;
      const thumbRadius = draggingRef.current ? 8.5 : 7.5;
      const cap = trackThickness / 2;
      const played = fractionRef.current;
      const head = played * w;
      const headX = Math.max(thumbRadius, Math.min(w - thumbRadius, head));
      const wavelength = 40;
      const maxAmp = Math.min(3.6, (h - trackThickness) / 2 - 2);
      const amp = maxAmp * amplitudeRef.current;
      const gap = thumbRadius + 5;

      // 1. Inactive Track (alpha 77/255 ≈ 0.30 from PlaybackProgressSlider.kt)
      const trackStart = Math.max(cap, headX + gap);
      const trackEnd = w - cap;
      if (trackEnd > trackStart) {
        ctx.save();
        ctx.globalAlpha = 0.3;
        ctx.strokeStyle = primary;
        ctx.lineWidth = trackThickness;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(trackStart, centerY);
        ctx.lineTo(trackEnd, centerY);
        ctx.stroke();
        ctx.restore();
      }

      // 2. Trailing M3 Stop Indicator Dot (WavyProgress.kt line 198-205)
      const stopDotRadius = trackThickness / 2;
      const stopX = w - stopDotRadius;
      if (stopX > headX + thumbRadius + 4) {
        ctx.fillStyle = primary;
        ctx.beginPath();
        ctx.arc(stopX, centerY, stopDotRadius, 0, Math.PI * 2);
        ctx.fill();
      }

      // 3. Active Wavy Track (continuous sinusoidal wave up to headX - gap/2)
      const waveEnd = headX - thumbRadius - 2;
      if (waveEnd > cap) {
        ctx.strokeStyle = primary;
        ctx.lineWidth = trackThickness;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        const shiftPx = phaseRef.current * wavelength;
        const stepPx = 2;
        for (let x = cap; x <= waveEnd; x += stepPx) {
          const edgeFade = Math.min(1, Math.max(0, (waveEnd - x) / 10));
          const y = centerY + Math.sin(((x + shiftPx) / wavelength) * Math.PI * 2) * amp * edgeFade;
          if (x === cap) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.lineTo(waveEnd, centerY);
        ctx.stroke();
      }

      // 4. M3 8dp Round Thumb
      ctx.fillStyle = primary;
      ctx.beginPath();
      ctx.arc(headX, centerY, thumbRadius, 0, Math.PI * 2);
      ctx.fill();

      if (playingRef.current || Math.abs(amplitudeRef.current - (playingRef.current ? 1 : 0)) > 0.005 || draggingRef.current) {
        raf = requestAnimationFrame(draw);
      } else {
        raf = 0;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
      } else if (!disposed && !raf) {
        last = performance.now();
        raf = requestAnimationFrame(draw);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (!document.hidden) {
      raf = requestAnimationFrame(draw);
    }

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [fraction, amplitude, isPlaying, dragging, trackThickness]);

  const computeFraction = (clientX: number) => {
    const el = containerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  return (
    <div
      ref={containerRef}
      role="slider"
      tabIndex={0}
      aria-label="Playback position"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const f = computeFraction(e.clientX);
        setDragging(true);
        setDragFraction(f);
        if (max > 0) onSeek(Math.round(f * max));
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        const f = computeFraction(e.clientX);
        setDragFraction(f);
        if (max > 0) onSeek(Math.round(f * max));
      }}
      onPointerUp={(e) => {
        if (!dragging) return;
        const f = computeFraction(e.clientX);
        setDragging(false);
        setDragFraction(null);
        e.currentTarget.releasePointerCapture(e.pointerId);
        if (max > 0) onSeek(Math.round(f * max));
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') onSeek(Math.min(max, value + 5000));
        else if (e.key === 'ArrowLeft') onSeek(Math.max(0, value - 5000));
      }}
      style={{
        flex: 1,
        height,
        position: 'relative',
        cursor: 'pointer',
        touchAction: 'none',
        display: 'flex',
        alignItems: 'center',
      }}
    >
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
    </div>
  );
}
