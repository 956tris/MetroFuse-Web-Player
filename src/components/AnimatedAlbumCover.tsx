import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';

export function AnimatedAlbumCover({ url, playing }: { url: string; playing: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let hls: Hls | undefined;
    function stop() {
      hls?.destroy();
      hls = undefined;
      el?.removeAttribute('src');
      el?.load();
    }
    function setup() {
      stop();
      setReady(false);
      if (!el || reducedMotion.matches) return;
      if (el.canPlayType('application/vnd.apple.mpegurl')) el.src = url;
      else if (Hls.isSupported()) {
        hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 10 });
        hls.on(Hls.Events.ERROR, (_, data) => {
          if (data.fatal) {
            stop();
            setReady(false);
          }
        });
        hls.loadSource(url);
        hls.attachMedia(el);
      }
    }
    setup();
    reducedMotion.addEventListener('change', setup);
    return () => {
      reducedMotion.removeEventListener('change', setup);
      stop();
    };
  }, [url]);

  useEffect(() => {
    const el = video.current;
    if (!el || !ready) return;
    const sync = () => {
      if (playing && !document.hidden) void el.play().catch(() => setReady(false));
      else el.pause();
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [playing, ready]);

  return <video ref={video} className="fullscreen-animated-artwork" style={{ visibility: ready ? 'visible' : 'hidden' }}
    muted loop playsInline aria-hidden="true" onLoadedData={() => setReady(true)} onError={() => setReady(false)} />;
}
