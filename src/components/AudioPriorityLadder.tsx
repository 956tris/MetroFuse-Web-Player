import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, ListOrdered, RotateCcw } from 'lucide-react';
import { pluginRuntime, type AudioSourcePriorityItem } from '../lib/pluginRuntime';

interface AudioPriorityLadderProps {
  compact?: boolean;
}

export function AudioPriorityLadder({ compact = false }: AudioPriorityLadderProps) {
  const [items, setItems] = useState<AudioSourcePriorityItem[]>(() => pluginRuntime.getAudioSourceProviders());
  const [hasCustom, setHasCustom] = useState<boolean>(() => pluginRuntime.hasCustomAudioPriority());
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  useEffect(() => {
    const sync = () => {
      setItems(pluginRuntime.getAudioSourceProviders());
      setHasCustom(pluginRuntime.hasCustomAudioPriority());
    };
    sync();
    return pluginRuntime.subscribe(sync);
  }, []);

  if (items.length === 0) {
    return null;
  }

  const commitOrder = (next: AudioSourcePriorityItem[]) => {
    setItems(next);
    pluginRuntime.setAudioPriorityOrder(next.map((item) => item.pluginId));
  };

  const moveItem = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    const next = items.slice();
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    commitOrder(next);
  };

  return (
    <div className="surface-card" style={{ display: 'flex', flexDirection: 'column', gap: compact ? 10 : 12 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <ListOrdered size={18} style={{ color: 'var(--md-primary)', flexShrink: 0 }} />
          <div>
            <div style={{ fontWeight: 700, fontSize: compact ? '0.92rem' : '0.98rem' }}>
              Audio source priority
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--md-on-surface-variant)' }}>
              Active audio plugins are tried top-to-bottom and automatically fall back to the next source on no match.
            </div>
          </div>
        </div>
        {hasCustom && (
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => pluginRuntime.resetAudioPriorityOrder()}
            title="Reset to default (lossless first, then track source)"
          >
            <RotateCcw size={13} /> Reset
          </button>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {items.map((item, idx) => {
          const isDragging = dragIndex === idx;
          const isOver = dragOverIndex === idx && dragIndex !== null && dragIndex !== idx;
          return (
            <div
              key={item.pluginId}
              draggable={items.length > 1}
              onDragStart={(e) => {
                setDragIndex(idx);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', item.pluginId);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverIndex !== idx) setDragOverIndex(idx);
              }}
              onDragLeave={() => {
                if (dragOverIndex === idx) setDragOverIndex(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIndex !== null && dragIndex !== idx) {
                  moveItem(dragIndex, idx);
                }
                setDragIndex(null);
                setDragOverIndex(null);
              }}
              onDragEnd={() => {
                setDragIndex(null);
                setDragOverIndex(null);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: compact ? '8px 10px' : '10px 12px',
                borderRadius: 14,
                background: isOver
                  ? 'var(--md-primary-container)'
                  : 'var(--md-surface-container)',
                border: `1.5px solid ${
                  isOver ? 'var(--md-primary)' : 'var(--md-outline-variant)'
                }`,
                opacity: isDragging ? 0.5 : item.enabled ? 1 : 0.62,
                cursor: items.length > 1 ? 'grab' : 'default',
                transition: 'background 0.16s ease, border-color 0.16s ease, opacity 0.16s ease',
              }}
            >
              <GripVertical
                size={15}
                style={{ color: 'var(--md-on-surface-variant)', opacity: items.length > 1 ? 0.7 : 0.25, flexShrink: 0 }}
              />
              <span
                className="mono"
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 999,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  flexShrink: 0,
                  background: idx === 0 && item.running ? 'var(--md-primary)' : 'var(--md-surface-container-highest)',
                  color: idx === 0 && item.running ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                }}
              >
                {idx + 1}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700, fontSize: '0.88rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {item.pluginName}
                  </span>
                  {item.lossless && (
                    <span
                      className="mono"
                      style={{
                        fontSize: '0.66rem',
                        fontWeight: 700,
                        padding: '2px 6px',
                        borderRadius: 6,
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }}
                    >
                      LOSSLESS
                    </span>
                  )}
                  {typeof item.avgResolveMs === 'number' && item.avgResolveMs > 0 && (
                    <span
                      className="mono"
                      style={{
                        fontSize: '0.64rem',
                        padding: '2px 6px',
                        borderRadius: 6,
                        background: 'var(--md-surface-container-highest)',
                        color: 'var(--md-on-surface-variant)',
                      }}
                      title="Rolling average resolve time"
                    >
                      ~{item.avgResolveMs < 1000 ? `${item.avgResolveMs}ms` : `${(item.avgResolveMs / 1000).toFixed(1)}s`}
                    </span>
                  )}
                  {!item.enabled && (
                    <span
                      style={{
                        fontSize: '0.68rem',
                        padding: '2px 6px',
                        borderRadius: 6,
                        background: 'var(--md-surface-container-highest)',
                        color: 'var(--md-on-surface-variant)',
                      }}
                    >
                      Disabled
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '0.74rem', color: 'var(--md-on-surface-variant)' }}>
                  {item.codecs.length > 0 ? item.codecs.join(' · ') : `v${item.version}`}
                  {item.running ? ' · Active' : ''}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                <button
                  className="icon-btn"
                  aria-label={`Move ${item.pluginName} up`}
                  title="Move up"
                  disabled={idx === 0}
                  onClick={() => moveItem(idx, idx - 1)}
                  style={{ width: 30, height: 30 }}
                >
                  <ArrowUp size={14} />
                </button>
                <button
                  className="icon-btn"
                  aria-label={`Move ${item.pluginName} down`}
                  title="Move down"
                  disabled={idx === items.length - 1}
                  onClick={() => moveItem(idx, idx + 1)}
                  style={{ width: 30, height: 30 }}
                >
                  <ArrowDown size={14} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
