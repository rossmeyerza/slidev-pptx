/* Trusted live audience elements. Deck authors provide attributes or JSON only. */
(() => {
  'use strict';

  const TAG_TYPES = {
    'DECK-POLL': 'poll',
    'DECK-WORD-CLOUD': 'word-cloud',
    'DECK-QUIZ': 'quiz',
    'DECK-QA': 'qa',
  };
  const selector = 'deck-poll,deck-word-cloud,deck-quiz,deck-qa';
  const deckId = location.pathname.match(/^\/runtime\/([^/]+)/)?.[1];
  const manager = {
    access: null,
    socket: null,
    elements: new Set(),
    lastActiveId: undefined,
    starting: null,
    reconnectTimer: 0,
    registered: new Map(),
  };

  class AudienceElement extends HTMLElement {
    connectedCallback() {
      if (!this._source) this._source = this.textContent.trim();
      manager.elements.add(this);
      this.definition = parseDefinition(this);
      renderElement(this, null);
      refresh();
    }

    disconnectedCallback() {
      manager.elements.delete(this);
    }
  }

  for (const tag of Object.keys(TAG_TYPES).map((value) => value.toLowerCase())) {
    if (!customElements.get(tag)) customElements.define(tag, class extends AudienceElement {});
  }

  function parseDefinition(element) {
    const type = TAG_TYPES[element.tagName];
    let json = {};
    const stored = element.getAttribute('data-audience-definition');
    if (stored) {
      try { json = JSON.parse(stored); } catch { json = {}; }
    } else if (element._source?.startsWith('{')) {
      try { json = JSON.parse(element._source); } catch { return invalid(element, 'Audience element contains invalid JSON.'); }
    }
    const question = clean(element.getAttribute('question') || json.question, 240);
    const slide = element.closest('.slide');
    const peers = slide ? [...slide.querySelectorAll(selector)].filter((node) => TAG_TYPES[node.tagName] === type) : [];
    const generatedId = `slide-${Number(slide?.dataset.slideIndex || 0) + 1}-${type}-${Math.max(1, peers.indexOf(element) + 1)}`;
    const id = clean(element.getAttribute('interaction-id') || json.id || generatedId, 64).replace(/[^a-zA-Z0-9_-]/g, '-');
    const rawOptions = element.getAttribute('options');
    const options = rawOptions !== null
      ? rawOptions.split(',').map((value) => clean(value, 120)).filter(Boolean)
      : Array.isArray(json.options) ? json.options.map((value) => clean(value, 120)).filter(Boolean) : undefined;
    if (!question) return invalid(element, 'Audience element needs a question attribute.');
    const definition = { id, type, question };
    if (type === 'poll' || type === 'quiz') {
      if (!options || options.length < 2 || options.length > 12) return invalid(element, 'Audience poll and quiz elements need 2 to 12 options.');
      definition.options = options;
    }
    if (type === 'quiz') {
      const answer = element.getAttribute('answer') ?? json.answer ?? json.correctOption;
      const numeric = Number(answer);
      const correctOption = Number.isInteger(numeric) && String(answer).trim() !== ''
        ? numeric
        : options.findIndex((option) => option.toLocaleLowerCase() === clean(answer, 120).toLocaleLowerCase());
      if (correctOption < 0 || correctOption >= options.length) return invalid(element, 'A quiz needs an answer that matches an option, or a zero-based correctOption.');
      definition.correctOption = correctOption;
    }
    delete element.dataset.elementWarning;
    element.removeAttribute('title');
    element.setAttribute('data-audience-definition', JSON.stringify(definition));
    return definition;
  }

  function invalid(element, message) {
    element.dataset.elementWarning = message;
    element.title = message;
    return null;
  }

  function clean(value, max) {
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
  }

  function refresh() {
    manager.elements = new Set([...manager.elements].filter((element) => element.isConnected));
    for (const element of document.querySelectorAll(selector)) {
      manager.elements.add(element);
      if (!element.definition) element.definition = parseDefinition(element);
    }
    const active = document.querySelector(`.slide.is-active ${selector}`);
    if (!deckId) {
      manager.elements.forEach((element) => renderElement(element, null));
      return Promise.resolve();
    }
    if (!manager.elements.size) return Promise.resolve();
    return ensureConnection().then(() => {
      registerAll();
      const nextId = active?.definition?.id ?? null;
      if (manager.lastActiveId !== nextId) {
        manager.lastActiveId = nextId;
        send({ type: 'activate', interactionId: nextId });
      }
    }).catch((error) => {
      manager.elements.forEach((element) => renderElement(element, null, error.message));
    });
  }

  function ensureConnection() {
    if (manager.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (manager.starting) return manager.starting;
    manager.starting = (async () => {
      if (!manager.access) {
        const response = await fetch(`/api/decks/${encodeURIComponent(deckId)}/audience/session`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        if (!response.ok) throw new Error(response.status === 403 ? 'Live audience controls require deck edit access.' : 'Live audience service is unavailable.');
        manager.access = await response.json();
      }
      await openSocket();
    })().finally(() => { manager.starting = null; });
    return manager.starting;
  }

  function openSocket() {
    return new Promise((resolve, reject) => {
      const url = new URL('/api/audience/ws', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('code', manager.access.code);
      url.searchParams.set('role', 'presenter');
      url.searchParams.set('token', manager.access.presenterToken);
      const socket = new WebSocket(url);
      manager.socket = socket;
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error('Live audience connection timed out.'));
      }, 5000);
      const failed = () => { clearTimeout(timer); reject(new Error('Live audience connection failed.')); };
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        socket.removeEventListener('error', failed);
        manager.lastActiveId = undefined;
        manager.registered.clear();
        registerAll();
        resolve();
      }, { once: true });
      socket.addEventListener('error', failed, { once: true });
      socket.addEventListener('message', (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (payload.type === 'state') manager.elements.forEach((element) => renderElement(element, payload.state));
          else if (payload.type === 'error') manager.elements.forEach((element) => setNotice(element, payload.error, true));
        } catch { /* Ignore malformed platform messages. */ }
      });
      socket.addEventListener('close', () => {
        if (manager.socket === socket) manager.socket = null;
        clearTimeout(manager.reconnectTimer);
        manager.reconnectTimer = setTimeout(() => { if (document.querySelector(selector)) refresh(); }, 1500);
      });
    });
  }

  function registerAll() {
    manager.elements.forEach((element) => {
      if (!element.definition) return;
      const serialized = JSON.stringify(element.definition);
      if (manager.registered.get(element.definition.id) === serialized) return;
      manager.registered.set(element.definition.id, serialized);
      send({ type: 'register', definition: element.definition });
    });
    const active = document.querySelector(`.slide.is-active ${selector}`);
    const nextId = active?.definition?.id ?? null;
    manager.lastActiveId = nextId;
    send({ type: 'activate', interactionId: nextId });
  }

  function send(message) {
    if (manager.socket?.readyState === WebSocket.OPEN) manager.socket.send(JSON.stringify(message));
  }

  function renderElement(element, state, unavailable) {
    const definition = element.definition;
    element.replaceChildren();
    element.classList.add('deck-audience');
    if (!definition) {
      setNotice(element, element.dataset.elementWarning || 'Invalid audience interaction.', true);
      return;
    }
    const header = make('div', 'deck-audience-header');
    const heading = make('div', 'deck-audience-heading');
    heading.append(make('span', 'deck-audience-type', labelFor(definition.type)), make('h2', '', definition.question));
    header.append(heading);
    if (manager.access) {
      const join = make('div', 'deck-audience-join');
      const qr = document.createElement('img');
      qr.src = manager.access.qrUrl;
      qr.alt = '';
      const copy = make('div');
      copy.append(make('span', '', 'Join at'), make('strong', '', new URL(manager.access.joinUrl).host + '/join'), make('b', '', manager.access.code));
      join.append(qr, copy);
      header.append(join);
    }
    element.append(header);
    const isActive = state?.activeInteractionId === definition.id && state.active;
    const active = isActive ? state.active : null;
    if (unavailable) {
      setNotice(element, unavailable, true);
      renderStatic(element, definition);
      return;
    }
    if (!active) {
      renderStatic(element, definition);
      setNotice(element, deckId ? 'This interaction starts when the presenter opens this slide.' : 'Live responses are not available in this view.');
      return;
    }
    const meta = make('div', 'deck-audience-meta');
    meta.append(make('span', active.open ? 'is-open' : 'is-closed', active.open ? 'Responses open' : 'Responses closed'));
    meta.append(make('span', '', `${state.participantCount} joined · ${active.responseCount} responses`));
    element.append(meta);
    renderResults(element, active, true);
    renderControls(element, active);
  }

  function renderStatic(element, definition) {
    if (definition.options) {
      const list = make('div', 'deck-audience-options');
      definition.options.forEach((option, index) => {
        const item = make('div', 'deck-audience-option');
        item.append(make('span', '', String.fromCharCode(65 + index)), make('strong', '', option));
        list.append(item);
      });
      element.append(list);
    } else if (definition.type === 'word-cloud') {
      element.append(make('div', 'deck-audience-placeholder', 'Audience words appear here live.'));
    } else {
      element.append(make('div', 'deck-audience-placeholder', 'Audience questions appear here live.'));
    }
  }

  function renderResults(element, active, presenter) {
    const definition = active.definition;
    if (active.counts) {
      const list = make('div', 'deck-audience-results');
      const max = Math.max(1, ...active.counts);
      active.counts.forEach((count, index) => {
        const row = make('div', 'deck-audience-result');
        row.append(make('span', 'deck-audience-result-label', definition.options[index]));
        const track = make('span', 'deck-audience-track');
        const fill = make('span', 'deck-audience-fill');
        fill.style.width = `${count / max * 100}%`;
        track.append(fill);
        row.append(track, make('strong', '', String(count)));
        if (definition.type === 'quiz' && active.revealAnswer && definition.correctOption === index) row.classList.add('is-correct');
        list.append(row);
      });
      element.append(list);
    } else if (active.words) {
      const cloud = make('div', 'deck-audience-cloud');
      const max = Math.max(1, ...active.words.map((word) => word.count));
      active.words.forEach((word) => {
        const item = make('span', '', word.text);
        item.style.fontSize = `${28 + word.count / max * 38}px`;
        item.style.opacity = String(0.65 + word.count / max * 0.35);
        cloud.append(item);
      });
      if (!active.words.length) cloud.append(make('span', 'deck-audience-empty', 'Waiting for responses…'));
      element.append(cloud);
    } else if (active.questions) {
      const questions = make('div', 'deck-audience-questions');
      active.questions.slice(0, 6).forEach((question) => {
        const row = make('div', `deck-audience-question${question.answered ? ' is-answered' : ''}`);
        row.append(make('strong', '', `▲ ${question.votes}`), make('span', '', question.text));
        if (presenter) {
          const actions = make('span', 'deck-audience-question-actions');
          actions.append(controlButton(question.answered ? 'Reopen' : 'Answered', () => send({ type: 'control', action: 'answer-question', questionId: question.id, value: !question.answered })));
          actions.append(controlButton('Hide', () => send({ type: 'control', action: 'hide-question', questionId: question.id })));
          row.append(actions);
        }
        questions.append(row);
      });
      if (!active.questions.length) questions.append(make('div', 'deck-audience-empty', 'Waiting for questions…'));
      element.append(questions);
    }
  }

  function renderControls(element, active) {
    const controls = make('div', 'deck-audience-controls');
    controls.append(controlButton(active.open ? 'Close responses' : 'Open responses', () => send({ type: 'control', action: 'set-open', value: !active.open })));
    if (active.definition.type !== 'qa') controls.append(controlButton(active.showResults ? 'Hide audience results' : 'Show audience results', () => send({ type: 'control', action: 'show-results', value: !active.showResults })));
    if (active.definition.type === 'quiz') controls.append(controlButton(active.revealAnswer ? 'Hide answer' : 'Reveal answer', () => send({ type: 'control', action: 'reveal-answer', value: !active.revealAnswer })));
    controls.append(controlButton('Reset', () => { if (confirm('Reset all responses for this interaction?')) send({ type: 'control', action: 'reset' }); }, 'is-danger'));
    element.append(controls);
  }

  function controlButton(label, action, className = '') {
    const button = make('button', className, label);
    button.type = 'button';
    button.addEventListener('click', (event) => { event.stopPropagation(); action(); });
    return button;
  }

  function setNotice(element, text, error = false) {
    element.querySelector(':scope > .deck-audience-notice')?.remove();
    const notice = make('div', `deck-audience-notice${error ? ' is-error' : ''}`, text);
    element.append(notice);
  }

  function labelFor(type) {
    return { poll: 'Live poll', 'word-cloud': 'Word cloud', quiz: 'Live quiz', qa: 'Audience Q&A' }[type];
  }

  function make(tag, className = '', text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  window.DeckAudience = { refresh, ready: refresh };
})();
