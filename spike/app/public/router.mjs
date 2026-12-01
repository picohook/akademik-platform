// Addresses for the two full-page areas (the reader workspace and the admin panel).
//
// The app used to live at one address and open everything in dialogs. Each area now has a
// real path, so the browser's back/forward buttons, a reload, a bookmark and a shared link
// all land on the same screen. The server answers these paths with index.html; see
// APP_PATHS in server.mjs and the fallback in the request handler.
//
// No framework: a table, `history.pushState`, and one `popstate` listener.

export const APP_PATHS = Object.freeze([
  { name: 'library', pattern: '/', area: 'workspace' },
  { name: 'favorites', pattern: '/favorites', area: 'workspace' },
  { name: 'history', pattern: '/history', area: 'workspace' },
  { name: 'notes', pattern: '/notes', area: 'workspace' },
  { name: 'documents', pattern: '/documents', area: 'workspace' },
  { name: 'admin.overview', pattern: '/admin', area: 'admin' },
  { name: 'admin.works', pattern: '/admin/works', area: 'admin' },
  // `/admin/works/new` must come before `/admin/works/:id`, or "new" is read as an id.
  { name: 'admin.workNew', pattern: '/admin/works/new', area: 'admin' },
  { name: 'admin.work', pattern: '/admin/works/:id', area: 'admin' },
  { name: 'admin.collections', pattern: '/admin/collections', area: 'admin' },
  { name: 'admin.collection', pattern: '/admin/collections/:id', area: 'admin' },
  { name: 'admin.files', pattern: '/admin/files', area: 'admin' },
  { name: 'admin.users', pattern: '/admin/users', area: 'admin' },
  { name: 'admin.user', pattern: '/admin/users/:id', area: 'admin' },
  { name: 'admin.settings', pattern: '/admin/settings', area: 'admin' },
  { name: 'admin.system', pattern: '/admin/system', area: 'admin' },
  { name: 'admin.audit', pattern: '/admin/audit', area: 'admin' },
]);

const COMPILED = APP_PATHS.map((route) => ({
  ...route,
  keys: (route.pattern.match(/:[^/]+/g) || []).map((part) => part.slice(1)),
  regex: new RegExp(
    `^${route.pattern.replace(/\/$/, '').replace(/:[^/]+/g, '([^/]+)').replace(/\//g, '\\/') || '/'}$`,
  ),
}));

function normalize(pathname) {
  const value = String(pathname || '/');
  if (value.length > 1 && value.endsWith('/')) return value.replace(/\/+$/, '');
  return value;
}

// `/admin/works/<uuid>` -> { name: 'admin.work', area: 'admin', params: { id } }
export function parseRoute(pathname, search = '') {
  const path = normalize(pathname);
  for (const route of COMPILED) {
    const match = path === '/' ? route.pattern === '/' : route.pattern !== '/' && route.regex.test(path);
    if (!match) continue;
    const values = route.pattern === '/' ? [] : route.regex.exec(path).slice(1);
    const params = {};
    route.keys.forEach((key, index) => { params[key] = decodeURIComponent(values[index] || ''); });
    return {
      name: route.name,
      area: route.area,
      pattern: route.pattern,
      params,
      path,
      query: new URLSearchParams(search),
    };
  }
  return { name: 'not-found', area: 'workspace', pattern: '', params: {}, path, query: new URLSearchParams(search) };
}

// The name is part of the route table, so a typo fails in tests rather than in production.
export function routePath(name, params = {}) {
  const route = APP_PATHS.find((item) => item.name === name);
  if (!route) throw new Error(`unknown route: ${name}`);
  return route.pattern
    .split('/')
    .map((segment) => (segment.startsWith(':') ? encodeURIComponent(String(params[segment.slice(1)] ?? '')) : segment))
    .join('/') || '/';
}

export function isAppPath(pathname) {
  return parseRoute(pathname).name !== 'not-found';
}

export function isAdminPath(pathname) {
  return parseRoute(pathname).area === 'admin';
}

// One UI listener for both areas. `onRoute` is called on first load, on push/replace and on
// popstate; the handler decides what to render. Internal links opt in with data-link, so
// unrelated anchors (vendored PDF links, external addresses) keep native behaviour.
export function startRouter(onRoute) {
  let started = false;

  const current = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

  function emit({ restoreScroll = false } = {}) {
    const route = parseRoute(window.location.pathname, window.location.search);
    onRoute(route, { restoreScroll });
  }

  function go(href, { replace = false, restoreScroll = false } = {}) {
    const url = new URL(href, window.location.origin);
    if (url.origin !== window.location.origin) {
      window.location.assign(url.href);
      return;
    }
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (next === current()) {
      emit({ restoreScroll });
      return;
    }
    // The state carries the scroll offset of the page being left, so "back" from a book
    // returns to the same row instead of the top of the list.
    const state = { ...(window.history.state || {}), scroll: window.scrollY };
    window.history.replaceState(state, '');
    if (replace) window.history.replaceState({}, '', next);
    else window.history.pushState({}, '', next);
    emit();
  }

  function onClick(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target.closest('a[data-link]');
    if (!anchor) return;
    const url = new URL(anchor.href, window.location.origin);
    if (url.origin !== window.location.origin || !isAppPath(url.pathname)) return;
    event.preventDefault();
    go(`${url.pathname}${url.search}${url.hash}`);
  }

  function onPop(event) {
    emit({ restoreScroll: true });
    // popstate fires after the entry is restored; the saved offset belongs to this entry.
    const saved = Number(event.state?.scroll || 0);
    if (Number.isFinite(saved) && saved > 0) {
      window.requestAnimationFrame(() => window.scrollTo({ top: saved }));
    }
  }

  if (!started) {
    started = true;
    document.addEventListener('click', onClick);
    window.addEventListener('popstate', onPop);
  }
  // The first render is deferred by one microtask: `startRouter()` returns the navigation
  // handle synchronously, and the route handler may need it (a reader opening /admin is
  // redirected from inside the first render).
  queueMicrotask(() => emit());
  return { go, refresh: emit };
}
