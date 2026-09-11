/* Slide lifecycle adapter for the locally bundled AnimXYZ CSS. */
(() => {
  const modes = ['xyz-in', 'xyz-out', 'xyz-appear'];
  function prepare(slide) {
    slide.querySelectorAll('[xyz-nested]').forEach(node => node.classList.add('xyz-nested'));
    // Slides are animation roots, not staggered siblings of each other.
    if (!slide.style.getPropertyValue('--xyz-index')) slide.style.setProperty('--xyz-index', '0');
    if (!slide.style.getPropertyValue('--xyz-index-rev')) slide.style.setProperty('--xyz-index-rev', '0');
  }
  function clear(slide) {
    slide.classList.remove(...modes);
    slide.querySelectorAll('.xyz-in,.xyz-out,.xyz-appear').forEach(node => node.classList.remove(...modes));
  }
  function transition(from, to, done) {
    prepare(from); prepare(to);
    clear(from); clear(to);
    const previousZ = to.style.getPropertyValue('z-index');
    const previousPriority = to.style.getPropertyPriority('z-index');
    to.style.setProperty('z-index', '1');
    void to.offsetWidth;
    if (from.hasAttribute('xyz')) from.classList.add('xyz-out');
    if (to.hasAttribute('xyz')) to.classList.add('xyz-in');
    // CSS animation timings include inherited delays and nested stagger indices.
    // Keep the outgoing slide until the longest child animation is finished.
    const animations = [from, to].filter(slide => slide.hasAttribute('xyz')).flatMap(slide =>
      [slide, ...slide.querySelectorAll('.xyz-nested,.xyz-in-nested,.xyz-out-nested')].flatMap(node => node.getAnimations()));
    const duration = Math.min(10000, Math.max(0, ...animations.map(animation => {
      const end = Number(animation.effect?.getComputedTiming().endTime) || 0;
      return Number.isFinite(end) ? end : 10000;
    })));
    const timer = setTimeout(done, duration + 34);
    return () => {
      clearTimeout(timer);
      clear(from); clear(to);
      from.style.display = 'none';
      from.setAttribute('aria-hidden', 'true');
      if (previousZ) to.style.setProperty('z-index', previousZ, previousPriority);
      else to.style.removeProperty('z-index');
    };
  }
  window.DeckXyz = { prepare, clear, transition };
})();
