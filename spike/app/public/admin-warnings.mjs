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
