import { useEffect, useRef } from 'react';
import type { PlayerBackgroundStyle } from '../context/PlayerContext';

interface PlayerBackgroundProps {
  styleMode: PlayerBackgroundStyle;
  artworkUrl?: string;
  isPlaying: boolean;
}

interface Star {
  x: number;
  y: number;
  r: number;
  baseAlpha: number;
  speed: number;
  phase: number;
}

interface ShootingStar {
  x: number;
  y: number;
  vx: number;
  vy: number;
  len: number;
  life: number;
  maxLife: number;
}

/**
 * 1:1 Animated Background for MetroFuse Desktop FullscreenPlayer:
 * - 'gradient': Continuously cycling vertical gradient (PlayerGradientBackground.kt) + ambient starfield & shooting stars (desktop-player.jpg)
 * - 'blurred': Full-bleed 64px blurred artwork with 1.25x saturation and 50% contrast scrim (desktop-ambient-lyrics.jpg)
 * - 'liquid': Slowly rotating dual-layer blurred album art (LiquidBackground.kt)
 * - 'solid': Flat surfaceContainer
 */
export function PlayerBackground({ styleMode, artworkUrl, isPlaying }: PlayerBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const playingRef = useRef(isPlaying);
  playingRef.current = isPlaying;

  useEffect(() => {
    if (styleMode !== 'gradient') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const stars: Star[] = Array.from({ length: 68 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.7 + Math.random() * 1.4,
      baseAlpha: 0.14 + Math.random() * 0.34,
      speed: 0.5 + Math.random() * 1.4,
      phase: Math.random() * Math.PI * 2,
    }));

    const meteors: ShootingStar[] = [];
    let nextMeteorAt = performance.now() + 900;
    let raf = 0;
    let last = performance.now();

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden) {
        last = now;
        return;
      }
      if (now - last < 33) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      // Soft ambient stars don't benefit from HiDPI backing stores (saves 4x-9x canvas RAM)
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      ctx.clearRect(0, 0, w, h);

      // Subtle twinkling stars
      for (const s of stars) {
        s.phase += dt * s.speed * (playingRef.current ? 1 : 0.3);
        const alpha = s.baseAlpha * (0.65 + 0.35 * Math.sin(s.phase));
        ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Periodic diagonal shooting stars matching desktop-player.jpg
      if (now >= nextMeteorAt && meteors.length < 2) {
        const startX = w * (0.35 + Math.random() * 0.5);
        const startY = h * (Math.random() * 0.2);
        const speed = 260 + Math.random() * 140;
        meteors.push({
          x: startX,
          y: startY,
          vx: -speed * 0.72,
          vy: speed * 0.68,
          len: 130 + Math.random() * 90,
          life: 0,
          maxLife: 1.5 + Math.random() * 0.8,
        });
        nextMeteorAt = now + 2600 + Math.random() * 4200;
      }

      for (let i = meteors.length - 1; i >= 0; i--) {
        const m = meteors[i];
        m.life += dt;
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        if (m.life >= m.maxLife) {
          meteors.splice(i, 1);
          continue;
        }
        const progress = m.life / m.maxLife;
        const opacity = Math.sin(progress * Math.PI) * 0.52;
        const norm = Math.hypot(m.vx, m.vy) || 1;
        const tailX = m.x - (m.vx / norm) * m.len;
        const tailY = m.y - (m.vy / norm) * m.len;

        const grad = ctx.createLinearGradient(m.x, m.y, tailX, tailY);
        grad.addColorStop(0, `rgba(234, 221, 255, ${opacity.toFixed(3)})`);
        grad.addColorStop(1, 'rgba(234, 221, 255, 0)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(m.x, m.y);
        ctx.lineTo(tailX, tailY);
        ctx.stroke();

        ctx.fillStyle = `rgba(255, 255, 255, ${(opacity * 1.4).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [styleMode]);

  if (styleMode === 'solid') {
    return <div className="fullscreen-bg-solid" />;
  }

  if (styleMode === 'blurred' && artworkUrl) {
    return (
      <>
        <div className="fullscreen-backdrop-blur" style={{ backgroundImage: `url(${artworkUrl})` }} />
        <div className="fullscreen-scrim" />
      </>
    );
  }

  if (styleMode === 'liquid' && artworkUrl) {
    return (
      <div className="fullscreen-liquid-wrap">
        <div
          className={`fullscreen-liquid-layer a ${isPlaying ? 'spin' : ''}`}
          style={{ backgroundImage: `url(${artworkUrl})` }}
        />
        <div
          className={`fullscreen-liquid-layer b ${isPlaying ? 'spin' : ''}`}
          style={{ backgroundImage: `url(${artworkUrl})` }}
        />
        <div className="fullscreen-scrim" />
      </div>
    );
  }

  return (
    <>
      <div className={`fullscreen-animated-gradient ${isPlaying ? 'running' : ''}`} />
      <canvas ref={canvasRef} className="fullscreen-star-canvas" />
    </>
  );
}
