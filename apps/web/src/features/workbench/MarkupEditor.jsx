// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react';
import { CrosshairIcon, TrashIcon } from '@phosphor-icons/react';
import { getDeckFile } from '../../api.js';

const ATOMIC_SELECTOR = 'deck-chart, deck-diagram, deck-icon, svg';
const MAX_NOTES = 20;

function activeSlide(frame) {
  return frame?.contentDocument?.querySelector('.deck-stage .slide.is-active') ?? null;
}

function markupTarget(node, slide) {
  if (!node || !slide || node.nodeType !== 1) return null;
  const element = /** @type {Element} */ (node);
  if (!slide.contains(element) || element === slide || element.closest('aside.notes, [data-deck-markup-overlay]')) return null;
  const atomic = element.closest(ATOMIC_SELECTOR);
  if (atomic && slide.contains(atomic)) return atomic;
  if (element.matches('script, style, link, meta')) return null;
  return element;
}

function elementPath(element, slide) {
  const path = [];
  let current = element;
  while (current && current !== slide) {
    const parent = current.parentElement;
    if (!parent) return [];
    path.unshift(Array.from(parent.children).indexOf(current));
    current = parent;
  }
  return current === slide ? path : [];
}

function elementAtPath(slide, path) {
  let current = slide;
  for (const index of path) {
    const next = current.children.item(index);
    if (!next || next.hasAttribute('data-deck-markup-overlay')) return null;
    current = next;
  }
  return current;
}

function findTarget(slide, target) {
  if (target.dataDeckId) {
    const match = Array.from(slide.querySelectorAll('[data-deck-id]')).find((element) => element.getAttribute('data-deck-id') === target.dataDeckId);
    if (match) return match;
  }
  return elementAtPath(slide, target.domPath);
}

function rounded(value) {
  return Math.round(value * 10) / 10;
}

function boundsFor(element, slide) {
  const rect = element.getBoundingClientRect();
  const slideRect = slide.getBoundingClientRect();
  const scaleX = slideRect.width > 0 ? slideRect.width / 1280 : 1;
  const scaleY = slideRect.height > 0 ? slideRect.height / 720 : scaleX;
  return {
    x: rounded((rect.left - slideRect.left) / scaleX),
    y: rounded((rect.top - slideRect.top) / scaleY),
    width: rounded(rect.width / scaleX),
    height: rounded(rect.height / scaleY),
  };
}

function usefulAttributes(element) {
  const attributes = {};
  const allowed = new Set(['alt', 'title', 'role', 'href', 'src', 'name', 'type', 'value']);
  for (const attribute of Array.from(element.attributes)) {
    if (Object.keys(attributes).length >= 12) break;
    const name = attribute.name;
    if (name === 'id' || name === 'class' || name === 'style' || name === 'data-deck-id') continue;
    if (!allowed.has(name) && !name.startsWith('aria-') && !name.startsWith('data-')) continue;
    attributes[name] = attribute.value.slice(0, 200);
  }
  return attributes;
}

function targetKey(slidePath, target) {
  return `${slidePath}:${target.dataDeckId ? `id:${target.dataDeckId}` : `path:${target.domPath.join('.')}`}`;
}

function targetLabel(target) {
  const suffix = target.elementId ? `#${target.elementId}` : target.classes.length ? `.${target.classes[0]}` : '';
  return `${target.tag}${suffix}`;
}

function addMarker(layer, bounds, number, muted = false) {
  const box = layer.ownerDocument.createElement('div');
  Object.assign(box.style, {
    position: 'absolute',
    left: `${bounds.x}px`,
    top: `${bounds.y}px`,
    width: `${Math.max(1, bounds.width)}px`,
    height: `${Math.max(1, bounds.height)}px`,
    boxSizing: 'border-box',
    border: muted ? '2px dashed rgba(58, 185, 213, 0.9)' : '3px solid #ffbf47',
    background: muted ? 'rgba(58, 185, 213, 0.08)' : 'rgba(255, 191, 71, 0.08)',
    pointerEvents: 'none',
  });
  if (number !== null) {
    const badge = layer.ownerDocument.createElement('span');
    badge.textContent = String(number);
    Object.assign(badge.style, {
      position: 'absolute',
      left: '-12px',
      top: '-12px',
      minWidth: '24px',
      height: '24px',
      padding: '0 5px',
      borderRadius: '999px',
      color: '#111820',
      background: '#ffbf47',
      border: '2px solid #ffffff',
      font: '700 13px/20px system-ui, sans-serif',
      textAlign: 'center',
      boxSizing: 'border-box',
      boxShadow: '0 2px 6px rgba(0, 0, 0, 0.35)',
    });
    box.appendChild(badge);
  }
  layer.appendChild(box);
}

