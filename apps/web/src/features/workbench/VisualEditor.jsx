// @ts-check
import { createPortal } from 'react-dom';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import Moveable from 'react-moveable';
import Selecto from 'react-selecto';
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CircleIcon,
  CopyIcon,
  ImagesSquareIcon,
  LineSegmentIcon,
  RectangleIcon,
  SquareIcon,
  TextTIcon,
  TrashIcon,
} from '@phosphor-icons/react';
import { checkpointVisualEdits, getDeckFile, saveDeckFile, uploadDeckAsset } from '../../api.js';

const ATOMIC_SELECTOR = 'deck-chart, deck-diagram, deck-icon, svg';
const TEXT_EXCLUDED_SELECTOR = 'img, svg, deck-chart, deck-diagram, deck-icon, video, audio';
const POSITION_STYLE_NAMES = ['position', 'left', 'top', 'width', 'height', 'margin', 'transform'];
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'svg']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'ogv', 'ogg']);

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

function computedZIndex(element) {
  const value = Number.parseInt(element.ownerDocument.defaultView?.getComputedStyle(element).zIndex ?? '', 10);
  return Number.isFinite(value) ? value : 0;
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
  if (!elements.length) return 'No selection';
  if (elements.length > 1) return `${elements.length} elements selected`;
  const element = elements[0];
  const shape = element.getAttribute('data-deck-shape');
  const name = shape || element.tagName.toLowerCase();
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} selected`;
}

function fontName(value) {
  return value.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '') || value;
}

function themeFontOptions(content) {
  const options = [];
  const seen = new Set();
  const add = (value) => {
    const normalized = value.trim().replace(/\s*!important\s*$/i, '');
    const label = fontName(normalized);
    const key = label.toLowerCase();
    if (!normalized || !label || seen.has(key)) return;
    seen.add(key);
    options.push({ label, value: normalized });
  };

  for (const match of content.matchAll(/--font-(?:heading|body)\s*:\s*([^;}]+)/gi)) add(match[1]);
  for (const match of content.matchAll(/@font-face\s*{([^}]*)}/gi)) {
    const family = match[1].match(/font-family\s*:\s*([^;}]+)/i)?.[1];
    if (family) add(family);
  }
  return options;
}

function textElements(elements) {
  return elements.filter((element) => !element.matches(TEXT_EXCLUDED_SELECTOR) && element.getAttribute('data-deck-shape') !== 'line' && Boolean(element.textContent?.trim()));
}

function mediaKind(file) {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  return null;
}

async function readMediaDimensions(file, kind) {
  const fallback = kind === 'video' ? { width: 480, height: 270 } : { width: 360, height: 240 };
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      let complete = false;
      const finish = (width, height) => {
        if (complete) return;
        complete = true;
        window.clearTimeout(timeout);
        resolve(width > 0 && height > 0 ? { width, height } : fallback);
      };
      const timeout = window.setTimeout(() => finish(fallback.width, fallback.height), 5000);
      if (kind === 'image') {
        const image = new Image();
        image.onload = () => finish(image.naturalWidth, image.naturalHeight);
        image.onerror = () => finish(fallback.width, fallback.height);
        image.src = url;
      } else {
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.onloadedmetadata = () => finish(video.videoWidth, video.videoHeight);
        video.onerror = () => finish(fallback.width, fallback.height);
        video.src = url;
      }
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function fittedMediaDimensions(dimensions) {
  const scale = Math.min(1, 480 / dimensions.width, 300 / dimensions.height);
  return {
    width: Math.max(1, Math.round(dimensions.width * scale)),
    height: Math.max(1, Math.round(dimensions.height * scale)),
  };
}

function ToolButton({ label, title, icon: ToolIcon, disabled, onClick }) {
  return <button className="visual-editor-tool" type="button" title={title} aria-label={title} disabled={disabled} onClick={onClick}>
    <ToolIcon size={22} weight="regular" aria-hidden="true" />
    <span>{label}</span>
  </button>;
}

function ActionButton({ label, icon: ActionIcon, danger = false, disabled, onClick }) {
  return <button className={`visual-editor-action${danger ? ' is-danger' : ''}`} type="button" title={label} aria-label={label} disabled={disabled} onClick={onClick}>
    <ActionIcon size={18} weight="regular" aria-hidden="true" />
  </button>;
}

export const VisualEditor = forwardRef(function VisualEditor({ deckId, iframeRef, enabled, disabled = false }, ref) {
  const [documentVersion, setDocumentVersion] = useState(0);
  const [selected, setSelected] = useState([]);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [fill, setFill] = useState('#ffffff');
  const [textColor, setTextColor] = useState('#18202f');
  const [fontSize, setFontSize] = useState('24');
  const [opacity, setOpacity] = useState('100');
  const [lineHeight, setLineHeight] = useState('1.2');
  const [textAlign, setTextAlign] = useState('left');
  const [verticalAlign, setVerticalAlign] = useState('top');
  const [outlineColor, setOutlineColor] = useState('#18202f');
  const [outlineWidth, setOutlineWidth] = useState('2');
  const [fontOptions, setFontOptions] = useState([]);
  const [fontFamily, setFontFamily] = useState('');
  const [, setHistoryVersion] = useState(0);
  const saveQueue = useRef(Promise.resolve());
  const currentSlideNumber = useRef(0);
  const undoStack = useRef([]);
  const redoStack = useRef([]);
  const pendingOperations = useRef(new Set());
  const mediaInput = useRef(null);

  const frame = iframeRef.current;
  const doc = enabled ? frame?.contentDocument ?? null : null;
  const slide = enabled ? activeSlide(frame) : null;
  const candidates = useMemo(() => editableElements(slide), [slide, documentVersion]);
  const selectedText = useMemo(() => textElements(selected), [selected]);

  useEffect(() => {
    let cancelled = false;
    getDeckFile(deckId, 'theme.css').then((response) => {
      if (!cancelled) setFontOptions(themeFontOptions(response.content));
    }).catch(() => {
      if (!cancelled) setFontOptions([]);
    });
    return () => { cancelled = true; };
  }, [deckId]);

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
      const nextContent = serializeSlide(root);
      await saveDeckFile(deckId, source.path, nextContent, { deferHistory: true });
      if (nextContent !== source.content) {
        undoStack.current.push({ path: source.path, before: source.content, after: nextContent });
        if (undoStack.current.length > 50) undoStack.current.shift();
        redoStack.current = [];
        setHistoryVersion((value) => value + 1);
      }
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
    if (selected.length !== 1) {
      setFontFamily('');
      return;
    }
    const element = selected[0];
    const style = element.ownerDocument.defaultView?.getComputedStyle(element);
    if (!style) return;
    setFill(colorToHex(style.backgroundColor, '#ffffff'));
    setTextColor(colorToHex(style.color, '#18202f'));
    setFontSize(String(Math.round(Number.parseFloat(style.fontSize) || 24)));
    const computedOpacity = Number.parseFloat(style.opacity);
    setOpacity(String(Math.round((Number.isFinite(computedOpacity) ? computedOpacity : 1) * 100)));
    const isLine = element.getAttribute('data-deck-shape') === 'line';
    setOutlineColor(colorToHex(isLine ? style.backgroundColor : style.borderTopColor, '#18202f'));
    setOutlineWidth(String(Math.round(Number.parseFloat(isLine ? style.height : style.borderTopWidth) || 0)));
    const currentFont = fontName(style.fontFamily).toLowerCase();
    setFontFamily(fontOptions.find((option) => fontName(option.value).toLowerCase() === currentFont)?.value ?? '');
    if (textElements([element]).length) {
      const computedFontSize = Number.parseFloat(style.fontSize) || 24;
      const computedLineHeight = Number.parseFloat(style.lineHeight);
      const ratio = Number.isFinite(computedLineHeight) ? computedLineHeight / computedFontSize : 1.2;
      setLineHeight(String(Math.round(ratio * 100) / 100));
      setTextAlign(['center', 'right'].includes(style.textAlign) ? style.textAlign : 'left');
      const verticalValue = style.flexDirection === 'column' ? style.justifyContent : style.alignItems;
      setVerticalAlign(verticalValue === 'center' ? 'center' : verticalValue === 'flex-end' || verticalValue === 'end' ? 'bottom' : 'top');
    }
  }, [fontOptions, selected]);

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

  const addMedia = useCallback(async (file) => {
    if (disabled || !file) return;
    const kind = mediaKind(file);
    if (!kind) {
      setStatus('Choose a PNG, JPEG, WebP, SVG, MP4, WebM, or Ogg file.');
      return;
    }
    setBusy(true);
    setStatus(`Uploading ${kind}…`);
    const operation = (async () => {
      const dimensions = fittedMediaDimensions(await readMediaDimensions(file, kind));
      const uploaded = await uploadDeckAsset(deckId, file, { deferHistory: true });
      const id = crypto.randomUUID();
      await queueSourceEdit(`Added ${kind}`, (root) => {
        const element = root.ownerDocument.createElement(kind === 'image' ? 'img' : 'video');
        element.setAttribute('data-deck-id', id);
        element.setAttribute('data-deck-media', kind);
        element.setAttribute('src', uploaded.path);
        element.setAttribute('draggable', 'false');
        if (kind === 'image') {
          element.setAttribute('alt', file.name.replace(/\.[^.]+$/, ''));
        } else {
          element.setAttribute('aria-label', file.name.replace(/\.[^.]+$/, ''));
          element.setAttribute('controls', '');
          element.setAttribute('playsinline', '');
          element.setAttribute('preload', 'metadata');
        }
        Object.assign(element.style, {
          position: 'absolute',
          left: `${Math.round((1280 - dimensions.width) / 2)}px`,
          top: `${Math.round((720 - dimensions.height) / 2)}px`,
          width: `${dimensions.width}px`,
          height: `${dimensions.height}px`,
          objectFit: 'contain',
          background: kind === 'video' ? '#000000' : 'transparent',
          margin: '0px',
          zIndex: '2',
        });
        root.appendChild(element);
      }, [id]);
    })();
    pendingOperations.current.add(operation);
    try {
      await operation;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'The media upload failed.');
    } finally {
      pendingOperations.current.delete(operation);
      setBusy(false);
    }
  }, [deckId, disabled, queueSourceEdit]);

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

  const applyTextStyle = useCallback((styles, summary) => {
    if (disabled || !selectedText.length) return;
    selectedText.forEach((element) => Object.entries(styles).forEach(([name, value]) => element.style.setProperty(name, value)));
    persistElements(selectedText, Object.keys(styles)).catch(() => undefined);
    setStatus(summary);
  }, [disabled, persistElements, selectedText]);

  const applyOpacity = useCallback((value) => {
    const percent = Math.max(0, Math.min(100, Number(value) || 0));
    setOpacity(String(percent));
    applyStyle({ opacity: String(percent / 100) }, 'Changed opacity.');
  }, [applyStyle]);

  const applyLineHeight = useCallback((value) => {
    const next = Math.max(0.5, Math.min(4, Number(value) || 1.2));
    setLineHeight(String(next));
    applyTextStyle({ 'line-height': String(next) }, 'Changed line height.');
  }, [applyTextStyle]);

  const applyVerticalAlign = useCallback((value) => {
    setVerticalAlign(value);
    const justifyContent = value === 'center' ? 'center' : value === 'bottom' ? 'flex-end' : 'flex-start';
    applyTextStyle({
      display: 'flex',
      'flex-direction': 'column',
      'justify-content': justifyContent,
      'align-items': 'stretch',
    }, `Moved text to the ${value}.`);
  }, [applyTextStyle]);

  const applyOutlineColor = useCallback((value) => {
    if (disabled || !selected.length) return;
    selected.forEach((element) => {
      const property = element.getAttribute('data-deck-shape') === 'line' ? 'background-color' : 'border-color';
      element.style.setProperty(property, value);
    });
    persistElements(selected, ['background-color', 'border-color']).catch(() => undefined);
    setStatus('Changed outline colour.');
  }, [disabled, persistElements, selected]);

  const applyOutlineWidth = useCallback((value) => {
    if (disabled || !selected.length) return;
    const width = Math.max(0, Math.min(40, Number(value) || 0));
    selected.forEach((element) => {
      if (element.getAttribute('data-deck-shape') === 'line') {
        element.style.height = `${Math.max(1, width)}px`;
      } else {
        element.style.borderWidth = `${width}px`;
        element.style.borderStyle = width > 0 ? 'solid' : 'none';
      }
    });
    persistElements(selected, ['height', 'border-width', 'border-style']).catch(() => undefined);
    setStatus('Changed outline width.');
  }, [disabled, persistElements, selected]);

  const applyFontFamily = useCallback((value) => {
    setFontFamily(value);
    if (disabled || !value || !selectedText.length) return;
    selectedText.forEach((element) => element.style.setProperty('font-family', value));
    persistElements(selectedText, ['font-family']).catch(() => undefined);
    setStatus(`Changed font to ${fontName(value)}.`);
  }, [disabled, persistElements, selectedText]);

  const restoreVisualHistory = useCallback((direction) => {
    if (disabled) return;
    const sourceStack = direction === 'undo' ? undoStack : redoStack;
    const targetStack = direction === 'undo' ? redoStack : undoStack;
    if (!sourceStack.current.length) return;
    const label = direction === 'undo' ? 'Undoing visual change' : 'Redoing visual change';
    setBusy(true);
    setStatus(`${label}…`);
    const task = saveQueue.current.then(async () => {
      const entry = sourceStack.current.at(-1);
      if (!entry) return;
      await saveDeckFile(deckId, entry.path, direction === 'undo' ? entry.before : entry.after, { deferHistory: true });
      sourceStack.current.pop();
      targetStack.current.push(entry);
      setSelected([]);
      setDocumentVersion((value) => value + 1);
      setHistoryVersion((value) => value + 1);
      setStatus(direction === 'undo' ? 'Undid visual change.' : 'Redid visual change.');
    });
    saveQueue.current = task.catch(() => undefined);
    task.catch((error) => setStatus(error instanceof Error ? error.message : 'The history change failed.')).finally(() => setBusy(false));
  }, [deckId, disabled]);

  useImperativeHandle(ref, () => ({
    async finish() {
      iframeRef.current?.contentDocument?.activeElement?.blur?.();
      await Promise.allSettled([...pendingOperations.current]);
      await saveQueue.current;
      return checkpointVisualEdits(deckId);
    },
  }), [deckId, iframeRef]);

  useEffect(() => {
    if (!enabled) return undefined;
    const handleHistoryKey = (event) => {
      if (!(event.ctrlKey || event.metaKey) || !['z', 'y'].includes(event.key.toLowerCase())) return;
      if (event.target?.closest?.('input, select, textarea, [contenteditable]')) return;
      event.preventDefault();
      restoreVisualHistory(event.key.toLowerCase() === 'y' || event.shiftKey ? 'redo' : 'undo');
    };
    const frameDocument = iframeRef.current?.contentDocument;
    window.addEventListener('keydown', handleHistoryKey);
    frameDocument?.addEventListener('keydown', handleHistoryKey);
    return () => {
      window.removeEventListener('keydown', handleHistoryKey);
      frameDocument?.removeEventListener('keydown', handleHistoryKey);
    };
  }, [enabled, iframeRef, restoreVisualHistory]);

  const changeLayer = useCallback((direction) => {
    if (selected.length !== 1) return;
    const element = selected[0];
    const siblings = Array.from(element.parentElement?.children ?? []);
    const values = siblings.map(computedZIndex);
    const next = direction > 0 ? Math.max(0, ...values) + 1 : 0;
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
    <div className="visual-editor-toolbar">
      <div className="visual-editor-ribbon">
        <div className="visual-editor-context">
          <span className="visual-editor-mode"><span className="visual-editor-mode-dot" />Visual editor</span>
          <span className="visual-editor-selection">{selectedLabel(selected)}</span>
        </div>

        <div className="visual-editor-separator" />

        <div className="visual-editor-section" role="group" aria-label="Add an element">
          <span className="visual-editor-section-label">Insert</span>
          <div className="visual-editor-tool-list">
            <input ref={mediaInput} type="file" hidden accept=".png,.jpg,.jpeg,.webp,.svg,.mp4,.webm,.ogv,.ogg,image/png,image/jpeg,image/webp,image/svg+xml,video/mp4,video/webm,video/ogg" onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) addMedia(file);
              event.target.value = '';
            }} />
            <ToolButton label="Text" title="Add text box" icon={TextTIcon} disabled={disabled || busy} onClick={() => addShape('text box')} />
            <ToolButton label="Box" title="Add rectangle" icon={SquareIcon} disabled={disabled || busy} onClick={() => addShape('rectangle')} />
            <ToolButton label="Round" title="Add rounded rectangle" icon={RectangleIcon} disabled={disabled || busy} onClick={() => addShape('rounded rectangle')} />
            <ToolButton label="Ellipse" title="Add ellipse" icon={CircleIcon} disabled={disabled || busy} onClick={() => addShape('ellipse')} />
            <ToolButton label="Line" title="Add line" icon={LineSegmentIcon} disabled={disabled || busy} onClick={() => addShape('line')} />
            <ToolButton label="Media" title="Upload image or video" icon={ImagesSquareIcon} disabled={disabled || busy} onClick={() => mediaInput.current?.click()} />
          </div>
        </div>

        <div className="visual-editor-separator" />

        <div className="visual-editor-section visual-editor-properties" role="group" aria-label="Element appearance">
          <span className="visual-editor-section-label">Appearance</span>
          <div className="visual-editor-property-list">
            <label className="visual-editor-field">
              <span>Fill</span>
              <input className="visual-editor-colour" type="color" value={fill} title="Fill colour" disabled={disabled || !selected.length} onChange={(event) => {
                setFill(event.target.value);
                applyStyle({ 'background-color': event.target.value }, 'Changed fill.');
              }} />
            </label>
            <label className="visual-editor-field">
              <span>Text</span>
              <input className="visual-editor-colour" type="color" value={textColor} title="Text colour" disabled={disabled || !selected.length} onChange={(event) => {
                setTextColor(event.target.value);
                applyStyle({ color: event.target.value }, 'Changed text colour.');
              }} />
            </label>
            <label className="visual-editor-field">
              <span>Outline</span>
              <input className="visual-editor-colour" type="color" value={outlineColor} title="Outline colour" disabled={disabled || !selected.length} onChange={(event) => {
                setOutlineColor(event.target.value);
                applyOutlineColor(event.target.value);
              }} />
            </label>
            <label className="visual-editor-field visual-editor-field-number">
              <span>Outline</span>
              <span className="visual-editor-number-wrap"><input type="number" min="0" max="40" step="1" value={outlineWidth} aria-label="Outline width" disabled={disabled || !selected.length} onChange={(event) => setOutlineWidth(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} onBlur={() => applyOutlineWidth(outlineWidth)} /><span>px</span></span>
            </label>
            <label className="visual-editor-field visual-editor-field-number">
              <span>Text size</span>
              <span className="visual-editor-number-wrap"><input type="number" min="8" max="160" step="1" value={fontSize} aria-label="Text size" disabled={disabled || !selectedText.length} onChange={(event) => setFontSize(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} onBlur={() => applyTextStyle({ 'font-size': `${Math.max(8, Number(fontSize) || 24)}px` }, 'Changed text size.')} /><span>px</span></span>
            </label>
            <label className="visual-editor-field visual-editor-field-number">
              <span>Opacity</span>
              <span className="visual-editor-number-wrap"><input type="number" min="0" max="100" step="1" value={opacity} aria-label="Opacity" disabled={disabled || !selected.length} onChange={(event) => setOpacity(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} onBlur={() => applyOpacity(opacity)} /><span>%</span></span>
            </label>
          </div>
        </div>

        <div className="visual-editor-separator" />

        <div className="visual-editor-section" role="group" aria-label="Text layout">
          <span className="visual-editor-section-label">Text layout</span>
          <div className="visual-editor-property-list">
            <label className="visual-editor-field visual-editor-field-number">
              <span>Line height</span>
              <span className="visual-editor-number-wrap"><input type="number" min="0.5" max="4" step="0.1" value={lineHeight} aria-label="Line height" disabled={disabled || !selectedText.length} onChange={(event) => setLineHeight(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} onBlur={() => applyLineHeight(lineHeight)} /><span>×</span></span>
            </label>
            <label className="visual-editor-field">
              <span>Align</span>
              <select className="form-select form-select-sm visual-editor-select" value={textAlign} aria-label="Text alignment" disabled={disabled || !selectedText.length} onChange={(event) => {
                setTextAlign(event.target.value);
                applyTextStyle({ 'text-align': event.target.value }, `Aligned text ${event.target.value}.`);
              }}>
                <option value="left">Left</option>
                <option value="center">Centre</option>
                <option value="right">Right</option>
              </select>
            </label>
            <label className="visual-editor-field">
              <span>Position</span>
              <select className="form-select form-select-sm visual-editor-select" value={verticalAlign} aria-label="Vertical text position" disabled={disabled || !selectedText.length} onChange={(event) => applyVerticalAlign(event.target.value)}>
                <option value="top">Top</option>
                <option value="center">Centre</option>
                <option value="bottom">Bottom</option>
              </select>
            </label>
          </div>
        </div>

        <div className="visual-editor-separator" />

        <div className="visual-editor-section visual-editor-actions" role="group" aria-label="Element actions">
          <span className="visual-editor-section-label">Arrange</span>
          <div className="visual-editor-action-list">
            <ActionButton label="Bring forward" icon={ArrowUpIcon} disabled={disabled || selected.length !== 1} onClick={() => changeLayer(1)} />
            <ActionButton label="Send backward" icon={ArrowDownIcon} disabled={disabled || selected.length !== 1} onClick={() => changeLayer(-1)} />
            <ActionButton label="Duplicate" icon={CopyIcon} disabled={disabled || selected.length !== 1 || busy} onClick={duplicateSelected} />
            <ActionButton label="Delete" icon={TrashIcon} danger disabled={disabled || !selected.length || busy} onClick={deleteSelected} />
          </div>
        </div>
      </div>
      <div className="visual-editor-status">
        <div className="visual-editor-status-message" role="status">
          <span className={`visual-editor-status-dot${busy ? ' is-busy' : ''}`} />
          <span>{status || 'Click an element to select it. Double-click text to edit it. Drag on empty space to select more than one element.'}</span>
        </div>
        <div className="visual-editor-session-tools">
          <label className="visual-editor-font-field">
            <span>Font</span>
            <select value={fontFamily} aria-label="Font family" disabled={disabled || busy || !selectedText.length || !fontOptions.length} onChange={(event) => applyFontFamily(event.target.value)}>
              <option value="">Theme font</option>
              {fontOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <span className="visual-editor-session-divider" />
          <button className="visual-editor-history-button" type="button" title="Undo visual change (Ctrl+Z)" aria-label="Undo visual change" disabled={disabled || busy || !undoStack.current.length} onClick={() => restoreVisualHistory('undo')}><ArrowCounterClockwiseIcon size={16} aria-hidden="true" /></button>
          <button className="visual-editor-history-button" type="button" title="Redo visual change (Ctrl+Shift+Z)" aria-label="Redo visual change" disabled={disabled || busy || !redoStack.current.length} onClick={() => restoreVisualHistory('redo')}><ArrowClockwiseIcon size={16} aria-hidden="true" /></button>
        </div>
      </div>
    </div>
    {portal}
  </>;
});
