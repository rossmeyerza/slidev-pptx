// @ts-check
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Moveable from 'react-moveable';
import Selecto from 'react-selecto';
import { getDeckFile, saveDeckFile } from '../../api.js';

const ATOMIC_SELECTOR = 'deck-chart, deck-diagram, deck-icon, svg';
const TEXT_EXCLUDED_SELECTOR = 'img, svg, deck-chart, deck-diagram, deck-icon, video, audio';
const POSITION_STYLE_NAMES = ['position', 'left', 'top', 'width', 'height', 'margin', 'transform'];

function activeSlide(frame) {
  return frame?.contentDocument?.querySelector('.deck-stage .slide.is-active') ?? null;
}

function frameWindow(frame) {
  return frame?.contentWindow ?? null;
}

function editableTarget(node, slide) {
  if (!node || !slide || node.nodeType !== 1) return null;
  const element = /** @type {Element} */ (node);
  if (!slide.contains(element) || element === slide || element.closest('aside.notes')) return null;
  const atomic = element.closest(ATOMIC_SELECTOR);
  if (atomic && slide.contains(atomic)) return atomic;
  if (element.matches('script, style, link, meta')) return null;
  return element;
}

function editableElements(slide) {
  if (!slide) return [];
  return Array.from(slide.querySelectorAll('*')).filter((element) => {
    if (element.closest('aside.notes') || element.matches('script, style, link, meta')) return false;
    const atomic = element.closest(ATOMIC_SELECTOR);
    return !atomic || atomic === element;
  });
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
    if (!next) return null;
    current = next;
  }
  return current;
}

function findByDeckId(slide, id) {
  if (!id) return null;
  return Array.from(slide.querySelectorAll('[data-deck-id]')).find((element) => element.getAttribute('data-deck-id') === id) ?? null;
}

function ensureDeckId(element) {
  const current = element.getAttribute('data-deck-id');
  if (current) return current;
  const id = crypto.randomUUID();
  element.setAttribute('data-deck-id', id);
  return id;
}

function descriptorFor(element, slide) {
  return {
    id: ensureDeckId(element),
    path: elementPath(element, slide),
  };
}

function roundPixel(value) {
  return `${Math.round(Number(value) || 0)}px`;
}

function numericStyle(element, name, fallback = 0) {
  const value = Number.parseFloat(element.style.getPropertyValue(name));
  return Number.isFinite(value) ? value : fallback;
}

function colorToHex(value, fallback) {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  const match = value.match(/^rgba?\(([^)]+)\)$/i);
  if (!match) return fallback;
  const parts = match[1].split(',').slice(0, 3).map((part) => Number.parseFloat(part));
  if (parts.some((part) => !Number.isFinite(part))) return fallback;
  return `#${parts.map((part) => Math.max(0, Math.min(255, Math.round(part))).toString(16).padStart(2, '0')).join('')}`;
}

function makeAbsolute(element, slide) {
  const rect = element.getBoundingClientRect();
  const containingBlock = element.offsetParent?.nodeType === 1 ? element.offsetParent : slide;
  const parentRect = containingBlock.getBoundingClientRect();
  const slideRect = slide.getBoundingClientRect();
  const scale = slideRect.width > 0 ? slideRect.width / 1280 : 1;
  element.style.position = 'absolute';
  element.style.left = roundPixel((rect.left - parentRect.left) / scale);
  element.style.top = roundPixel((rect.top - parentRect.top) / scale);
  element.style.width = roundPixel(rect.width / scale);
  element.style.height = roundPixel(rect.height / scale);
  element.style.margin = '0px';
  element.style.transform = 'none';
}

function copyInlineStyles(source, target, names) {
  names.forEach((name) => {
    const value = source.style.getPropertyValue(name);
    if (value) target.style.setProperty(name, value);
    else target.style.removeProperty(name);
  });
}

function slideRootFromSource(content) {
  const sourceDocument = new DOMParser().parseFromString(content, 'text/html');
  const root = sourceDocument.body.querySelector('section.slide');
  if (!root) throw new Error('The slide source does not contain a section.slide root.');
  return root;
}

function serializeSlide(root) {
  return `${root.outerHTML}\n`;
}

function selectedLabel(elements) {
  if (!elements.length) return 'No element selected';
  if (elements.length > 1) return `${elements.length} elements selected`;
  const element = elements[0];
  const shape = element.getAttribute('data-deck-shape');
  return shape ? `${shape} selected` : `${element.tagName.toLowerCase()} selected`;
}

