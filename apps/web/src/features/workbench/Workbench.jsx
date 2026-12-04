// @ts-check
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { startWorkbenchTour } from "../../tour.js";
import { getDeckAgentContext, getDeckFile, saveDeckFile, queryKeys, startLivePreview } from "../../api.js";
import { useDeckFiles } from './useDeckFiles.js';
const CodeEditor = lazy(() => import('../../components/CodeEditor.jsx'));
const VisualEditor = lazy(() => import('./VisualEditor.jsx').then((module) => ({ default: module.VisualEditor })));
const MarkupEditor = lazy(() => import('./MarkupEditor.jsx').then((module) => ({ default: module.MarkupEditor })));
import { ConversationMessage, ToolAccordion } from './ConversationMessage.jsx';

import { Icon } from '../../components/Icon.jsx';
import { PreviewFrame } from '../../components/PreviewFrame.jsx';
import { TemplateLayoutGallery } from '../../components/TemplateLayoutGallery.jsx';
import { formatStreamStatus, formatPreviewStatus, previewStatusClass } from '../../lib/presentation.js';

export const THINKING_LEVEL_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Very high' },
  { value: 'max', label: 'Maximum' },
];

export function Workbench({ deck, currentUser, scaffolds = [], scaffoldsLoading = false, onBack, onSend, onCancel, onRevert, onUpload, onHistory }) {
  const [instruction, setInstruction] = useState('');
  const [sendError, setSendError] = useState('');
  const [streamStatus, setStreamStatus] = useState('');
  const [streamText, setStreamText] = useState('');
  const [streamThinking, setStreamThinking] = useState('');
  const [streamTools, setStreamTools] = useState([]);
  const [pendingMessage, setPendingMessage] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState(() => {
    try {
      const stored = localStorage.getItem('deckhand-thinking-level') ?? 'low';
      return THINKING_LEVEL_OPTIONS.some((option) => option.value === stored) ? stored : 'low';
    } catch {
      return 'low';
    }
  });
  const [currentRunId, setCurrentRunId] = useState('');
  const [activeModel, setActiveModel] = useState('');
  const [sending, setSending] = useState(false);
  const [previewReload, setPreviewReload] = useState(0);
  const [targetCurrentSlide, setTargetCurrentSlide] = useState(false);
  const [visualEditing, setVisualEditing] = useState(false);
  const [visualFinishing, setVisualFinishing] = useState(false);
  const [visualEditError, setVisualEditError] = useState('');
  const [visualEditNotice, setVisualEditNotice] = useState('');
  const [markupEditing, setMarkupEditing] = useState(false);
  const [annotations, setAnnotations] = useState([]);
  const { files, setFiles, selectedFile, setSelectedFile, fileContent, setFileContent, filesBusy, setFilesBusy, fileStatus, setFileStatus, openFiles } = useDeckFiles(deck?.id);
  const fileInputRef = useRef(null);
  const instructionInputRef = useRef(null);
  const previewIframeRef = useRef(null);
  const visualEditorRef = useRef(null);
  const conversationRef = useRef(null);
  const followConversationRef = useRef(true);
  const scrollAnimationRef = useRef(null);
  function stopConversationScroll() {
    if (scrollAnimationRef.current !== null) cancelAnimationFrame(scrollAnimationRef.current);
    scrollAnimationRef.current = null;
    followConversationRef.current = false;
  }
  function scrollConversationToBottom() {
    const stream = conversationRef.current;
    if (!stream) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (scrollAnimationRef.current !== null) cancelAnimationFrame(scrollAnimationRef.current);
      scrollAnimationRef.current = null;
      stream.scrollTop = stream.scrollHeight;
      return;
    }
    // Keep one animation running as tokens arrive; do not restart it per token.
    if (scrollAnimationRef.current !== null) return;
    let previous = performance.now();
    const step = (now) => {
      const target = stream.scrollHeight - stream.clientHeight;
      const distance = target - stream.scrollTop;
      if (Math.abs(distance) < 1) {
        stream.scrollTop = target;
        scrollAnimationRef.current = null;
        return;
      }
      const easing = 1 - Math.exp(-Math.max(1, now - previous) / 65);
      previous = now;
      stream.scrollTop += Math.sign(distance) * Math.max(1, Math.abs(distance * easing));
      scrollAnimationRef.current = requestAnimationFrame(step);
    };
    scrollAnimationRef.current = requestAnimationFrame(step);
  }
  useEffect(() => () => {
    if (scrollAnimationRef.current !== null) cancelAnimationFrame(scrollAnimationRef.current);
  }, []);
  const livePreview = useQuery({
    queryKey: queryKeys.livePreview(deck?.id ?? ''),
    queryFn: () => startLivePreview(deck.id),
    enabled: Boolean(deck?.id),
    staleTime: 30_000,
    retry: 1,
  });
  const agentContext = useQuery({
    queryKey: queryKeys.agentContext(deck?.id ?? ''),
    queryFn: () => getDeckAgentContext(deck.id),
    enabled: Boolean(deck?.id),
    staleTime: 15_000,
  });
  useEffect(() => {
    try { localStorage.setItem('deckhand-thinking-level', thinkingLevel); } catch {}
  }, [thinkingLevel]);
  useEffect(() => {
    setMarkupEditing(false);
    setAnnotations([]);
  }, [deck?.id]);
  useEffect(() => {
    // New messages (including our pending message) always reveal the latest turn.
    followConversationRef.current = true;
    scrollConversationToBottom();
  }, [deck?.id, deck?.messages?.length, pendingMessage, sending]);
  useEffect(() => {
    // Follow streamed text, unless the user scrolls up to read an earlier reply.
    if (followConversationRef.current) scrollConversationToBottom();
  }, [streamText, streamThinking, streamTools]);
  if (!deck) return <p className="text-body-secondary">Select a deck first.</p>;

  const previewUrl = livePreview.data?.url ?? deck.previewUrl;
  const lockedByOther = Boolean(deck.activeEditorUserId && deck.activeEditorUserId !== currentUser?.id);
  const previewStatus = livePreview.isError ? 'fallback' : livePreview.isFetching ? 'starting' : 'custom';
  const displayModel = activeModel || agentContext.data?.model;
  const currentScaffold = scaffolds.find((item) => item.key === deck.scaffoldKey);
  async function finishVisualEditing() {
    if (!visualEditing) return true;
    setVisualFinishing(true);
    setVisualEditError('');
    setVisualEditNotice('');
    try {
      const result = await visualEditorRef.current?.finish();
      setVisualEditing(false);
      setVisualEditNotice(result?.committed ? 'Visual edits saved as a version.' : 'No visual changes to save.');
      return true;
    } catch (error) {
      setVisualEditError(error instanceof Error ? error.message : 'Could not save the visual editing version.');
      return false;
    } finally {
      setVisualFinishing(false);
    }
  }
  async function toggleVisualEditing() {
    if (visualEditing) {
      await finishVisualEditing();
      return;
    }
    setVisualEditError('');
    setVisualEditNotice('');
    setMarkupEditing(false);
    setVisualEditing(true);
  }
  async function toggleMarkupEditing() {
    if (markupEditing) {
      setMarkupEditing(false);
      return;
    }
    if (visualEditing && !await finishVisualEditing()) return;
    setVisualEditError('');
    setVisualEditNotice('');
    setTargetCurrentSlide(false);
    setMarkupEditing(true);
  }
  function useMarkupInPrompt() {
    setMarkupEditing(false);
    window.setTimeout(() => instructionInputRef.current?.focus(), 0);
  }

  const completeAnnotations = annotations.filter((annotation) => annotation.comment.trim());
  const annotationsReady = annotations.length > 0 && completeAnnotations.length === annotations.length;

  return (
    <section>
      <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-3">
        <div>
          <p className="page-eyebrow mb-1">Workbench</p>
          <h2 className="h3 mb-0">{deck.title}</h2>
        </div>
        <div className="d-flex flex-wrap gap-2"><button className="btn btn-outline-secondary d-inline-flex align-items-center gap-2" type="button" data-tour="workbench-layouts" data-bs-toggle="offcanvas" data-bs-target="#deck-layouts-drawer"><Icon name="templates" />Layouts</button><button className="btn btn-outline-secondary d-inline-flex align-items-center gap-2" type="button" onClick={onHistory} disabled={sending}><Icon name="history" />History</button><button className="btn btn-outline-secondary d-inline-flex align-items-center gap-2" type="button" onClick={startWorkbenchTour}><Icon name="eye" />Quick tour</button><button className="btn btn-outline-secondary" type="button" disabled={visualFinishing} onClick={async () => { if (await finishVisualEditing()) onBack(); }}>Back to deck</button></div>
      </div>

      <div className="workbench-grid">
        <section className="card overflow-hidden" data-tour="workbench-preview">
          <div className="card-header d-flex flex-wrap align-items-center justify-content-between gap-3">
            <div>
              <h3 className="h5 mb-1">Deck preview</h3>
              <span className={`badge ${previewStatusClass(previewStatus)}`}>{formatPreviewStatus(previewStatus)}</span>
            </div>
            <div className="btn-toolbar gap-2">
              <button className={`btn btn-sm d-inline-flex align-items-center gap-1 ${visualEditing ? 'btn-primary' : 'btn-outline-secondary'}`} type="button" disabled={lockedByOther || sending || visualFinishing} aria-pressed={visualEditing} onClick={toggleVisualEditing}><Icon name={visualEditing ? 'check' : 'edit'} size={15} />{visualFinishing ? 'Saving version…' : visualEditing ? 'Done editing' : 'Visual edit'}</button>
              <button className={`btn btn-sm d-inline-flex align-items-center gap-1 ${markupEditing ? 'btn-primary' : 'btn-outline-secondary'}`} type="button" disabled={lockedByOther || sending || visualFinishing} aria-pressed={markupEditing} onClick={toggleMarkupEditing}><Icon name={markupEditing ? 'check' : 'markup'} size={15} />{markupEditing ? 'Done marking' : 'Markup'}</button>
              <button className="btn btn-outline-secondary btn-sm" type="button" disabled={livePreview.isFetching} onClick={() => livePreview.refetch()}>Refresh preview</button>
              <button className="btn btn-outline-secondary btn-sm" type="button" disabled={visualEditing || markupEditing} title={visualEditing || markupEditing ? 'Finish editing before reloading the frame.' : undefined} onClick={() => setPreviewReload((value) => value + 1)}>Reload frame</button>
            </div>
          </div>
          {visualEditError ? <div className="alert alert-danger rounded-0 border-start-0 border-end-0 mb-0 py-2" role="alert">{visualEditError}</div> : null}
          {visualEditNotice ? <div className="alert alert-success rounded-0 border-start-0 border-end-0 mb-0 py-2" role="status">{visualEditNotice}</div> : null}
          {visualEditing ? <Suspense fallback={<div className="border-bottom p-2 small text-body-secondary">Loading visual editor…</div>}><VisualEditor ref={visualEditorRef} deckId={deck.id} iframeRef={previewIframeRef} enabled={visualEditing} disabled={lockedByOther || sending || visualFinishing} /></Suspense> : null}
          {markupEditing ? <Suspense fallback={<div className="border-bottom p-2 small text-body-secondary">Loading markup mode…</div>}><MarkupEditor deckId={deck.id} iframeRef={previewIframeRef} enabled={markupEditing} disabled={lockedByOther || sending} annotations={annotations} setAnnotations={setAnnotations} onUseInPrompt={useMarkupInPrompt} /></Suspense> : null}
          <div className="d-flex flex-grow-1 align-items-center overflow-hidden bg-body-tertiary">
            <PreviewFrame src={previewUrl} workbench reloadToken={previewReload} iframeRef={previewIframeRef} />
          </div>
        </section>
        <section className="card shadow-sm workbench-chat" data-tour="workbench-chat">
          <div className="card-header d-flex flex-wrap align-items-center justify-content-between gap-2">
            <div className="d-flex align-items-center gap-2">
              <Icon name="chat" size={18} className="text-primary" />
              <div>
                <h3 className="h5 mb-0">Conversation</h3>
                <p className="text-body-secondary small mb-0">Your deck, one conversation at a time.</p>
                {agentContext.data || displayModel ? <div className="d-flex flex-wrap align-items-center gap-2 mt-2">
                  <span className="badge text-bg-light border">Model: {displayModel} · Managed by admin</span>
                  <span className="badge text-bg-light border">Your usage: {formatUsageCost(agentContext.data?.usage?.mine)}</span>
                  {agentContext.data?.usage?.deck ? <span className="badge text-bg-light border">Deck total: {formatUsageCost(agentContext.data.usage.deck)}</span> : null}
                  {agentContext.data?.usage?.contributors ? <button className="btn btn-link btn-sm p-0" type="button" data-bs-toggle="offcanvas" data-bs-target="#deck-usage-drawer">Usage details</button> : null}
                </div> : null}
                {agentContext.isError ? <p className="text-danger small mb-0 mt-1">Model and usage information is unavailable.</p> : null}
              </div>
            </div>
            <div className="btn-toolbar gap-2">
              <button className="btn btn-outline-secondary btn-sm d-inline-flex align-items-center gap-1" type="button" data-bs-toggle="offcanvas" data-bs-target="#deck-files-drawer" onClick={openFiles}>
                <Icon name="edit" size={15} />
                Files
              </button>
              {deck.snapshots?.length ? (
                <button className="btn btn-outline-secondary btn-sm" type="button" disabled={sending || lockedByOther} onClick={async () => {
                  if (!window.confirm('Undo the last agent change?')) return;
                  setSendError('');
                  try { await onRevert?.(); } catch (error) { setSendError(error instanceof Error ? error.message : 'Could not undo the last change.'); }
                }}>Undo</button>
              ) : null}
            </div>
          </div>
          <div ref={conversationRef} onWheel={(event) => { if (event.deltaY < 0) stopConversationScroll(); }} onTouchStart={stopConversationScroll} onPointerDown={stopConversationScroll} onKeyDown={(event) => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) stopConversationScroll(); }} onScroll={(event) => {
            if (scrollAnimationRef.current !== null) return;
            const stream = event.currentTarget;
            followConversationRef.current = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 48;
          }} className="card-body instruction-stream gap-4 px-3 py-4" role="log" aria-live="polite" aria-label="Conversation messages">
            {!deck.messages?.length && !sending ? <div className="py-5 text-center">
              <Icon name="sparkles" size={32} className="text-primary mb-3" />
              <h4 className="h6">What shall we make?</h4>
              <p className="small text-body-secondary mb-0">Describe a slide, refine the story, or attach a reference.</p>
            </div> : null}
            {deck.messages?.map((message, index) => (
              <ConversationMessage message={message} key={`${message.role}-${index}`} />
            ))}
            {pendingMessage ? (
              <article className="chat-msg is-user is-pending">
                <span className="chat-role">You</span>
                {pendingMessage}
              </article>
            ) : null}
            {sending ? (
              <div className="chat-live-turn">
                {streamThinking.trim() ? <details className="small text-body-secondary"><summary>Thinking</summary><div className="chat-msg mw-100 px-0">{streamThinking.trim()}</div></details> : null}
                <ToolAccordion tools={streamTools} />
                {streamText.trim() ? <ConversationMessage message={{ role: 'agent', content: streamText }} /> : null}
                <div className="small text-body-secondary d-flex align-items-center gap-2" role="status"><span className="spinner-grow spinner-grow-sm text-primary" aria-hidden="true" />{formatStreamStatus(streamStatus) || 'Working'}…</div>
              </div>
            ) : null}
          </div>
          <div className="card-body pt-2">
            {sendError ? <section className="alert alert-danger" role="alert">{sendError}</section> : null}
            {lockedByOther ? <section className="alert alert-warning" role="alert">This deck is locked by another editor. You can view the preview, but edits are disabled.</section> : null}
            <form className="chat-composer border rounded-4 p-2 bg-body shadow-sm"
              onSubmit={async (event) => {
                event.preventDefault();
                const value = instruction.trim();
                if (sending || lockedByOther) return;
                if (annotations.length && !annotationsReady) {
                  setSendError('Add a comment to each markup note, or remove the incomplete note.');
                  return;
                }
                if (!value && !annotationsReady) return;
                const submittedInstruction = value || 'Apply the attached visual review notes.';
                const submittedAnnotations = annotationsReady ? annotations : [];
                setSending(true);
                setMarkupEditing(false);
                setSendError('');
                setStreamStatus('starting');
                setStreamText('');
                setStreamThinking('');
                setStreamTools([]);
                setPendingMessage(`${submittedInstruction}${submittedAnnotations.length ? `\n\n${submittedAnnotations.length} visual review ${submittedAnnotations.length === 1 ? 'note' : 'notes'} attached.` : ''}`);
                setCurrentRunId('');
                setInstruction('');
                let targetSlide;
                if (targetCurrentSlide && !submittedAnnotations.length) {
                  try {
                    const current = previewIframeRef.current?.contentWindow?.__deck?.current?.();
                    if (Number.isInteger(current) && current > 0) targetSlide = current;
                  } catch {}
                }
                try {
	                  await onSend(submittedInstruction, (event) => {
	                    if (event.event === 'run') {
	                      setCurrentRunId(event.data?.run?.id ?? '');
	                      setActiveModel(event.data?.run?.model ?? '');
	                    }
	                    if (event.event === 'status') setStreamStatus(event.data?.status ?? '');
	                    if (event.event === 'token') setStreamText((current) => `${current}${event.data?.token ?? ''}`);
	                    if (event.event === 'thinking') setStreamThinking((current) => `${current}${event.data?.text ?? ''}`);
	                    if (event.event === 'tool_call') setStreamTools((current) => [...current, { id: event.data?.id ?? crypto.randomUUID(), name: event.data?.name ?? 'tool', input: event.data?.input, status: 'running' }]);
	                    if (event.event === 'tool_update' || event.event === 'tool_result') setStreamTools((current) => current.map((tool) => tool.id === event.data?.id ? { ...tool, output: event.data?.output, status: event.event === 'tool_result' ? (event.data?.isError ? 'failed' : 'complete') : 'working' } : tool));
	                    if (event.event === 'file_change') setStreamStatus('preview updating');
	                    if (event.event === 'done') setStreamStatus('done');
	                  }, targetSlide, thinkingLevel, submittedAnnotations);
                  if (submittedAnnotations.length) setAnnotations([]);
                } catch (error) {
                  setInstruction(value);
                  setSendError(error instanceof Error ? error.message : 'Instruction failed.');
	                } finally {
	                  await agentContext.refetch();
	                  setActiveModel('');
	                  setSending(false);
	                  setStreamStatus('');
	                  setStreamText('');
	                  setStreamThinking('');
	                  setStreamTools([]);
	                  setPendingMessage('');
	                  setCurrentRunId('');
	                }
              }}
            >
	              <label className="visually-hidden" htmlFor="instructionInput">Message</label>
	              {annotations.length ? <div className={`alert ${annotationsReady ? 'alert-info' : 'alert-warning'} d-flex flex-wrap align-items-center justify-content-between gap-2 py-2 px-3 mx-1 mb-1`} role="status">
                  <span className="small"><strong>{annotations.length}</strong> visual review {annotations.length === 1 ? 'note' : 'notes'} attached{annotationsReady ? '.' : ' · Add a comment to each note.'}</span>
                  <button className="btn btn-sm btn-link p-0" type="button" disabled={sending} onClick={() => setAnnotations([])}>Remove notes</button>
                </div> : null}
	              <textarea ref={instructionInputRef} className="form-control border-0 bg-transparent shadow-none" id="instructionInput" rows={3} value={instruction} onChange={(event) => setInstruction(event.target.value)} onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  event.preventDefault();
                  if (!event.repeat && !sending && !lockedByOther) event.currentTarget.form?.requestSubmit();
                }} aria-describedby="instruction-keyboard-hint" placeholder="Message the agent..." disabled={sending || lockedByOther} />
	              <div className="form-check mx-2 mt-1 small">
	                <input className="form-check-input" id="targetCurrentSlide" type="checkbox" checked={targetCurrentSlide} onChange={(event) => setTargetCurrentSlide(event.target.checked)} disabled={sending || lockedByOther || annotations.length > 0} />
	                <label className="form-check-label" htmlFor="targetCurrentSlide">Current slide only</label>
	              </div>
              <div className="d-flex flex-wrap align-items-center gap-2 mt-2">
                <label className="small text-body-secondary ms-2" htmlFor="thinkingLevel">Thinking</label>
                <select className="form-select form-select-sm w-auto border-0 bg-body-tertiary rounded-pill" id="thinkingLevel" value={thinkingLevel} onChange={(event) => setThinkingLevel(event.target.value)} disabled={sending || lockedByOther}>
                  {THINKING_LEVEL_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                <div className="btn-toolbar gap-1 ms-auto">
                  <input
                    ref={fileInputRef}
                    className="d-none"
                    type="file"
                    accept=".txt,.md,.csv,.json,.xml,.yaml,.yml,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.gif,.webp,.svg,image/*,text/*,application/pdf"
                    onChange={async (event) => {
                      const file = event.target.files?.[0];
                      if (!file) return;
                      setSendError('');
                      try {
                        const result = await onUpload?.(file);
                        if (result?.path) {
                          setFiles((current) => [...current.filter((entry) => entry.path !== result.path), { path: result.path, size: result.size ?? file.size, editable: false }].sort((left, right) => left.path.localeCompare(right.path)));
                          setInstruction((current) => `${current}${current ? '\n' : ''}Use ${result.path} `);
                        }
                      } catch (error) {
                        setSendError(error instanceof Error ? error.message : 'Could not upload file.');
                      } finally {
                        event.target.value = '';
                      }
                    }}
                  />
                  <button className="btn btn-sm rounded-circle d-inline-flex align-items-center p-2" aria-label="Attach file" title="Attach file" disabled={sending || lockedByOther} type="button" onClick={() => fileInputRef.current?.click()}>
                    <Icon name="attach" size={18} />
                  </button>
                  {sending && currentRunId ? (
                    <button className="btn btn-sm btn-outline-danger rounded-pill" type="button" onClick={() => onCancel?.(currentRunId)}>Stop</button>
                  ) : null}
                  <button className="btn btn-sm btn-primary rounded-circle p-2 d-inline-flex align-items-center" aria-label="Send message" title="Send message" disabled={sending || lockedByOther || (!instruction.trim() && !annotationsReady) || (annotations.length > 0 && !annotationsReady)} type="submit"><Icon name="send" size={18} /></button>
                </div>
              </div>
            </form>
            <p id="instruction-keyboard-hint" className="small text-body-secondary text-center mt-2 mb-0">Enter to send · Shift+Enter for a new line</p>
          </div>
        </section>
      </div>
      <aside className="offcanvas offcanvas-end w-100" tabIndex="-1" id="deck-layouts-drawer" aria-labelledby="deck-layouts-title">
        <div className="offcanvas-header border-bottom">
          <div>
            <p className="page-eyebrow mb-1">{currentScaffold?.name || 'Deck template'}</p>
            <h3 className="offcanvas-title h4 mb-0" id="deck-layouts-title">Template layouts</h3>
          </div>
          <button type="button" className="btn-close" data-bs-dismiss="offcanvas" aria-label="Close"></button>
        </div>
        <div className="offcanvas-body">
          <div className="alert alert-light border d-flex align-items-start gap-2" role="note">
            <Icon name="templates" size={20} className="text-primary mt-1" />
            <span>These are the sample layouts from <strong>{currentScaffold?.name || deck.scaffoldKey || 'this deck’s template'}</strong>. Use them as a visual reference when you ask the agent to add or redesign a slide.</span>
          </div>
          {scaffoldsLoading
            ? <div className="card"><div className="card-body text-body-secondary">Loading layouts...</div></div>
            : <TemplateLayoutGallery layouts={currentScaffold?.layouts} templateName={currentScaffold?.name} columns="row-cols-1 row-cols-md-2 row-cols-xl-3" />}
        </div>
      </aside>
      <aside className="offcanvas offcanvas-end w-100" tabIndex="-1" id="deck-files-drawer" aria-labelledby="deck-files-title">
        <div className="offcanvas-header border-bottom">
          <h3 className="offcanvas-title h5" id="deck-files-title">Deck files</h3>
          <button type="button" className="btn-close" data-bs-dismiss="offcanvas" aria-label="Close"></button>
        </div>
        <div className="offcanvas-body d-flex flex-column gap-3">
          <p className="text-body-secondary small mb-0">Uploaded reference files are read-only here. Saving deck files hot-reloads the preview.</p>
          {fileStatus ? <section className="alert alert-info py-2 mb-0" role="status">{fileStatus}</section> : null}
          <div className="d-flex flex-wrap gap-2">
            {files.map((file) => <button key={file.path} className={`btn btn-sm ${selectedFile === file.path ? 'btn-primary' : 'btn-outline-secondary'}`} type="button" disabled={filesBusy} onClick={async () => {
              setFilesBusy(true);
              setFileStatus('');
              try {
                const result = await getDeckFile(deck.id, file.path);
                setSelectedFile(result.path);
                setFileContent(result.content);
              } catch (error) { setFileStatus(error instanceof Error ? error.message : 'Could not load file.'); }
              finally { setFilesBusy(false); }
            }}>{file.path}{file.editable ? null : ' · uploaded'}</button>)}
          </div>
          {selectedFile ? <Suspense fallback={<p role="status">Loading editor…</p>}><CodeEditor path={selectedFile} value={fileContent} onChange={setFileContent} readOnly={!files.find((file) => file.path === selectedFile)?.editable || filesBusy || lockedByOther} /></Suspense> : <p className="text-body-secondary">Select a file to open it.</p>}
          <button className="btn btn-primary" type="button" disabled={!selectedFile || !files.find((file) => file.path === selectedFile)?.editable || filesBusy || lockedByOther} onClick={async () => {
            setFilesBusy(true);
            setFileStatus('');
            try {
              const result = await saveDeckFile(deck.id, selectedFile, fileContent);
              setFileStatus(result.committed ? 'Saved as a version. Preview hot-reloaded.' : 'No file changes to save.');
            }
            catch (error) { setFileStatus(error instanceof Error ? error.message : 'Could not save file.'); }
            finally { setFilesBusy(false); }
          }}>{filesBusy ? 'Saving...' : 'Save'}</button>
        </div>
      </aside>
      <aside className="offcanvas offcanvas-end" tabIndex="-1" id="deck-usage-drawer" aria-labelledby="deck-usage-title">
        <div className="offcanvas-header border-bottom">
          <div>
            <p className="page-eyebrow mb-1">Agent usage</p>
            <h3 className="offcanvas-title h5 mb-0" id="deck-usage-title">Deck cost</h3>
          </div>
          <button type="button" className="btn-close" data-bs-dismiss="offcanvas" aria-label="Close"></button>
        </div>
        <div className="offcanvas-body">
          <dl className="row mb-4">
            <dt className="col-6">Model</dt><dd className="col-6 text-end">{displayModel || 'Unavailable'}</dd>
            <dt className="col-6">Your usage</dt><dd className="col-6 text-end">{formatUsageCost(agentContext.data?.usage?.mine)}</dd>
            <dt className="col-6">Deck total</dt><dd className="col-6 text-end">{formatUsageCost(agentContext.data?.usage?.deck)}</dd>
          </dl>
          <h4 className="h6">Contributors</h4>
          <div className="table-responsive">
            <table className="table table-sm align-middle">
              <thead><tr><th scope="col">Contributor</th><th scope="col" className="text-end">Runs</th><th scope="col" className="text-end">Cost</th></tr></thead>
              <tbody>
                {(agentContext.data?.usage?.contributors ?? []).map((contributor) => <tr key={`${contributor.actorType}:${contributor.actorId}`}>
                  <td>{contributor.actorName}<span className="d-block small text-body-secondary">{contributor.actorType === 'share-visitor' ? 'Client edit' : 'Internal user'}</span></td>
                  <td className="text-end">{contributor.runCount}</td>
                  <td className="text-end">{formatUsageCost(contributor)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
          {agentContext.data?.usage?.deck?.estimated ? <p className="small text-body-secondary mb-0">Some costs use provider estimates or catalog prices.</p> : null}
          {agentContext.data?.usage?.deck && !agentContext.data.usage.deck.costComplete ? <p className="small text-warning mb-0">Some provider costs are unavailable. The shown amount is a minimum.</p> : null}
        </div>
      </aside>
    </section>
  );
}

function formatUsageCost(usage) {
  if (!usage) return 'Unavailable';
  const amount = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(usage.costUsd ?? 0);
  return usage.costComplete ? amount : `${amount}+`;
}
