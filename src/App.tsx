import { useEffect, useState } from 'react';
import { LandingView } from './components/LandingView';
import { TopNav } from './components/TopNav';
import { WorkspaceView } from './components/WorkspaceView';
import type { AppView, StudioTab } from './types/studio';
import { warmupNeuralModel } from './utils/segmentation';

export default function App() {
  const [view, setView] = useState<AppView>('landing');
  const [activeTab, setActiveTab] = useState<StudioTab>('photo');
  const [focusSection, setFocusSection] = useState<'brush' | 'backdrops' | null>(null);
  const [pendingSamplePhoto, setPendingSamplePhoto] = useState<{
    url: string;
    name: string;
  } | null>(null);
  const [pendingSampleGif, setPendingSampleGif] = useState<'mascot' | 'rocket' | null>(null);

  // Preload high-accuracy neural ISNet model in background for fast workspace execution
  useEffect(() => {
    warmupNeuralModel('isnet_fp16');
  }, []);

  const handleOpenMode = (tab: StudioTab, sectionHint?: 'brush' | 'backdrops') => {
    setActiveTab(tab);
    setView('workspace');
    if (sectionHint) {
      setFocusSection(sectionHint);
    }
  };

  const handleQuickSamplePhoto = (url: string, name: string) => {
    setActiveTab('photo');
    setPendingSamplePhoto({ url, name });
    setView('workspace');
  };

  const handleQuickSampleGif = (variant: 'mascot' | 'rocket') => {
    setActiveTab('gif');
    setPendingSampleGif(variant);
    setView('workspace');
  };

  const handlePrimaryTopAction = () => {
    if (view === 'landing') {
      setActiveTab('photo');
      setView('workspace');
    } else {
      setView('landing');
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopNav
        view={view}
        activeTab={activeTab}
        onNavigateLanding={() => setView('landing')}
        onSelectMode={handleOpenMode}
        onPrimaryAction={handlePrimaryTopAction}
      />

      <div className="flex-1">
        {view === 'landing' ? (
          <LandingView
            onOpenMode={(tab) => handleOpenMode(tab)}
            onQuickSamplePhoto={handleQuickSamplePhoto}
            onQuickSampleGif={handleQuickSampleGif}
          />
        ) : (
          <WorkspaceView
            activeTab={activeTab}
            onTabChange={setActiveTab}
            focusSection={focusSection}
            onClearFocusSection={() => setFocusSection(null)}
            pendingSamplePhoto={pendingSamplePhoto}
            onConsumePendingPhoto={() => setPendingSamplePhoto(null)}
            pendingSampleGif={pendingSampleGif}
            onConsumePendingGif={() => setPendingSampleGif(null)}
          />
        )}
      </div>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-col items-center justify-between gap-2 px-4 py-4 text-xs text-slate-500 sm:flex-row sm:px-6 lg:px-8">
          <span>JIT BACKGROUND REMOVE — 100% Client-Side Neural AI Photo & Animated GIF Remover</span>
          <span>Powered by browser-local ONNX WebAssembly segmentation</span>
        </div>
      </footer>
    </div>
  );
}
