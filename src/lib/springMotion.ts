import { useEffect, useRef, useState } from 'react';

/**
 * Real damped harmonic oscillator matching Jetpack Compose's
 * `spring(dampingRatio, stiffness)` animationSpec 1:1.
 * Default: dampingRatio = 0.6, stiffness = 500 (exact PlayerControls.kt values).
 */
export function useSpringValue(
  target: number,
  options?: { dampingRatio?: number; stiffness?: number; precision?: number },
): number {
  const dampingRatio = options?.dampingRatio ?? 0.6;
  const stiffness = options?.stiffness ?? 500;
  const precision = options?.precision ?? 0.002;

  const [value, setValue] = useState(target);
  const stateRef = useRef({ x: target, v: 0, target });
  stateRef.current.target = target;

  useEffect(() => {
    let raf = 0;
    let lastTime = performance.now();
    const damping = 2 * dampingRatio * Math.sqrt(stiffness);

    const step = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const s = stateRef.current;
      const displacement = s.x - s.target;
      const accel = -stiffness * displacement - damping * s.v;
      s.v += accel * dt;
      s.x += s.v * dt;

      if (Math.abs(s.x - s.target) < precision && Math.abs(s.v) < precision) {
        s.x = s.target;
        s.v = 0;
        setValue(s.target);
        return;
      }

      setValue(s.x);
      raf = requestAnimationFrame(step);
    };

    if (Math.abs(stateRef.current.x - target) >= precision || Math.abs(stateRef.current.v) >= precision) {
      raf = requestAnimationFrame(step);
    }

    return () => cancelAnimationFrame(raf);
  }, [target, dampingRatio, stiffness, precision]);

  return value;
}
