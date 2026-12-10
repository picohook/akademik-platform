// Runs inside a chapter iframe whose CSP allows only the nonce on this script.
// It forwards touch gestures to the reader; it never reads or changes chapter content.
(() => {
  if (window.__epubTouchBridge) return;
  window.__epubTouchBridge = true;
  let start = null;
  let pinching = false;
  let moved = false;
  let stickyTap = false;
  let lastTouchAt = 0;
  const span = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  const send = (phase, extra = {}) => parent.postMessage({ kind: 'epub-touch', phase, ...extra }, '*');
  // iOS can start a native page zoom before touchmove gets a chance to cancel; stop the gesture itself.
  for (const type of ['gesturestart', 'gesturechange']) {
    document.addEventListener(type, (event) => event.preventDefault(), { passive: false, capture: true });
  }

  document.addEventListener('touchstart', (event) => {
    lastTouchAt = Date.now();
    if (event.touches.length >= 2) {
      if (event.cancelable) event.preventDefault();
      pinching = true;
      start = null;
      moved = false;
      send('pinch-start', { span: span(event.touches) });
    } else if (event.touches.length === 1) {
      moved = false;
      try { stickyTap = Boolean(parent.document.querySelector('.sticky-placing')); } catch { stickyTap = false; }
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY, at: Date.now() };
    }
  }, { passive: false, capture: true });

  document.addEventListener('touchmove', (event) => {
    if (event.touches.length >= 2) {
      if (!pinching) return;
      if (event.cancelable) event.preventDefault();
      send('pinch-move', { span: span(event.touches) });
      return;
    }
    if (start && event.touches.length === 1) {
      const dx = event.touches[0].clientX - start.x;
      const dy = event.touches[0].clientY - start.y;
      if (Math.hypot(dx, dy) > 10) moved = true;
    }
  }, { passive: false, capture: true });

  const end = (event) => {
    if (pinching) {
      if (event.touches.length < 2) {
        pinching = false;
        send('pinch-end');
      }
      return;
    }
    if (!start || !event.changedTouches.length) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const elapsed = Date.now() - start.at;
    const wasMoved = moved;
    start = null;
    moved = false;
    if (elapsed < 1000 && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      send('swipe', { direction: dx < 0 ? 1 : -1 });
    } else if (elapsed < 550 && !wasMoved) {
      send('tap', { x: touch.clientX, y: touch.clientY });
    }
  };
  document.addEventListener('touchend', end, { passive: true, capture: true });
  document.addEventListener('touchcancel', end, { passive: true, capture: true });
  // Some WebKit versions turn a tap into a click without the touch pair above; the reader ignores
  // clicks unless sticky-note placement is active. While placing, stop the chapter link's default
  // so the tap opens the note editor instead of a new window.
  document.addEventListener('click', (event) => {
    let placing = stickyTap;
    try { placing = placing || Boolean(parent.document.querySelector('.sticky-placing')); } catch { /* same-origin parent */ }
    if (placing) {
      if (event.cancelable) event.preventDefault();
      event.stopImmediatePropagation();
    }
    stickyTap = false;
    if (pinching || !event.isTrusted) return;
    send('tap', { x: event.clientX, y: event.clientY });
  }, { passive: false, capture: true });
  let selectionTimer = null;
  document.addEventListener('selectionchange', () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      // A mouse selection on a touch laptop is handled by the engine's own selected event.
      if (Date.now() - lastTouchAt > 1500) return;
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && String(selection).trim()) send('selection');
    }, 500);
  }, { passive: true, capture: true });
})();
