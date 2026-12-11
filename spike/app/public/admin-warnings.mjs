// The overview count and destination list share the same predicate.
export const ADMIN_WARNINGS = Object.freeze({
  'no-assets': { page: 'admin.works', path: '/admin/works', unit: 'eser', label: 'hiç dosya kaydı yok', matches: work => !(work.assets || []).length },
  'missing-storage': { page: 'admin.files', path: '/admin/files', unit: 'dosya', label: 'depolama anahtarı boş; dosya açılamaz', matches: asset => !asset.storage_key },
  'no-collection': { page: 'admin.works', path: '/admin/works', unit: 'eser', label: 'hiç koleksiyonda değil', matches: work => !(work.collection_ids || []).length },
  'empty-collection': { page: 'admin.collections', path: '/admin/collections', unit: 'koleksiyon', label: 'içinde eser yok', matches: collection => Number(collection.item_count || 0) === 0 },
});

export function warningForRoute(route) {
  const key = route?.query?.get('warning');
  const warning = Object.hasOwn(ADMIN_WARNINGS, key || '') ? ADMIN_WARNINGS[key] : null;
  return warning?.page === route?.name ? warning : null;
}

// Filters that live in the address (?format=…, ?tab=…, ?status=…), so a filtered list can be shared,
// reloaded, and walked with the browser's back and forward buttons. Unknown values are ignored.
export const ADMIN_FORMAT_FILTERS = Object.freeze({
  'admin.works': Object.freeze(['pdf', 'epub', 'missing']),
  'admin.files': Object.freeze(['pdf', 'epub', 'missing', 'restricted']),
});
export const ADMIN_USER_TABS = Object.freeze(['users', 'groups', 'grants']);

export function formatForRoute(route) {
  const value = route?.query?.get('format') || '';
  return (ADMIN_FORMAT_FILTERS[route?.name] || []).includes(value) ? value : '';
}

export function userTabForRoute(route) {
  const value = route?.query?.get('tab') || '';
  return ADMIN_USER_TABS.includes(value) ? value : 'users';
}

// Only the grants tab has a status filter, and only "active" is offered.
export function grantStatusForRoute(route) {
  return route?.name === 'admin.users' && userTabForRoute(route) === 'grants' && route?.query?.get('status') === 'active' ? 'active' : '';
}

// The collections list can be limited to active or archived ones; anything else means "all".
export function collectionStatusForRoute(route) {
  const value = route?.query?.get('status') || '';
  return route?.name === 'admin.collections' && (value === 'active' || value === 'archived') ? value : '';
}

// The settings page is split into tabs; the address keeps the open one.
export const ADMIN_SETTINGS_TABS = Object.freeze(['features', 'usage', 'changes']);
export function settingsTabForRoute(route) {
  const value = route?.query?.get('tab') || '';
  return ADMIN_SETTINGS_TABS.includes(value) ? value : 'features';
}

// Builds a destination from a base path and the filters worth keeping. Empty values are dropped.
export function adminUrl(path, params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}
