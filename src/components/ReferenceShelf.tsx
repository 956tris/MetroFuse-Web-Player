import { Children, type ReactNode } from 'react';
import type { AppInterface } from '../lib/appInterface';
import '../styles/referenceShelves.css';

export function ReferenceShelf({ appInterface, children }: {
  appInterface: AppInterface;
  children: ReactNode;
}) {
  if (appInterface === 'roselight') {
    return (
      <div className="shelf-grid">
        <div className="shelf-grid__body">
          <ul className="shelf-grid__list svelte-wjbupy">
            {Children.map(children, (child) => <li className="shelf-grid__list-item">{child}</li>)}
          </ul>
        </div>
      </div>
    );
  }

  if (appInterface === 'metroflow') {
    return (
      <div className="W7ETd1fZHm0MV0Jqtjeu wlt29eHDgK8xhXU4uIYM VdoAFBSgMkSkMmW0NgAk" role="list">
        {Children.map(children, (child) => <div role="listitem" className="e-101111-card Card">{child}</div>)}
      </div>
    );
  }

  return <div className="card-grid">{children}</div>;
}
