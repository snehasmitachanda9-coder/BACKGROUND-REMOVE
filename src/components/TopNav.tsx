import React from 'react';
import { Sparkles } from 'lucide-react';
import type { AppView, StudioTab } from '../types/studio';

interface TopNavProps {
  view: AppView;
  activeTab: StudioTab;
  onNavigateLanding: () => void;
  onSelectMode: (tab: StudioTab, sectionHint?: 'brush' | 'backdrops') => void;
  onPrimaryAction: () => void;
}

export const TopNav: React.FC<TopNavProps> = React.memo(({
  view,
  activeTab,
  onNavigateLanding,
  onSelectMode,
  onPrimaryAction,
}) => {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-4 py-3.5 sm:px-6 lg:px-8">
        {/* Zone 1: Single-line Brand Wordmark with Emerald-Blue AI Icon Badge */}
        <button
          type="button"
          onClick={onNavigateLanding}
          className="inline-flex items-center gap-2.5 font-display text-base sm:text-lg font-extrabold tracking-tight text-slate-900 whitespace-nowrap shrink-0 hover:text-emerald-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded-md"
        >
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-500 to-blue-600 text-white shadow-xs shrink-0">
            <Sparkles className="h-4 w-4" />
          </span>
          <span>JIT BACKGROUND REMOVE</span>
        </button>

        {/* Zone 2: Concise single-line navigation links */}
        <nav
          aria-label="Primary studio navigation"
          className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
        >
          <button
            type="button"
            onClick={() => onSelectMode('photo')}
            className={`whitespace-nowrap shrink-0 py-1 transition-colors hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded ${
              view === 'workspace' && activeTab === 'photo'
                ? 'text-emerald-700 underline underline-offset-8 decoration-2'
                : ''
            }`}
          >
            Photo B-Remove
          </button>
          <button
            type="button"
            onClick={() => onSelectMode('gif')}
            className={`whitespace-nowrap shrink-0 py-1 transition-colors hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded ${
              view === 'workspace' && activeTab === 'gif'
                ? 'text-emerald-700 underline underline-offset-8 decoration-2'
                : ''
            }`}
          >
            GIF B-Remove
          </button>
          <button
            type="button"
            onClick={() => onSelectMode(activeTab, 'brush')}
            className="whitespace-nowrap shrink-0 py-1 transition-colors hover:text-slate-900 hover:underline hover:underline-offset-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
          >
            Refine Brush
          </button>
          <button
            type="button"
            onClick={() => onSelectMode(activeTab, 'backdrops')}
            className="whitespace-nowrap shrink-0 py-1 transition-colors hover:text-slate-900 hover:underline hover:underline-offset-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded"
          >
            Backdrops
          </button>
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onPrimaryAction}
            className="px-4 py-2 text-sm font-semibold text-white bg-gradient-to-r from-emerald-600 to-blue-600 rounded-lg hover:from-emerald-700 hover:to-blue-700 active:scale-[0.99] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
          >
            {view === 'landing' ? 'Open Studio' : 'Process Another'}
          </button>
        </div>
      </div>
    </header>
  );
});
TopNav.displayName = 'TopNav';
