import { useCallback, useState } from 'react';
import { LandingView } from './components/LandingView';
import { TopNav } from './components/TopNav';
import { WorkspaceView } from './components/WorkspaceView';
import type { AppView, StudioTab } from './types/studio';

export default function App() {
  const [view, setView] = useState<AppView>('landing');
  const [activeTab, setActiveTab] = useState<StudioTab>('photo');
  const [focusSection, setFocusSection] = useState<'brush' | 'backdrops' | null>(null);
  const [pendingSamplePhoto, setPendingSamplePhoto] = useState<{
    url: string;
    name: string;
  } | null>(null);
  const [pendingSampleGif, setPendingSampleGif] = useState<'mascot' | 'rocket' | null>(null);

  const handleOpenMode = useCallback((tab: StudioTab, sectionHint?: 'brush' | 'backdrops') => {
    setActiveTab(tab);
    setView('workspace');
    if (sectionHint) {
      setFocusSection(sectionHint);
    }
  }, []);

  const handleQuickSamplePhoto = useCallback((url: string, name: string) => {
    setActiveTab('photo');
    setPendingSamplePhoto({ url, name });
    setView('workspace');
  }, []);

  const handleQuickSampleGif = useCallback((variant: 'mascot' | 'rocket') => {
    setActiveTab('gif');
    setPendingSampleGif(variant);
    setView('workspace');
  }, []);

  const handlePrimaryTopAction = useCallback(() => {
    setView((prev) => {
      if (prev === 'landing') {
        setActiveTab('photo');
        return 'workspace';
      }
      return 'landing';
    });
  }, []);

  const handleNavigateLanding = useCallback(() => setView('landing'), []);
  const handleClearFocusSection = useCallback(() => setFocusSection(null), []);
  const handleConsumePendingPhoto = useCallback(() => setPendingSamplePhoto(null), []);
  const handleConsumePendingGif = useCallback(() => setPendingSampleGif(null), []);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopNav
        view={view}
        activeTab={activeTab}
        onNavigateLanding={handleNavigateLanding}
        onSelectMode={handleOpenMode}
        onPrimaryAction={handlePrimaryTopAction}
      />

      <div className="flex-1">
        {view === 'landing' ? (
          <LandingView
            onOpenMode={handleOpenMode}
            onQuickSamplePhoto={handleQuickSamplePhoto}
            onQuickSampleGif={handleQuickSampleGif}
          />
        ) : (
          <WorkspaceView
            activeTab={activeTab}
            onTabChange={setActiveTab}
            focusSection={focusSection}
            onClearFocusSection={handleClearFocusSection}
            pendingSamplePhoto={pendingSamplePhoto}
            onConsumePendingPhoto={handleConsumePendingPhoto}
            pendingSampleGif={pendingSampleGif}
            onConsumePendingGif={handleConsumePendingGif}
          />
        )}
      </div>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-col items-center justify-between gap-2 px-4 py-4 text-xs text-slate-500 sm:flex-row sm:px-6 lg:px-8">
          <span>JIT BACKGROUND REMOVE — 100% Client-Side Neural AI Photo & Animated GIF Remover</span>
          <span>Powered by dedicated Web Worker ONNX segmentation</span>
        </div>
      </footer>
    </div>
  );
}
