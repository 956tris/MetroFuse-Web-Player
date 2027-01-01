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
      // Some browsers advertise native HLS support but fail to decode Apple artwork playlists.
      if (Hls.isSupported()) {
        hls = new Hls({ capLevelToPlayerSize: true, maxBufferLength: 10 });
        hls.on(Hls.Events.ERROR, (_, data) => {
          if (data.fatal) {
            stop();
            setReady(false);
          }
        });
        hls.loadSource(url);
        hls.attachMedia(el);
      } else if (el.canPlayType('application/vnd.apple.mpegurl')) {
        el.src = url;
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
    if (!el) return;
    const sync = () => {
      if (playing && !document.hidden && (el.currentSrc || el.hasAttribute('src'))) {
        void el.play().catch(() => {});
      }
      else el.pause();
    };
    sync();
    el.addEventListener('canplay', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      el.removeEventListener('canplay', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [playing, url]);

  return <video ref={video} className="animated-album-cover" style={{ visibility: ready ? 'visible' : 'hidden' }}
    muted loop playsInline preload="auto" aria-hidden="true" onLoadedData={() => setReady(true)} onError={() => setReady(false)} />;
}