export function VisualEditor({ deckId, iframeRef, enabled, disabled = false }) {
  const [documentVersion, setDocumentVersion] = useState(0);
  const [selected, setSelected] = useState([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [fill, setFill] = useState('#ffffff');
  const [textColor, setTextColor] = useState('#18202f');
  const [fontSize, setFontSize] = useState('24');
  const saveQueue = useRef(Promise.resolve());
  const currentSlideNumber = useRef(0);

  const frame = iframeRef.current;
  const doc = enabled ? frame?.contentDocument ?? null : null;
  const slide = enabled ? activeSlide(frame) : null;
  const candidates = useMemo(() => editableElements(slide), [slide, documentVersion]);

  const refreshSelection = useCallback((ids, retries = 10) => {
    const nextSlide = activeSlide(iframeRef.current);
    if (!nextSlide) {
      if (retries > 0) window.setTimeout(() => refreshSelection(ids, retries - 1), 100);
      else setSelected([]);
      return;
    }
    const next = ids.map((id) => findByDeckId(nextSlide, id)).filter(Boolean);
    if (next.length !== ids.length && retries > 0) {
      window.setTimeout(() => refreshSelection(ids, retries - 1), 100);
      return;
    }
    setSelected(next);
    setDocumentVersion((value) => value + 1);
  }, [iframeRef]);

  const currentSlideSource = useCallback(async () => {
    const deck = frameWindow(iframeRef.current)?.__deck;
    const slideNumber = deck?.current?.();
    if (!Number.isInteger(slideNumber) || slideNumber < 1) throw new Error('The active slide is unavailable.');
    const manifestResponse = await getDeckFile(deckId, 'deck.json');
    const manifest = JSON.parse(manifestResponse.content);
    const path = manifest.slides?.[slideNumber - 1];
    if (typeof path !== 'string' || !path.startsWith('slides/')) throw new Error('The active slide file is unavailable.');
    const sourceResponse = await getDeckFile(deckId, path);
    return { path, content: sourceResponse.content };
  }, [deckId, iframeRef]);

  const queueSourceEdit = useCallback((summary, edit, restoreIds = []) => {
    setBusy(true);
    setStatus(`${summary}…`);
    const task = saveQueue.current.then(async () => {
      const source = await currentSlideSource();
      const root = slideRootFromSource(source.content);
      await edit(root);
      await saveDeckFile(deckId, source.path, serializeSlide(root));
      setStatus(`${summary}.`);
      if (restoreIds.length) {
        window.setTimeout(() => refreshSelection(restoreIds), 250);
      } else {
        setSelected([]);
      }
    });
    saveQueue.current = task.catch(() => undefined);
    task.catch((error) => setStatus(error instanceof Error ? error.message : 'The visual edit failed.')).finally(() => setBusy(false));
    return task;
  }, [currentSlideSource, deckId, refreshSelection]);

  const persistElements = useCallback((elements, styleNames = POSITION_STYLE_NAMES) => {
    const liveSlide = activeSlide(iframeRef.current);
    if (!liveSlide || !elements.length) return Promise.resolve();
    const changes = elements.map((element) => ({
      descriptor: descriptorFor(element, liveSlide),
      live: element,
    }));
    return queueSourceEdit('Saved visual change', (root) => {
      changes.forEach(({ descriptor, live }) => {
        const sourceElement = findByDeckId(root, descriptor.id) ?? elementAtPath(root, descriptor.path);
        if (!sourceElement) throw new Error('The selected element changed before it could be saved.');
        sourceElement.setAttribute('data-deck-id', descriptor.id);
        copyInlineStyles(live, sourceElement, styleNames);
      });
    }, changes.map(({ descriptor }) => descriptor.id));
  }, [iframeRef, queueSourceEdit]);

  const persistText = useCallback((element, originalText) => {
    const liveSlide = activeSlide(iframeRef.current);
    if (!liveSlide) return;
    const descriptor = descriptorFor(element, liveSlide);
    const nextText = element.textContent ?? '';
    if (nextText === originalText) return;
    queueSourceEdit('Saved text change', (root) => {
      const sourceElement = findByDeckId(root, descriptor.id) ?? elementAtPath(root, descriptor.path);
      if (!sourceElement) throw new Error('The selected text changed before it could be saved.');
      sourceElement.setAttribute('data-deck-id', descriptor.id);
      sourceElement.textContent = nextText;
    }, [descriptor.id]);
  }, [iframeRef, queueSourceEdit]);

  const beginTextEdit = useCallback((element) => {
    if (element.matches(TEXT_EXCLUDED_SELECTOR) || element.childElementCount > 0) {
      setStatus('Select a text-only element to edit its text.');
      return;
    }
    const originalText = element.textContent ?? '';
    element.setAttribute('contenteditable', 'plaintext-only');
    element.setAttribute('spellcheck', 'true');
    element.focus();
    const selection = element.ownerDocument.getSelection();
    selection?.selectAllChildren(element);
    const finish = () => {
      element.removeEventListener('keydown', handleKeyDown);
      element.removeAttribute('contenteditable');
      element.removeAttribute('spellcheck');
      persistText(element, originalText);
    };
    const cancel = () => {
      element.removeEventListener('blur', finish);
      element.removeEventListener('keydown', handleKeyDown);
      element.textContent = originalText;
      element.removeAttribute('contenteditable');
      element.removeAttribute('spellcheck');
      element.blur();
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        element.blur();
      }
    };
    element.addEventListener('blur', finish, { once: true });
    element.addEventListener('keydown', handleKeyDown);
    setStatus('Editing text. Press Ctrl+Enter to save or Escape to cancel.');
  }, [persistText]);

  useEffect(() => {
    if (!enabled) {
      setSelected([]);
      setStatus('');
      return undefined;
    }
    const frameElement = iframeRef.current;
    const frameDocument = frameElement?.contentDocument;
    if (!frameDocument) return undefined;
    const blockDeckNavigation = (event) => {
      const currentSlide = activeSlide(frameElement);
      if (!currentSlide || !currentSlide.contains(event.target)) return;
      if (event.target.closest?.('[contenteditable]')) return;
      const target = editableTarget(event.target, currentSlide);
      if (!disabled) {
        setSelected((current) => {
          if (!target) return [];
          if (!event.shiftKey) return [target];
          return current.includes(target) ? current.filter((item) => item !== target) : [...current, target];
        });
      }
      event.preventDefault();
      event.stopPropagation();
    };
    const handleDoubleClick = (event) => {
      const currentSlide = activeSlide(frameElement);
      const target = editableTarget(event.target, currentSlide);
      if (!target || disabled) return;
      event.preventDefault();
      event.stopPropagation();
      setSelected([target]);
      beginTextEdit(target);
    };
    frameDocument.addEventListener('click', blockDeckNavigation, true);
    frameDocument.addEventListener('dblclick', handleDoubleClick, true);
    const interval = window.setInterval(() => {
      const next = frameWindow(frameElement)?.__deck?.current?.() ?? 0;
      if (next !== currentSlideNumber.current) {
        currentSlideNumber.current = next;
        setSelected([]);
        setDocumentVersion((value) => value + 1);
      }
    }, 250);
    return () => {
      window.clearInterval(interval);
      frameDocument.removeEventListener('click', blockDeckNavigation, true);
      frameDocument.removeEventListener('dblclick', handleDoubleClick, true);
    };
  }, [beginTextEdit, disabled, enabled, iframeRef]);

  useEffect(() => {
    if (selected.length !== 1) return;
    const style = selected[0].ownerDocument.defaultView?.getComputedStyle(selected[0]);
    if (!style) return;
    setFill(colorToHex(style.backgroundColor, '#ffffff'));
    setTextColor(colorToHex(style.color, '#18202f'));
    setFontSize(String(Math.round(Number.parseFloat(style.fontSize) || 24)));
  }, [selected]);

  const addShape = useCallback((kind) => {
    if (disabled) return;
    const id = crypto.randomUUID();
    queueSourceEdit(`Added ${kind}`, (root) => {
      const element = root.ownerDocument.createElement('div');
      element.setAttribute('data-deck-id', id);
      element.setAttribute('data-deck-shape', kind);
      Object.assign(element.style, {
        position: 'absolute',
        left: '440px',
        top: '280px',
        width: kind === 'line' ? '320px' : '240px',
        height: kind === 'line' ? '4px' : '120px',
        boxSizing: 'border-box',
        background: kind === 'line' ? '#18202f' : '#ffffff',
        border: kind === 'line' ? '0' : '2px solid #18202f',
        borderRadius: kind === 'ellipse' ? '50%' : kind === 'rounded rectangle' ? '20px' : '0',
        color: '#18202f',
        fontSize: '24px',
        display: kind === 'line' ? 'block' : 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        padding: kind === 'line' ? '0' : '16px',
        zIndex: '1',
      });
      if (kind !== 'line') element.textContent = kind === 'text box' ? 'Text' : 'Double-click to edit';
      root.appendChild(element);
    }, [id]);
  }, [disabled, queueSourceEdit]);

  const deleteSelected = useCallback(() => {
    if (disabled || !selected.length) return;
    const liveSlide = activeSlide(iframeRef.current);
    if (!liveSlide) return;
    const descriptors = selected.map((element) => descriptorFor(element, liveSlide));
    selected.forEach((element) => element.remove());
    queueSourceEdit('Deleted element', (root) => {
      const sourceElements = descriptors.map((descriptor) => findByDeckId(root, descriptor.id) ?? elementAtPath(root, descriptor.path)).filter(Boolean);
      sourceElements.forEach((sourceElement) => sourceElement.remove());
    });
  }, [disabled, iframeRef, queueSourceEdit, selected]);

  const duplicateSelected = useCallback(() => {
    if (disabled || selected.length !== 1) return;
    const liveSlide = activeSlide(iframeRef.current);
    if (!liveSlide) return;
    const descriptor = descriptorFor(selected[0], liveSlide);
    const duplicateId = crypto.randomUUID();
    queueSourceEdit('Duplicated element', (root) => {
      const sourceElement = findByDeckId(root, descriptor.id) ?? elementAtPath(root, descriptor.path);
      if (!sourceElement) throw new Error('The selected element could not be duplicated.');
      sourceElement.setAttribute('data-deck-id', descriptor.id);
      const clone = sourceElement.cloneNode(true);
      clone.setAttribute('data-deck-id', duplicateId);
      clone.style.left = roundPixel(numericStyle(sourceElement, 'left') + 24);
      clone.style.top = roundPixel(numericStyle(sourceElement, 'top') + 24);
      sourceElement.after(clone);
    }, [duplicateId]);
  }, [disabled, iframeRef, queueSourceEdit, selected]);

  const applyStyle = useCallback((styles, summary) => {
    if (disabled || !selected.length) return;
    selected.forEach((element) => Object.entries(styles).forEach(([name, value]) => element.style.setProperty(name, value)));
    persistElements(selected, Object.keys(styles)).catch(() => undefined);
    setStatus(summary);
  }, [disabled, persistElements, selected]);

  const changeLayer = useCallback((direction) => {
    if (selected.length !== 1) return;
    const element = selected[0];
    const siblings = Array.from(element.parentElement?.children ?? []);
    const values = siblings.map((item) => numericStyle(item, 'z-index')).filter(Number.isFinite);
    const next = direction > 0 ? Math.max(0, ...values) + 1 : Math.min(0, ...values) - 1;
    applyStyle({ 'z-index': String(next) }, direction > 0 ? 'Brought element forward.' : 'Sent element backward.');
  }, [applyStyle, selected]);

  const portal = enabled && doc && slide ? createPortal(
    <>
      <Selecto
        container={doc.body}
        dragContainer={slide}
        selectableTargets={candidates}
        selectByClick
        selectFromInside={false}
        preventDragFromInside
        continueSelect
        toggleContinueSelect="shift"
        hitRate={25}
        onDragStart={(event) => {
          if (disabled || event.inputEvent?.target?.closest?.('.moveable-control, [contenteditable]')) event.stop();
        }}
        onSelect={(event) => setSelected(event.selected.map((element) => editableTarget(element, slide)).filter(Boolean))}
      />
      {selected.length ? <Moveable
        target={selected.length === 1 ? selected[0] : selected}
        container={doc.body}
        rootContainer={doc.body}
        draggable={!disabled}
        resizable={!disabled}
        snappable
        snapCenter
        snapGap
        bounds={{ left: 0, top: 0, right: 1280, bottom: 720 }}
        elementGuidelines={candidates.filter((element) => !selected.includes(element))}
        onDrag={({ target, transform }) => {
          target.style.transform = transform;
        }}
        onDragEnd={({ target, isDrag }) => {
          if (!isDrag) return;
          makeAbsolute(target, slide);
          persistElements([target]).catch(() => undefined);
        }}
        onDragGroup={({ events }) => events.forEach(({ target, transform }) => {
          target.style.transform = transform;
        })}
        onDragGroupEnd={({ targets, isDrag }) => {
          if (!isDrag) return;
          targets.forEach((target) => makeAbsolute(target, slide));
          persistElements(targets).catch(() => undefined);
        }}
        onResize={({ target, width, height, drag }) => {
          target.style.width = roundPixel(width);
          target.style.height = roundPixel(height);
          target.style.transform = drag.transform;
        }}
        onResizeEnd={({ target, isDrag }) => {
          if (!isDrag) return;
          makeAbsolute(target, slide);
          persistElements([target]).catch(() => undefined);
        }}
        onResizeGroup={({ events }) => events.forEach(({ target, width, height, drag }) => {
          target.style.width = roundPixel(width);
          target.style.height = roundPixel(height);
          target.style.transform = drag.transform;
        })}
        onResizeGroupEnd={({ targets, isDrag }) => {
          if (!isDrag) return;
          targets.forEach((target) => makeAbsolute(target, slide));
          persistElements(targets).catch(() => undefined);
        }}
      /> : null}
    </>,
    doc.body,
  ) : null;

  return <>
    <div className="border-bottom bg-body p-2">
      <div className="d-flex flex-wrap align-items-center gap-2">
        <span className="badge text-bg-primary">Visual edit</span>
        <span className="small text-body-secondary">{selectedLabel(selected)}</span>
        <div className="vr" />
        <div className="btn-group btn-group-sm" role="group" aria-label="Add an element">
          <button className="btn btn-outline-secondary" type="button" disabled={disabled || busy} onClick={() => addShape('text box')}>Text</button>
          <button className="btn btn-outline-secondary" type="button" disabled={disabled || busy} onClick={() => addShape('rectangle')}>Rectangle</button>
          <button className="btn btn-outline-secondary" type="button" disabled={disabled || busy} onClick={() => addShape('rounded rectangle')}>Rounded</button>
          <button className="btn btn-outline-secondary" type="button" disabled={disabled || busy} onClick={() => addShape('ellipse')}>Ellipse</button>
          <button className="btn btn-outline-secondary" type="button" disabled={disabled || busy} onClick={() => addShape('line')}>Line</button>
        </div>
        <label className="small d-flex align-items-center gap-1">Fill
          <input className="form-control form-control-color form-control-sm" type="color" value={fill} disabled={disabled || !selected.length} onChange={(event) => {
            setFill(event.target.value);
            applyStyle({ 'background-color': event.target.value }, 'Changed fill.');
          }} />
        </label>
        <label className="small d-flex align-items-center gap-1">Text
          <input className="form-control form-control-color form-control-sm" type="color" value={textColor} disabled={disabled || !selected.length} onChange={(event) => {
            setTextColor(event.target.value);
            applyStyle({ color: event.target.value }, 'Changed text colour.');
          }} />
        </label>
        <label className="small d-flex align-items-center gap-1">Size
          <input className="form-control form-control-sm" type="number" min="8" max="160" step="1" value={fontSize} disabled={disabled || !selected.length} onChange={(event) => setFontSize(event.target.value)} onBlur={() => applyStyle({ 'font-size': `${Math.max(8, Number(fontSize) || 24)}px` }, 'Changed text size.')} />
        </label>
        <div className="btn-group btn-group-sm ms-auto" role="group" aria-label="Element actions">
          <button className="btn btn-outline-secondary" type="button" disabled={disabled || selected.length !== 1} onClick={() => changeLayer(1)}>Forward</button>
          <button className="btn btn-outline-secondary" type="button" disabled={disabled || selected.length !== 1} onClick={() => changeLayer(-1)}>Backward</button>
          <button className="btn btn-outline-secondary" type="button" disabled={disabled || selected.length !== 1 || busy} onClick={duplicateSelected}>Duplicate</button>
          <button className="btn btn-outline-danger" type="button" disabled={disabled || !selected.length || busy} onClick={deleteSelected}>Delete</button>
        </div>
      </div>
      <div className="small text-body-secondary mt-1" role="status">{status || 'Click an element to select it. Double-click a text element to edit it. Drag on empty space to select more than one element.'}</div>
    </div>
    {portal}
  </>;
}
