import { useRef } from 'react';
import { ChevronUp, Heart, Music2, Radio, Share2, ThumbsDown, Tv } from 'lucide-react';
import { usePlayer, type DrawerTab } from '../context/PlayerContext';
import type { AppInterface } from '../lib/appInterface';
import { formatDuration } from '../lib/formatters';
import { AnimatedAlbumCover } from './AnimatedAlbumCover';
import { AudioQualityBadge } from './AudioQualityBadge';
import { PlayerConnectedControls } from './PlayerConnectedControls';
import { PlayerPrimaryControls } from './PlayerPrimaryControls';
import { WavySlider } from './WavySlider';

/**
 * 1:1 Port of MetroFuse Desktop `StandardBottomPlayer` (Player.kt):
 * - Top full-width M3E WavySlider with time labels
 * - Left: 48x48 cover (triggers DesktopPlayerMotion shared-element FLIP morph to FullscreenPlayer!)
 *         + Title + AudioQualityBadge + Artist + connected Share/Heart buttons
 * - Center: M3E spring-weight `PlayerPrimaryControls`
 * - Right: M3E `PlayerConnectedControls` with hover/scroll vertical Volume popup
 */
export function PlayerBar({ appInterface }: { appInterface: AppInterface }) {
  const {
    currentTrack,
    nowPlayingOpen,
    appleCovers,
    appleCoverUrl,
    engineState,
    shuffle,
    repeat,
    drawerTab,
    setDrawerTab,
    openNowPlayingFromRect,
    togglePlay,
    nextTrack,
    prevTrack,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleLike,
    toggleDislike,
    canVoteTrack,
    canStartRadio,
    startRadio,
    hasVideoService,
    videoMode,
    setVideoMode,
    showToast,
  } = usePlayer();

  const coverRef = useRef<HTMLButtonElement | null>(null);

  if (!currentTrack) {
    return appInterface === 'roselight' ? (
      <footer className="desktop-bottom-player interface-idle-player" aria-label="Playback">
        <Music2 size={18} aria-hidden="true" /> Nothing playing
      </footer>
    ) : null;
  }

  const toggleDrawer = (tab: Exclude<DrawerTab, null>) => {
    setDrawerTab(drawerTab === tab ? null : tab);
  };

  const expandPlayer = () => {
    const rect = coverRef.current?.getBoundingClientRect() ?? null;
    openNowPlayingFromRect(rect);
  };

  const duration = engineState.durationMs || currentTrack.durationMs || 0;

  return (
    <footer className="desktop-bottom-player" aria-label="Playback">
      <div className="bottom-progress-strip">
        <span className="progress-time-label">{formatDuration(engineState.currentTimeMs)}</span>
        {appInterface === 'default' ? (
          <WavySlider
            value={engineState.currentTimeMs}
            max={Math.max(1, duration)}
            isPlaying={engineState.isPlaying}
            onSeek={seek}
            height={22}
          />
        ) : (
          <input
            className="interface-seek"
            type="range"
            aria-label="Playback position"
            aria-valuetext={formatDuration(engineState.currentTimeMs)}
            min={0}
            max={Math.max(1, duration)}
            value={engineState.currentTimeMs}
            disabled={duration <= 0}
            onChange={(event) => seek(event.currentTarget.valueAsNumber)}
          />
        )}
        <span className="progress-time-label">{formatDuration(duration)}</span>
      </div>

      <div className="bottom-controls-row">
        <div className="bottom-track-left">
          <button
            ref={coverRef}
            className="bottom-cover-btn"
            onClick={expandPlayer}
            title="Expand player"
            aria-label="Expand player"
          >
            {currentTrack.artworkUrl ? (
              <img src={currentTrack.artworkUrl} alt={currentTrack.title} />
            ) : (
              <Music2 size={22} opacity={0.5} />
            )}
            {appleCovers && appleCoverUrl && !nowPlayingOpen && (
              <AnimatedAlbumCover key={appleCoverUrl} url={appleCoverUrl} playing={engineState.isPlaying} />
            )}
            <span className="bottom-cover-hover">
              <ChevronUp size={20} />
            </span>
          </button>

          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div className="track-title" style={{ cursor: 'pointer' }} onClick={expandPlayer}>
                {currentTrack.title}
              </div>
              <AudioQualityBadge format={currentTrack.format} />
            </div>
            <div className="track-artist">{currentTrack.artist}</div>
          </div>

          <div className="m3-btn-group compact" style={{ flexShrink: 0 }}>
            {hasVideoService && (
              <button
                type="button"
                className={`m3-seg-btn leading ${videoMode ? 'checked' : ''}`}
                title="Watch music video"
                onClick={() => {
                  setVideoMode(true);
                  expandPlayer();
                }}
              >
                <Tv size={15} />
              </button>
            )}
            {canStartRadio(currentTrack) && (
              <button
                type="button"
                className={`m3-seg-btn ${hasVideoService ? 'middle' : 'leading'}`}
                title="Start radio"
                onClick={() => void startRadio(currentTrack)}
              >
                <Radio size={15} />
              </button>
            )}
            <button
              type="button"
              className={`m3-seg-btn ${hasVideoService || canStartRadio(currentTrack) ? 'middle' : 'leading'}`}
              title="Share track"
              onClick={() => {
                void navigator.clipboard?.writeText(`${currentTrack.title} — ${currentTrack.artist}`);
                showToast('Copied track info');
              }}
            >
              <Share2 size={15} />
            </button>
            {canVoteTrack(currentTrack) && (
              <button
                type="button"
                className={`m3-seg-btn middle ${currentTrack.disliked ? 'checked' : ''}`}
                title={currentTrack.disliked ? 'Clear dislike' : 'Dislike'}
                onClick={() => void toggleDislike(currentTrack.id)}
              >
                <ThumbsDown size={15} fill={currentTrack.disliked ? 'currentColor' : 'none'} />
              </button>
            )}
            <button
              type="button"
              className={`m3-seg-btn trailing ${currentTrack.liked ? 'checked' : ''}`}
              title={currentTrack.liked ? 'Remove from Liked' : 'Like'}
              onClick={() => void toggleLike(currentTrack.id)}
            >
              <Heart size={15} fill={currentTrack.liked ? 'currentColor' : 'none'} />
            </button>
          </div>
        </div>

        <PlayerPrimaryControls
          isPlaying={engineState.isPlaying}
          onSkipPrevious={() => void prevTrack()}
          onTogglePlay={() => void togglePlay()}
          onSkipNext={() => void nextTrack()}
          size="compact"
        />

        <div className="bottom-right-controls">
          <PlayerConnectedControls
            compact
            isQueueActive={drawerTab === 'queue'}
            isLyricsActive={drawerTab === 'lyrics'}
            isEqActive={drawerTab === 'eq'}
            isInspectorActive={drawerTab === 'inspector'}
            isShuffled={shuffle}
            repeatMode={repeat}
            volume={engineState.volume}
            muted={engineState.muted}
            onQueueClick={() => toggleDrawer('queue')}
            onLyricsClick={() => toggleDrawer('lyrics')}
            onEqClick={() => toggleDrawer('eq')}
            onInspectorClick={() => toggleDrawer('inspector')}
            onShuffleClick={toggleShuffle}
            onRepeatClick={cycleRepeat}
            onVolumeChange={setVolume}
            onMuteToggle={toggleMute}
            onFullscreenClick={expandPlayer}
          />
        </div>
      </div>
    </footer>
  );
}
