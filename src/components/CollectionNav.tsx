import { useEffect, useState } from 'react';
import type { CategoryInfo, CollectionInfo } from '../types/api';

const COLLAPSE_KEY = 'rockStudio.collections.collapsed';

type Props = {
  categories: CategoryInfo[];
  collections: CollectionInfo[];
  activeCategory: string | null;
  activeCollectionId: string | null;
  onSelectCategory: (id: string) => void;
  onSelectCollection: (c: CollectionInfo) => void;
  onNewCollection: () => void;
  disabled?: boolean;
};

export default function CollectionNav({
  categories,
  collections,
  activeCategory,
  activeCollectionId,
  onSelectCategory,
  onSelectCollection,
  onNewCollection,
  disabled,
}: Props) {
  const activeCat = categories.find((c) => c.id === activeCategory);
  const generative = activeCat?.generative ?? false;
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1');
  useEffect(() => {
    localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0');
  }, [collapsed]);

  return (
    <div className="collection-nav">
      <div className="collection-nav-cats">
        {categories.map((c, i) => (
          <button
            key={c.id}
            type="button"
            className={`cat-tab${activeCategory === c.id ? ' active' : ''}${
              !c.generative ? ' stub' : ''
            }`}
            disabled={disabled}
            onClick={() => onSelectCategory(c.id)}
            title={
              (c.generative
                ? c.name
                : `${c.name} — Coming later (folders ok, building disabled)`) + (i < 4 ? ` (Ctrl+${i + 1})` : '')
            }
            aria-keyshortcuts={i < 4 ? `Control+${i + 1}` : undefined}
          >
            {c.name}
            {!c.generative && <span className="stub-badge">soon</span>}
          </button>
        ))}
      </div>

      <div className="collection-nav-body">
        <div className="collection-nav-head">
          <button type="button" className="ghost collection-nav-toggle" aria-expanded={!collapsed} title={collapsed ? 'Show collections' : 'Collapse collections'} onClick={() => setCollapsed((v) => !v)} style={{ flex: 1, textAlign: 'left', padding: 0, background: 'none', border: 0, font: 'inherit', color: 'inherit', cursor: 'pointer' }}>
            <span aria-hidden>{collapsed ? '\u25B8' : '\u25BE'}</span> Collections{collapsed ? ` (${collections.length})` : ''}
          </button>
          <button
            type="button"
            disabled={disabled || !activeCategory}
            onClick={onNewCollection}
            title="New collection under this category"
          >
            New
          </button>
        </div>
        {!collapsed && !generative && activeCategory && (
          <p className="hint" style={{ margin: '0 0 8px' }}>
            {activeCategory} is not built in the app yet. You can still keep collections here.
          </p>
        )}
        {collapsed ? null : collections.length === 0 ? (
          <div className="empty-state" style={{ padding: '12px 4px' }}>
            No collections. Create one (for example, Main).
          </div>
        ) : (
          <ul className="collection-list" style={{ maxHeight: 'calc(8 * 2.1em)', overflowY: 'auto' }}>
            {collections.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className={`collection-item${
                    activeCollectionId === c.id ? ' active' : ''
                  }`}
                  disabled={disabled}
                  onClick={() => onSelectCollection(c)}
                >
                  <span className="collection-name">{c.name}</span>
                  <span className="collection-count">{c.assetCount} {c.assetCount === 1 ? 'asset' : 'assets'}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
