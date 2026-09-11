/* Vue-style CSS phases for data-click. No author JavaScript is needed. */
(() => {
  const active = new Map();
  const phases = ['enter-from', 'enter-active', 'enter-to', 'leave-from', 'leave-active', 'leave-to'];
  const nameOf = node => /^[a-zA-Z][\w-]*$/.test(node.getAttribute('data-transition') || '') ? node.getAttribute('data-transition') : 'reveal';
  const clear = (node, name) => node.classList.remove(...phases.map(phase => `${name}-${phase}`));
  function settle(node, hidden, name = nameOf(node)) {
    const value = node.style.getPropertyValue('transition');
    const priority = node.style.getPropertyPriority('transition');
    node.style.setProperty('transition', 'none', 'important');
    clear(node, name);
    node.classList.toggle('click-hidden', hidden);
    node.dataset.revealState = hidden ? 'exited' : 'entered';
    void node.offsetWidth;
    if (value) node.style.setProperty('transition', value, priority);
    else node.style.removeProperty('transition');
  }
  const times = value => value.split(',').map(part => parseFloat(part) * (part.trim().endsWith('ms') ? 1 : 1000) || 0);
  function duration(node) {
    const style = getComputedStyle(node);
    const longest = (durations, delays, iterations = [1]) => Math.max(0, ...durations.map((time, i) => time * iterations[i % iterations.length] + delays[i % delays.length]));
    return Math.min(10000, Math.max(
      longest(times(style.transitionDuration), times(style.transitionDelay)),
      longest(times(style.animationDuration), times(style.animationDelay), style.animationIterationCount.split(',').map(n => n.trim() === 'infinite' ? 1 : Number(n) || 1)),
    ));
  }
  function apply(node, hidden, instant = false) {
    const previous = active.get(node);
    if (!instant && previous?.hidden === hidden) return;
    const wasHidden = node.classList.contains('click-hidden');
    if (previous) previous.finish();
    const name = nameOf(node);
    if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches || (!previous && wasHidden === hidden)) {
      settle(node, hidden, name);
      return;
    }
    const phase = hidden ? 'leave' : 'enter';
    let frame, timer;
    const finish = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      active.delete(node);
      settle(node, hidden, name);
    };
    active.set(node, { hidden, finish });
    clear(node, name);
    node.classList.add(`${name}-${phase}-from`, `${name}-${phase}-active`);
    node.classList.remove('click-hidden'); // Keep exits visible until they finish.
    node.dataset.revealState = hidden ? 'leaving' : 'entering';
    void node.offsetWidth;
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        node.classList.remove(`${name}-${phase}-from`);
        node.classList.add(`${name}-${phase}-to`);
        const wait = duration(node);
        if (wait) timer = setTimeout(finish, wait + 34);
        else finish();
      });
    });
  }
  window.DeckReveals = { apply, finishAll: () => { for (const record of [...active.values()]) record.finish(); } };
})();