export function MarkupEditor({ deckId, iframeRef, enabled, disabled = false, annotations, setAnnotations, onUseInPrompt }) {
  const [slidePaths, setSlidePaths] = useState([]);
  const [status, setStatus] = useState('Click an element on the slide to add a note.');
  const annotationsRef = useRef(annotations);
  const hoverTargetRef = useRef(null);
  const noteInputsRef = useRef(new Map());

  const focusNoteInput = useCallback((id, retries = 5) => {
    window.requestAnimationFrame(() => {
      const input = noteInputsRef.current.get(id);
      if (input) {
        input.focus();
        return;
      }
      if (retries > 0) window.setTimeout(() => focusNoteInput(id, retries - 1), 50);
    });
  }, []);

  useEffect(() => { annotationsRef.current = annotations; }, [annotations]);

  useEffect(() => {
    let cancelled = false;
    getDeckFile(deckId, 'deck.json').then((response) => {
      const manifest = JSON.parse(response.content);
      if (!cancelled) setSlidePaths(Array.isArray(manifest.slides) ? manifest.slides.filter((path) => typeof path === 'string') : []);
    }).catch(() => {
      if (!cancelled) setStatus('The slide manifest is unavailable.');
    });
    return () => { cancelled = true; };
  }, [deckId]);

  useEffect(() => {
    if (!enabled) return undefined;
    const frame = iframeRef.current;
    if (!frame) return undefined;
    let boundDocument = null;
    const slideCursors = new Map();

    const applyMarkupCursor = (slide) => {
      if (!slide) return;
      if (!slideCursors.has(slide)) slideCursors.set(slide, slide.style.cursor);
      slide.style.cursor = 'crosshair';
    };

    const removeLayer = (document) => document?.querySelector('[data-deck-markup-overlay]')?.remove();
    const renderOverlay = () => {
      const slide = activeSlide(frame);
      if (!slide) return;
      removeLayer(slide.ownerDocument);
      const layer = slide.ownerDocument.createElement('div');
      layer.setAttribute('data-deck-markup-overlay', '');
      Object.assign(layer.style, {
        position: 'absolute',
        inset: '0',
        width: '1280px',
        height: '720px',
        overflow: 'visible',
        pointerEvents: 'none',
        zIndex: '2147483646',
      });
      slide.appendChild(layer);
      const slideNumber = frame.contentWindow?.__deck?.current?.();
      annotationsRef.current.forEach((annotation, index) => {
        if (annotation.slideNumber !== slideNumber) return;
        const element = findTarget(slide, annotation.target);
        if (element) addMarker(layer, boundsFor(element, slide), index + 1);
      });
      const hoverTarget = markupTarget(hoverTargetRef.current, slide);
      if (hoverTarget) addMarker(layer, boundsFor(hoverTarget, slide), null, true);
    };

    const unbindDocument = () => {
      if (!boundDocument) return;
      boundDocument.removeEventListener('pointermove', handlePointerMove, true);
      boundDocument.removeEventListener('pointerleave', handlePointerLeave, true);
      boundDocument.removeEventListener('click', handleClick, true);
      slideCursors.forEach((cursor, slide) => { slide.style.cursor = cursor; });
      slideCursors.clear();
      removeLayer(boundDocument);
      boundDocument = null;
    };
    const handlePointerMove = (event) => {
      const slide = activeSlide(frame);
      hoverTargetRef.current = markupTarget(event.target, slide);
    };
    const handlePointerLeave = () => { hoverTargetRef.current = null; };
    const handleClick = (event) => {
      const slide = activeSlide(frame);
      const element = markupTarget(event.target, slide);
      if (!slide || !element) return;
      event.preventDefault();
      event.stopPropagation();
      if (disabled) return;
      const slideNumber = frame.contentWindow?.__deck?.current?.();
      const slidePath = Number.isInteger(slideNumber) ? slidePaths[slideNumber - 1] : undefined;
      if (!Number.isInteger(slideNumber) || slideNumber < 1 || !slidePath) {
        setStatus('The active slide source is unavailable.');
        return;
      }
      const domPath = elementPath(element, slide);
      const dataDeckId = element.getAttribute('data-deck-id') || undefined;
      const target = {
        ...(dataDeckId ? { dataDeckId } : {}),
        domPath,
        tag: element.tagName.toLowerCase(),
        ...(element.id ? { elementId: element.id.slice(0, 200) } : {}),
        classes: Array.from(element.classList).slice(0, 12).map((name) => name.slice(0, 100)),
        attributes: usefulAttributes(element),
        text: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 240),
        bounds: boundsFor(element, slide),
      };
      const key = targetKey(slidePath, target);
      setAnnotations((current) => {
        const existing = current.find((annotation) => targetKey(annotation.slidePath, annotation.target) === key);
        if (existing) {
          setStatus(`Note ${current.indexOf(existing) + 1} already targets this element.`);
          focusNoteInput(existing.id);
          return current;
        }
        if (current.length >= MAX_NOTES) {
          setStatus(`You can attach up to ${MAX_NOTES} notes to one request.`);
          return current;
        }
        const id = crypto.randomUUID();
        setStatus(`Added note ${current.length + 1}. Add the instruction in the notes panel.`);
        focusNoteInput(id);
        return [...current, { id, slideNumber, slidePath, target, comment: '' }];
      });
    };
    const bindDocument = () => {
      if (frame.contentDocument === boundDocument) return;
      unbindDocument();
      boundDocument = frame.contentDocument;
      const slide = activeSlide(frame);
      if (!boundDocument || !slide) return;
      applyMarkupCursor(slide);
      boundDocument.addEventListener('pointermove', handlePointerMove, true);
      boundDocument.addEventListener('pointerleave', handlePointerLeave, true);
      boundDocument.addEventListener('click', handleClick, true);
      renderOverlay();
    };

    frame.addEventListener('load', bindDocument);
    bindDocument();
    const interval = window.setInterval(() => {
      bindDocument();
      const slide = activeSlide(frame);
      applyMarkupCursor(slide);
      renderOverlay();
    }, 200);
    return () => {
      window.clearInterval(interval);
      frame.removeEventListener('load', bindDocument);
      unbindDocument();
      hoverTargetRef.current = null;
    };
  }, [disabled, enabled, focusNoteInput, iframeRef, setAnnotations, slidePaths]);

  const completeCount = annotations.filter((annotation) => annotation.comment.trim()).length;
  return <section className="markup-editor border-bottom bg-body" aria-label="Slide markup notes">
    <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 px-3 py-2 border-bottom">
      <div className="d-flex align-items-center gap-2">
        <CrosshairIcon size={20} className="text-primary" aria-hidden="true" />
        <div>
          <strong className="d-block small">Markup mode</strong>
          <span className="d-block small text-body-secondary">Click an element, then describe the change.</span>
        </div>
      </div>
      <div className="d-flex align-items-center gap-2">
        <span className="badge text-bg-light border">{annotations.length}/{MAX_NOTES} notes</span>
        <button className="btn btn-sm btn-outline-secondary" type="button" disabled={!annotations.length || disabled} onClick={() => { setAnnotations([]); setStatus('All markup notes were cleared.'); }}>Clear</button>
        <button className="btn btn-sm btn-primary" type="button" disabled={!annotations.length || completeCount !== annotations.length || disabled} onClick={onUseInPrompt}>Add to prompt</button>
      </div>
    </div>
    <div className="markup-editor-notes p-2">
      {annotations.length ? annotations.map((annotation, index) => <article className="card shadow-none" key={annotation.id}>
        <div className="card-body p-2">
          <div className="d-flex align-items-start gap-2">
            <span className="markup-note-number" aria-hidden="true">{index + 1}</span>
            <div className="flex-grow-1 min-w-0">
              <label className="form-label small fw-semibold mb-1" htmlFor={`markup-note-${annotation.id}`}>Slide {annotation.slideNumber} · {targetLabel(annotation.target)}</label>
              <textarea ref={(node) => { if (node) noteInputsRef.current.set(annotation.id, node); else noteInputsRef.current.delete(annotation.id); }} id={`markup-note-${annotation.id}`} className="form-control form-control-sm" rows={2} maxLength={2000} value={annotation.comment} placeholder="What should the agent change here?" disabled={disabled} onChange={(event) => {
                const comment = event.target.value;
                setAnnotations((current) => current.map((item) => item.id === annotation.id ? { ...item, comment } : item));
              }} />
            </div>
            <button className="btn btn-sm btn-link text-danger p-1" type="button" aria-label={`Remove note ${index + 1}`} title="Remove note" disabled={disabled} onClick={() => setAnnotations((current) => current.filter((item) => item.id !== annotation.id))}><TrashIcon size={18} aria-hidden="true" /></button>
          </div>
        </div>
      </article>) : <p className="small text-body-secondary mb-0 px-1 py-2">No elements are marked yet.</p>}
    </div>
    <p className="small text-body-secondary px-3 py-2 mb-0 border-top" role="status">{status}</p>
  </section>;
}
