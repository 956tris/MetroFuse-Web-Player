import { useEffect, useState } from 'react';
import { Check, ChevronDown, HardDrive, Puzzle } from 'lucide-react';
import { usePlayer } from '../context/PlayerContext';

/**
 * 1:1 Port of MetroFuse Desktop `MusicFrontendSelector.kt`:
 * Placed inside CustomTitleBar on Home; displays "Home" + active source subtitle ("Offline" or plugin home title)
 * and opens an M3 DropdownMenu to swap between Offline and installed home-capable plugins (e.g. YouTube Music).
 */
export function MusicFrontendSelector() {
  const { homeFrontends, homeSelection, selectHomeFrontend, activeTab, setActiveTab } = usePlayer();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [open]);

  useEffect(() => {
    if (homeFrontends.length === 0) setOpen(false);
  }, [homeFrontends.length]);

  const activeFrontend = homeFrontends.find((f) => f.pluginId === homeSelection);
  const selectedTitle = activeFrontend?.title ?? 'Offline';
  const hasFrontends = homeFrontends.length > 0;
  const pageTitle = activeTab === 'library' ? 'Library' : activeTab === 'search' ? 'Search' : 'Home';

  return (
    <div className="frontend-selector-wrap" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="frontend-selector-btn"
        onClick={() => {
          if (hasFrontends) setOpen((o) => !o);
        }}
        title={hasFrontends ? 'Switch music frontend (updates Home, Library & Search)' : 'Offline music'}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', lineHeight: 1.12 }}>
          <span style={{ fontSize: '0.94rem', fontWeight: 700, color: 'var(--md-on-surface)' }}>{pageTitle}</span>
          <span
            style={{
              fontSize: '0.7rem',
              fontWeight: 600,
              color: activeFrontend ? 'var(--md-primary)' : 'var(--md-on-surface-variant)',
              maxWidth: 180,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {selectedTitle}
          </span>
        </div>
        {hasFrontends && (
          <ChevronDown
            size={16}
            style={{
              color: 'var(--md-on-surface-variant)',
              transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
              transition: 'transform 180ms cubic-bezier(0.2, 0, 0, 1)',
            }}
          />
        )}
      </button>

      {open && hasFrontends && (
        <div className="frontend-dropdown" role="menu">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={homeSelection === 'offline'}
            className="account-menu-row"
            onClick={() => {
              void selectHomeFrontend('offline');
              setOpen(false);
            }}
          >
            <HardDrive size={17} style={{ color: 'var(--md-on-surface-variant)' }} />
            <span style={{ flex: 1 }}>Offline</span>
            {homeSelection === 'offline' && <Check size={16} style={{ color: 'var(--md-primary)' }} />}
          </button>

          {homeFrontends.map((frontend) => {
            const isSelected = homeSelection === frontend.pluginId;
            return (
              <button
                key={frontend.pluginId}
                type="button"
                role="menuitemradio"
                aria-checked={isSelected}
                className="account-menu-row"
                onClick={() => {
                  void selectHomeFrontend(frontend.pluginId);
                  setOpen(false);
                }}
              >
                <Puzzle size={17} style={{ color: isSelected ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {frontend.title}
                  </div>
                  {frontend.loggedIn && frontend.accountName && (
                    <div style={{ fontSize: '0.7rem', color: 'var(--md-on-surface-variant)' }}>
                      {frontend.accountName}
                    </div>
                  )}
                </div>
                {isSelected && <Check size={16} style={{ color: 'var(--md-primary)' }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
