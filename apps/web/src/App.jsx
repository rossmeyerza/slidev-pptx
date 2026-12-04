// @ts-check
import { Icon } from './components/Icon.jsx';
import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { addAdminDependency, bootstrapAdmin, acquireDeckLock, cancelAgentRun, createAdminComponent, createAdminLayout, createDeck, createShare, deleteDeck, duplicateDeck, exportDeck, getDeck, getDeckAgentSettings, getExport, getSession, inviteUser, listCollaborators, listDecks, listScaffolds, logout, publishDeck, queryKeys, requestLogin, revertDeck, restartDeckPreview, releaseDeckLock, removeCollaborator, revokeShare, saveCollaborator, saveDeckAsTemplate, sendInstructionStream, updateDeckAgentSettings, updateDeck, uploadDeckFile } from "./api.js";

import { ToastHost } from './components/Feedback.jsx';
import { Sidebar } from './components/Sidebar.jsx';
import { AuthScreen } from './features/auth/AuthScreen.jsx';
import { ShareClient } from './features/sharing/ShareClient.jsx';
import { DeckDashboard } from './features/decks/DeckDashboard.jsx';
import { DeckDetail } from './features/decks/DeckDetail.jsx';
import { HistoryDrawer } from './features/decks/HistoryDrawer.jsx';
import { Workbench } from './features/workbench/Workbench.jsx';
import { AdminView, TemplatesView } from './features/admin/AdminView.jsx';
import { AgentGuide } from './features/docs/AgentGuide.jsx';

