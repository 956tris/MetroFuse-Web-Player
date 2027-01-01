import { useState } from 'react';
import { pluginRuntime } from '../lib/pluginRuntime';
import type { PluginUiContribution, PluginUiNode } from '../types/models';

function RenderNode({ pluginId, node }: { pluginId: string; node: PluginUiNode }) {
  const props = node.props ?? {};
  const [textVal, setTextVal] = useState(String(props.text ?? props.value ?? ''));
  const action = typeof props.action === 'string' ? props.action : undefined;
  const enabled = props.enabled !== false;

  const trigger = (val?: unknown) => {
    if (action && enabled) {
      void pluginRuntime.invokeAction(pluginId, action, val);
    }
  };

  switch (node.type) {
    case 'Column':
    case 'LazyColumn':
    case 'List':
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: Number(props.spacing ?? 10) }}>
          {(node.children ?? []).map((child) => (
            <RenderNode key={child.id} pluginId={pluginId} node={child} />
          ))}
        </div>
      );
    case 'Row':
    case 'LazyRow':
      return (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: Number(props.spacing ?? 10),
            justifyContent:
              props.horizontalArrangement === 'spaceBetween'
                ? 'space-between'
                : props.horizontalArrangement === 'center'
                  ? 'center'
                  : props.horizontalArrangement === 'end'
                    ? 'flex-end'
                    : 'flex-start',
          }}
        >
          {(node.children ?? []).map((child) => (
            <RenderNode key={child.id} pluginId={pluginId} node={child} />
          ))}
        </div>
      );
    case 'Box':
      return (
        <div
          onClick={() => action && trigger()}
          style={{
            padding: Number(props.padding ?? 8),
            borderRadius: Number(props.radius ?? 12),
            cursor: action ? 'pointer' : 'default',
          }}
        >
          {(node.children ?? []).map((child) => (
            <RenderNode key={child.id} pluginId={pluginId} node={child} />
          ))}
        </div>
      );
    case 'Text':
      return (
        <div
          onClick={() => action && trigger()}
          style={{
            fontSize: props.fontSize ? `${Math.min(48, Math.max(10, Number(props.fontSize)))}px` : '0.92rem',
            fontWeight: props.fontWeight ? Number(props.fontWeight) : 500,
            cursor: action ? 'pointer' : 'default',
          }}
        >
          {String(props.text ?? '')}
        </div>
      );
    case 'Button':
    case 'TextButton':
      return (
        <button className="btn btn-tonal btn-sm" disabled={!enabled} onClick={() => trigger()}>
          {String(props.text ?? props.label ?? 'Action')}
        </button>
      );
    case 'Switch': {
      const checked = Boolean(props.checked);
      return (
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={checked}
            disabled={!enabled}
            onChange={(e) => trigger(e.target.checked)}
          />
          <span>{String(props.label ?? props.text ?? '')}</span>
        </label>
      );
    }
    case 'TextField':
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            trigger(textVal);
          }}
          style={{ display: 'flex', gap: 8, width: '100%' }}
        >
          <input
            type="text"
            value={textVal}
            disabled={!enabled}
            placeholder={String(props.placeholder ?? '')}
            onChange={(e) => setTextVal(e.target.value)}
            style={{
              flex: 1,
              padding: '8px 12px',
              borderRadius: 12,
              border: '1px solid var(--md-outline-variant)',
              background: 'var(--md-surface-container-low)',
            }}
          />
          {action && (
            <button type="submit" className="btn btn-secondary btn-sm">
              Apply
            </button>
          )}
        </form>
      );
    case 'Progress': {
      const pct = Math.max(0, Math.min(1, Number(props.value ?? 0))) * 100;
      return (
        <div
          style={{
            width: '100%',
            height: 6,
            borderRadius: 999,
            background: 'var(--md-surface-container-highest)',
            overflow: 'hidden',
          }}
        >
          <div style={{ width: `${pct}%`, height: '100%', background: 'var(--md-primary)' }} />
        </div>
      );
    }
    case 'Artwork':
      return props.url ? (
        <img
          src={String(props.url)}
          alt={String(props.description ?? '')}
          onClick={() => action && trigger()}
          style={{ width: 64, height: 64, borderRadius: 12, objectFit: 'cover', cursor: action ? 'pointer' : 'default' }}
        />
      ) : null;
    case 'Spacer':
      return <div style={{ width: Number(props.width ?? 8), height: Number(props.height ?? 8) }} />;
    default:
      return null;
  }
}

export function PluginUiRenderer({ contributions }: { contributions: PluginUiContribution[] }) {
  if (contributions.length === 0) return null;
  return (
    <div className="surface-stack" style={{ marginTop: 12 }}>
      {contributions.map((c) => (
        <div key={`${c.pluginId}:${c.point}`} className="surface-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
            <span className="pill-badge primary mono">UI Slot: {c.point}</span>
            <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--md-outline)' }}>
              {c.pluginId}
            </span>
          </div>
          <RenderNode pluginId={c.pluginId} node={c.tree} />
        </div>
      ))}
    </div>
  );
}