export function App() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const { view, selectedDeckId } = useMemo(() => appRouteFromPath(location.pathname), [location.pathname]);
  const clientShareToken = clientShareTokenFromPath(location.pathname);
  const [toast, setToast] = useState(null);
  const [historyDeck, setHistoryDeck] = useState(null);
  const [authNotice, setAuthNotice] = useState('');
  const [exportJobs, setExportJobs] = useState({});
  const completedExportJobsRef = useRef(new Set());
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('deckhand-theme') ?? 'light'; } catch { return 'light'; }
  });

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-bs-theme', next);
    setTheme(next);
    try { localStorage.setItem('deckhand-theme', next); } catch {}
  };

  const session = useQuery({
    queryKey: queryKeys.session,
    queryFn: getSession,
    enabled: !clientShareToken,
  });
  const user = session.data?.user ?? null;
  const hasUsers = session.data?.hasUsers ?? true;

  const decksQuery = useQuery({
    queryKey: queryKeys.decks,
    queryFn: listDecks,
    enabled: Boolean(user),
  });

  const scaffoldsQuery = useQuery({
    queryKey: queryKeys.scaffolds,
    queryFn: listScaffolds,
    enabled: Boolean(user),
  });

  const selectedDeckQuery = useQuery({
    queryKey: queryKeys.deck(selectedDeckId),
    queryFn: () => getDeck(selectedDeckId),
    enabled: Boolean(user && selectedDeckId),
  });

  const collaboratorsQuery = useQuery({
    queryKey: queryKeys.collaborators(selectedDeckId),
    queryFn: () => listCollaborators(selectedDeckId),
    enabled: Boolean(user && selectedDeckId && view === 'detail'),
    retry: false,
  });

  const decks = decksQuery.data ?? [];
  const selectedDeck = selectedDeckQuery.data ?? decks.find((deck) => deck.id === selectedDeckId) ?? null;

  const showDevLink = (result, label) => {
    const url = result.loginUrl ?? result.inviteUrl;
    if (!url && !result.sent) return;
    const fallbackReason = result.deliveryError
      ? `Email delivery failed (${result.deliveryError}); use this dev link:`
      : 'SMTP is not configured; use this dev link:';
    const text = url
      ? `${label}: ${result.sent ? 'Email sent.' : fallbackReason} ${url}`
      : `${label}: Email sent.`;
    user ? showToast(text, result.sent ? 'success' : 'warning', label) : setAuthNotice(text);
  };

  const showToast = (message, tone = 'info', title = 'Deckhand') => {
    setToast({ id: Date.now(), message, tone, title });
  };

  const refreshDeck = (deck) => {
    queryClient.setQueryData(queryKeys.deck(deck.id), deck);
    queryClient.invalidateQueries({ queryKey: queryKeys.decks });
  };

  const navigateToView = (nextView, deckId = selectedDeckId) => {
    const paths = {
      dashboard: '/',
      docs: '/docs',
      templates: '/templates',
      admin: '/admin',
      detail: deckId ? `/decks/${encodeURIComponent(deckId)}` : '/',
      workbench: deckId ? `/decks/${encodeURIComponent(deckId)}/workbench` : '/',
    };
    navigate(paths[nextView] ?? '/');
  };

  if (clientShareToken) {
    return <ShareClient token={clientShareToken} />;
  }

  if (session.isLoading) {
    return <AuthScreen loading />;
  }

  if (!user) {
    return (
      <AuthScreen
        hasUsers={hasUsers}
        notice={authNotice}
        onLogin={async (email) => {
          const result = await requestLogin(email);
          showDevLink(result, 'Sign-in');
        }}
        onBootstrap={async (input) => {
          const result = await bootstrapAdmin(input);
          showDevLink(result, 'Bootstrap admin');
          await queryClient.invalidateQueries({ queryKey: queryKeys.session });
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      <Sidebar
        user={user}
        decks={decks}
        selectedDeckId={selectedDeckId}
        activeView={view}
        onSelectDeck={(deckId) => navigateToView('detail', deckId)}
        onView={navigateToView}
        onNewDeck={() => navigate('/', { state: { createDeck: Date.now() } })}
        onLogout={async () => {
          await logout().catch(() => null);
          navigateToView('dashboard');
          queryClient.clear();
          await queryClient.invalidateQueries({ queryKey: queryKeys.session });
        }}
      />

      <header className="app-topbar">
        <button type="button" data-bs-toggle="offcanvas" data-bs-target="#workspace-sidebar" className="btn btn-sm btn-ghost-inverse d-inline-flex align-items-center" aria-label="Open sidebar">
          <Icon name="menu" size={20} />
        </button>
        <a className="app-brand" href="/" onClick={(event) => { event.preventDefault(); navigateToView('dashboard'); }}>
          <span className="brand-mark" aria-hidden="true">D</span>
          Deckhand
        </a>
        <span className="topbar-context">{topbarContext(view, selectedDeck)}</span>
        <div className="ms-auto d-flex align-items-center gap-1">
          <a className={`btn btn-sm btn-ghost-inverse d-inline-flex align-items-center gap-2${view === 'docs' ? ' active' : ''}`} href="/docs" onClick={(event) => { event.preventDefault(); navigateToView('docs'); }} aria-label="Agent guide" data-tour="agent-guide" aria-current={view === 'docs' ? 'page' : undefined}>
            <Icon name="docs" size={19} />
            <span className="d-none d-sm-inline">Agent guide</span>
          </a>
          <button type="button" className="btn btn-sm btn-ghost-inverse d-inline-flex align-items-center" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
            {theme === 'dark' ? (
              <Icon name="sun" size={20} />
            ) : (
              <Icon name="moon" size={20} />
            )}
          </button>
        </div>
      </header>

      <main className={`app-main${view === 'workbench' ? ' mw-100 p-3' : ''}`}>
        <ToastHost toast={toast} onClose={() => setToast(null)} />
        <HistoryDrawer deck={historyDeck} onClose={() => setHistoryDeck(null)} onRestored={(deck) => { refreshDeck(deck); queryClient.invalidateQueries({ queryKey: queryKeys.deck(deck.id) }); showToast('Version restored. Later history is preserved.', 'success', 'Version history'); }} onCopied={(deck) => { refreshDeck(deck); navigateToView('detail', deck.id); showToast('Created a private copy from this version.', 'success', 'Version history'); }} />

        {view === 'dashboard' ? (
          <DeckDashboard
            createRequest={location.state?.createDeck}
            user={user}
            decks={decks}
            scaffolds={scaffoldsQuery.data ?? []}
            loading={decksQuery.isLoading}
            onSelectDeck={(deckId) => navigateToView('detail', deckId)}
            onCreate={async (input) => {
              const deck = await createDeck({ ...input, source: 'react-web-v1' });
              refreshDeck(deck);
              navigateToView('detail', deck.id);
            }}
          />
        ) : null}

        {view === 'detail' ? (
          <DeckDetail
            onHistory={() => { setToast(null); setHistoryDeck(selectedDeck); }}
            deck={selectedDeck}
            currentUser={user}
            loading={selectedDeckQuery.isLoading}
            exportJob={selectedDeck ? exportJobs[selectedDeck.id] : null}
            onWork={async () => {
              if (!selectedDeck) return;
              try {
                refreshDeck(await acquireDeckLock(selectedDeck.id));
                navigateToView('workbench', selectedDeck.id);
              } catch (error) {
                showToast(error instanceof Error ? error.message : 'Deck is locked by another editor.', 'warning', 'Deck lock');
              }
            }}
            onRename={async (title) => {
              if (!selectedDeck) return;
              refreshDeck(await updateDeck(selectedDeck.id, { title }));
              await queryClient.invalidateQueries({ queryKey: queryKeys.deck(selectedDeck.id) });
              await queryClient.invalidateQueries({ queryKey: queryKeys.decks });
            }}
            onDuplicate={async () => {
              if (!selectedDeck) return;
              const copy = await duplicateDeck(selectedDeck.id);
              refreshDeck(copy);
              navigateToView('detail', copy.id);
            }}
            onDelete={async () => {
              if (!selectedDeck) return;
              await deleteDeck(selectedDeck.id);
              navigateToView('dashboard');
              queryClient.removeQueries({ queryKey: queryKeys.deck(selectedDeck.id) });
              await queryClient.invalidateQueries({ queryKey: queryKeys.decks });
            }}
            onPublish={async () => selectedDeck && refreshDeck(await publishDeck(selectedDeck.id))}
            onExport={async (format = 'pptx') => {
              if (!selectedDeck) return;
              const result = await exportDeck(selectedDeck.id, format);
              const jobId = result.export?.id ?? result.id;
              const job = result.export ?? result;
              if (jobId) {
                setExportJobs((current) => ({ ...current, [selectedDeck.id]: job }));
                void pollExport(queryClient, selectedDeck.id, jobId, setExportJobs, (completedJob) => {
                  if (completedExportJobsRef.current.has(jobId)) return;
                  completedExportJobsRef.current.add(jobId);
                  if (String(completedJob.status).toLowerCase() === 'succeeded') {
                    showToast('Export ready to download', 'success', 'Export finished');
                  } else {
                    showToast(completedJob.error || 'Export failed', 'danger', 'Export failed');
                  }
                });
              }
              await queryClient.invalidateQueries({ queryKey: queryKeys.deck(selectedDeck.id) });
            }}
            onShare={async (input) => {
              if (!selectedDeck) return;
              await createShare(selectedDeck.id, input);
              await queryClient.invalidateQueries({ queryKey: queryKeys.deck(selectedDeck.id) });
            }}
            onRevokeShare={async (shareId) => {
              if (!selectedDeck) return;
              await revokeShare(selectedDeck.id, shareId);
              await queryClient.invalidateQueries({ queryKey: queryKeys.deck(selectedDeck.id) });
            }}
            collaborators={collaboratorsQuery.data ?? []}
            collaboratorsLoading={collaboratorsQuery.isLoading}
            onSaveCollaborator={async (input) => {
              if (!selectedDeck) return;
              await saveCollaborator(selectedDeck.id, input);
              await queryClient.invalidateQueries({ queryKey: queryKeys.collaborators(selectedDeck.id) });
            }}
            onRemoveCollaborator={async (userId) => {
              if (!selectedDeck) return;
              await removeCollaborator(selectedDeck.id, userId);
              await queryClient.invalidateQueries({ queryKey: queryKeys.collaborators(selectedDeck.id) });
              await queryClient.invalidateQueries({ queryKey: queryKeys.decks });
            }}
            onAdminTool={async (action, input) => {
              if (!selectedDeck) return null;
              const actions = {
                component: () => createAdminComponent(selectedDeck.id, input),
                layout: () => createAdminLayout(selectedDeck.id, input),
                dependency: () => addAdminDependency(selectedDeck.id, input),
                restartPreview: () => restartDeckPreview(selectedDeck.id),
                template: () => saveDeckAsTemplate(selectedDeck.id, input),
              };
              const result = await actions[action]?.();
              await queryClient.invalidateQueries({ queryKey: queryKeys.livePreview(selectedDeck.id) });
              await queryClient.invalidateQueries({ queryKey: queryKeys.deck(selectedDeck.id) });
              await queryClient.invalidateQueries({ queryKey: queryKeys.scaffolds });
              return result;
            }}
            onLoadDeckAgentSettings={() => selectedDeck ? getDeckAgentSettings(selectedDeck.id) : null}
            onSaveDeckAgentSettings={async (agent) => {
              if (!selectedDeck) return null;
              const result = await updateDeckAgentSettings(selectedDeck.id, agent);
              await queryClient.invalidateQueries({ queryKey: queryKeys.deck(selectedDeck.id) });
              return result;
            }}
          />
        ) : null}

        {view === 'workbench' ? (
          <Workbench
            onHistory={() => { setToast(null); setHistoryDeck(selectedDeck); }}
            deck={selectedDeck}
            currentUser={user}
            scaffolds={scaffoldsQuery.data ?? []}
            scaffoldsLoading={scaffoldsQuery.isLoading}
            onBack={async () => {
              if (selectedDeck) {
                await releaseDeckLock(selectedDeck.id).then(refreshDeck).catch(() => null);
              }
              navigateToView('detail', selectedDeck?.id);
            }}
            onSend={async (instruction, onEvent, targetSlide, thinkingLevel, annotations) => {
              if (!selectedDeck) return;
              try {
                refreshDeck(await sendInstructionStream(selectedDeck.id, instruction, onEvent, targetSlide, thinkingLevel, annotations));
              } finally {
                await queryClient.invalidateQueries({ queryKey: queryKeys.deck(selectedDeck.id) });
              }
            }}
            onRevert={async () => {
              if (!selectedDeck) return;
              refreshDeck(await revertDeck(selectedDeck.id));
              await queryClient.invalidateQueries({ queryKey: queryKeys.deck(selectedDeck.id) });
              await queryClient.invalidateQueries({ queryKey: queryKeys.livePreview(selectedDeck.id) });
            }}
            onUpload={async (file) => {
              if (!selectedDeck) return null;
              return uploadDeckFile(selectedDeck.id, file);
            }}
            onCancel={async (runId) => {
              if (!selectedDeck) return;
              await cancelAgentRun(selectedDeck.id, runId);
            }}
          />
        ) : null}

        {view === 'templates' ? <TemplatesView scaffolds={scaffoldsQuery.data ?? []} loading={scaffoldsQuery.isLoading} /> : null}

        {view === 'docs' ? <AgentGuide /> : null}

        {view === 'admin' && user.role === 'admin' ? (
          <AdminView
            scaffolds={scaffoldsQuery.data ?? []}
            onInvite={async (input) => {
              const result = await inviteUser(input);
              showDevLink(result, 'Invite');
            }}
            onSettingsSaved={() => {
              showToast('Settings saved.', 'success', 'Admin');
              queryClient.invalidateQueries({ queryKey: queryKeys.scaffolds });
            }}
          />
        ) : null}
      </main>
    </div>
  );
}

export async function pollExport(queryClient, deckId, jobId, setExportJobs, onTerminal) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const job = await getExport(jobId).catch(() => null);
    if (!job) return;
    setExportJobs?.((current) => ({ ...current, [deckId]: job }));
    await queryClient.invalidateQueries({ queryKey: queryKeys.deck(deckId) });
    if (['succeeded', 'failed'].includes(String(job.status).toLowerCase())) {
      onTerminal?.(job);
      return;
    }
  }
}

export function clientShareTokenFromPath(pathname) {
  const match = pathname.match(/^\/client\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

export function appRouteFromPath(pathname) {
  const workbenchMatch = pathname.match(/^\/decks\/([^/]+)\/workbench\/?$/);
  if (workbenchMatch) {
    return { view: 'workbench', selectedDeckId: decodeURIComponent(workbenchMatch[1]) };
  }

  const detailMatch = pathname.match(/^\/decks\/([^/]+)\/?$/);
  if (detailMatch) {
    return { view: 'detail', selectedDeckId: decodeURIComponent(detailMatch[1]) };
  }

  if (/^\/templates\/?$/.test(pathname)) return { view: 'templates', selectedDeckId: '' };
  if (/^\/docs\/?$/.test(pathname)) return { view: 'docs', selectedDeckId: '' };
  if (/^\/admin\/?$/.test(pathname)) return { view: 'admin', selectedDeckId: '' };
  return { view: 'dashboard', selectedDeckId: '' };
}

export function topbarContext(view, deck) {
  if (view === 'templates') return 'Templates';
  if (view === 'docs') return 'Agent guide';
  if (view === 'admin') return 'Admin';
  if ((view === 'detail' || view === 'workbench') && deck) return deck.title;
  return 'Decks';
}
