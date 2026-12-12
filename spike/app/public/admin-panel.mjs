// The admin panel: a full-page area with its own sidebar and addresses.
//
// It replaces the two admin dialogs (AI settings / collections and access) with routed
// pages, so a reload, a bookmark and the back button all work, and a narrow screen can
// still show a table. Everything here reads and writes the existing authenticated admin
// routes; nothing is simulated. Where the deployment exposes no data (for example a backup
// timestamp), the page says so instead of inventing a value.
import { t, tn, getLang } from '/i18n.mjs?v=37';
import { grantMatchesBook, grantState } from '/access-rules.mjs';
import { el } from '/ui.mjs';
import { createUserViews } from '/admin-users.mjs';
import { ADMIN_WARNINGS, warningForRoute, formatForRoute, userTabForRoute, grantStatusForRoute, collectionStatusForRoute, settingsTabForRoute, adminUrl } from '/admin-warnings.mjs';

const SECTIONS = [
  {
    label: 'İçerik',
    items: [
      { name: 'admin.overview', path: '/admin', label: 'Genel bakış', icon: 'grid' },
      { name: 'admin.works', path: '/admin/works', label: 'Eserler', icon: 'book' },
      { name: 'admin.workNew', path: '/admin/works/new', label: 'Eser ekle', icon: 'plus' },
      { name: 'admin.collections', path: '/admin/collections', label: 'Koleksiyonlar', icon: 'layers' },
      { name: 'admin.files', path: '/admin/files', label: 'Dosyalar ve formatlar', icon: 'file' },
    ],
  },
  {
    label: 'Erişim',
    items: [
      { name: 'admin.users', path: '/admin/users', label: 'Kullanıcılar, gruplar ve erişim', icon: 'users' },
      { name: 'admin.settings', path: '/admin/settings', label: 'Özellik ayarları', icon: 'sliders' },
    ],
  },
  {
    label: 'Sistem',
    items: [
      { name: 'admin.system', path: '/admin/system', label: 'Sistem ve yedek', icon: 'server' },
      { name: 'admin.audit', path: '/admin/audit', label: 'İşlem geçmişi', icon: 'clock' },
    ],
  },
];

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  book: '<path d="M12 6.5C9.5 4.8 6.5 4.6 4 5.4v14c2.5-.8 5.5-.6 8 1.1 2.5-1.7 5.5-1.9 8-1.1v-14c-2.5-.8-5.5-.6-8 1.1Zm0 0v14"/>',
  layers: '<path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Zm9 9-9 4.5L3 12m18 4.5-9 4.5-9-4.5"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Zm0 0v5h5"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.2 2.7-5.2 6-5.2s6 2 6 5.2M17 6.2a3 3 0 0 1 0 5.8M18 14.6c1.9.6 3 2.1 3 4.1"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  server: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M12 16V4m-5 5 5-5 5 5M4 20h16"/>',
  back: '<path d="M19 12H5m6 6-6-6 6-6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
};

function icon(name) {
  const body = ICONS[name] || ICONS.grid;
  return `<svg class="adm-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(getLang() === 'en' ? 'en-GB' : 'tr-TR', { dateStyle: 'short', timeStyle: 'short' });
}

const ROLE_LABELS = {
  admin: ['Yönetici', 'Administrator'],
  librarian: ['Kütüphaneci', 'Librarian'],
  publisher: ['Yayıncı', 'Publisher'],
  reader: ['Okuyucu', 'Reader'],
};
const roleLabel = (role) => (ROLE_LABELS[role] || [role, role])[getLang() === 'en' ? 1 : 0];

// The upload page offers exactly these three; the server accepts the same set and falls
// back to monograph for anything else.
const CONTENT_TYPES = {
  monograph: ['Kitap', 'Book'],
  article: ['Makale', 'Article'],
  thesis: ['Tez', 'Thesis'],
};
const contentTypeLabel = (value) => (CONTENT_TYPES[value] || [value, value])[getLang() === 'en' ? 1 : 0];

const VISIBILITY = {
  public: ['Herkese açık', 'Public'],
  tenant: ['Kuruma açık', 'Institution'],
  private: ['Özel', 'Private'],
};
const visibilityLabel = (value) => (VISIBILITY[value] || [value, value])[getLang() === 'en' ? 1 : 0];

const ACCESS_STATUS = {
  open: ['İçerik erişimi açık', 'Content open'],
  restricted: ['İçerik kısıtlı', 'Content restricted'],
  embargoed: ['Ambargo', 'Embargoed'],
};
const accessLabel = (value) => (ACCESS_STATUS[value] || [value, value])[getLang() === 'en' ? 1 : 0];

const GRANT_STATE = {
  active: ['Aktif', 'Active'],
  pending: ['Bekliyor', 'Pending'],
  expired: ['Süresi doldu', 'Expired'],
  revoked: ['İptal edildi', 'Revoked'],
  not_started: ['Henüz başlamadı', 'Not started'],
  ended: ['Sonra erdi', 'Ended'],
};
const grantStateLabel = (value) => (GRANT_STATE[value] || [value, value])[getLang() === 'en' ? 1 : 0];

const ACTION_LABELS = {
  'user.create': ['Kullanıcı eklendi', 'User added'],
  'user.update': ['Kullanıcı güncellendi', 'User updated'],
  'user.password_reset': ['Parola sıfırlandı', 'Password reset'],
  'user.disable': ['Kullanıcı girişi kapatıldı', 'User sign-in closed'],
  'book.view': ['Kitap görüntülendi', 'Book viewed'],
  'book.download': ['Kitap indirildi', 'Book downloaded'],
  'work.update': ['Künye güncellendi', 'Record updated'],
  'catalog.work.update': ['Ortak katalog kaydı güncellendi', 'Shared catalogue record updated'],
  'work.cover.update': ['Kapak güncellendi', 'Cover updated'],
  'work.cover.remove': ['Kapak kaldırıldı', 'Cover removed'],
  'collection.create': ['Koleksiyon oluşturuldu', 'Collection created'],
  'collection.update': ['Koleksiyon güncellendi', 'Collection updated'],
  'collection.item.add': ['Eser koleksiyona eklendi', 'Work added to collection'],
  'collection.item.remove': ['Eser koleksiyondan çıkarıldı', 'Work removed from collection'],
  'collection.archive': ['Koleksiyon arşivlendi', 'Collection archived'],
  'collection.unarchive': ['Koleksiyon arşivden çıkarıldı', 'Collection unarchived'],
  'collection.delete': ['Koleksiyon kalıcı olarak silindi', 'Collection permanently deleted'],
  'local_documents.settings.update': ['Belgelerim ayarı değişti', 'Local documents setting changed'],
  'ai.settings.update': ['Yapay zekâ ayarı değişti', 'AI setting changed'],
  'translation.settings.update': ['Çeviri ayarı değişti', 'Translation setting changed'],
};
// Reading events (a book opened or downloaded) are far more frequent than admin changes, so the
// default view hides them; "Tüm kayıtlar" brings them back.
const READ_ACTIONS = new Set(['book.view', 'book.download']);
const actionLabel = (value) => {
  const label = ACTION_LABELS[value];
  if (label) return label[getLang() === 'en' ? 1 : 0];
  if (value?.startsWith('grant.')) return t('Erişim tanımı işlemi') + ` (${value.slice(6)})`;
  return value || '—';
};

const REASONS = {
  OK: ['Açılabilir', 'Openable'],
  NO_ACTIVE_GRANT: ['Aktif erişim tanımı yok', 'No active access rule'],
  NO_MATCHING_GRANT: ['Bu eser için eşleşen erişim tanımı yok', 'No access rule matches this work'],
  GRANT_NOT_ACTIVE: ['Eşleşen erişim tanımı aktif değil', 'Matching access rule is not active'],
  NEVER_SIGNED_IN: ['Kullanıcı bu kurumda hiç oturum açmamış', 'User has never signed in to this tenant'],
  ACCOUNT_DISABLED: ['Hesap devre dışı', 'Account disabled'],
  MEMBERSHIP_REVOKED: ['Üyelik iptal edilmiş', 'Membership revoked'],
  TENANT_INACTIVE: ['Kurum aktif değil', 'Tenant inactive'],
  WORK_NOT_FOUND: ['Eser bulunamadı', 'Work not found'],
  LEASE_EXPIRED_GRANT_STILL_OPEN: ['Abonelik süresi dolmuş görünüyor', 'The subscription lease looks expired'],
};
// One plain sentence on what to do about each reason.
const REASON_HELP = {
  NO_ACTIVE_GRANT: 'Kullanıcıya veya bağlı olduğu gruba aktif bir erişim tanımı verin.',
  NO_MATCHING_GRANT: 'Mevcut erişim tanımları bu eseri kapsamıyor; eseri, koleksiyonunu veya yayıncısını kapsayan bir tanım ekleyin.',
  GRANT_NOT_ACTIVE: 'Kapsayan erişim tanımının başlangıç ve bitiş tarihlerini kontrol edin.',
  NEVER_SIGNED_IN: 'Kullanıcı henüz giriş yapmadı; erişim tanımı olsa da ilk girişten sonra kullanabilir.',
  ACCOUNT_DISABLED: 'Kullanıcıyı Kullanıcılar sayfasından yeniden etkinleştirin.',
  MEMBERSHIP_REVOKED: 'Kullanıcının bu kurumdaki üyeliği yeniden açılmalı.',
  LEASE_EXPIRED_GRANT_STILL_OPEN: 'Abonelik süresi dolmuş görünüyor; yenilendiğini doğrulayın.',
};
const reasonLabel = (code) => (REASONS[code] || [code, code])[getLang() === 'en' ? 1 : 0];

function badgesFor(work) {
  const formats = (work.assets || []).map((asset) => String(asset.format).toLowerCase());
  if (!formats.length) return [el('span', { class: 'adm-badge muted', text: t('Dosya yok') })];
  return [...new Set(formats)].map((format) => el('span', { class: `adm-badge ${format}`, text: format.toUpperCase() }));
}

export function createAdminPanel({ toast, onSettingsChanged, navigate = () => {} } = {}) {
  const root = document.getElementById('adminShell');
  const content = document.getElementById('adminContent');
  const breadcrumb = document.getElementById('adminBreadcrumb');
  const tenantLine = document.getElementById('adminTenant');
  const roleLine = document.getElementById('adminRole');
  const refreshButton = document.getElementById('adminRefresh');

  const state = {
    route: null,
    lastKey: '',
    data: null,
    grants: null,
    loading: false,
    error: null,
    query: '',
    format: '',
    section: 'record',
    settings: null,
    settingsError: null,
    aiError: null,
    translation: null,
    translationError: null,
    localDocs: null,
    localDocsError: null,
    activity: null,
    activityLoading: false,
    auditEvents: null,
    auditError: null,
    auditLoading: false,
    auditFilters: { from: '', to: '', actorId: '', action: 'changes' },
    auditCursor: null,
    auditNextCursor: null,
    auditCursorStack: [],
    system: null,
    systemLoading: false,
    diagnosis: null,
    draft: {},
    selected: new Set(),
    perm: null,
    formDirty: false,
  };

  function formDirty() { state.formDirty = true; }
  function clearDirty() { state.formDirty = false; }
  // Any edit inside an admin form is an unsaved change; filters live outside forms.
  content.addEventListener('input', (event) => { if (event.target.closest('form')) formDirty(); });
  content.addEventListener('change', (event) => { if (event.target.closest('form')) formDirty(); });

  // A page with an edited, unsaved form asks before it is left. The capture listener runs
  // before the router's own click handler, so "stay" really stays.
  document.addEventListener('click', (event) => {
    if (!state.formDirty || !state.route) return;
    const link = event.target.closest('a[data-link]');
    if (!link) return;
    const url = new URL(link.href, window.location.origin);
    if (`${url.pathname}${url.search}` === state.routeUrl) return;
    if (window.confirm(t('Kaydedilmemiş değişiklikler var. Bu sayfadan ayrılınsın mı?'))) {
      state.formDirty = false;
    } else {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  // The browser's own back/forward buttons cannot be cancelled, but their popstate can be
  // stopped before the router renders the other page. Put the form's entry back, then ask;
  // "stay" leaves the DOM untouched (same form, same values), "leave" navigates for real.
  window.addEventListener('popstate', (event) => {
    if (!state.formDirty || !state.route || !state.routeUrl) return;
    const target = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (target === state.routeUrl) return;
    event.stopImmediatePropagation();
    window.history.pushState(window.history.state, '', state.routeUrl);
    if (!window.confirm(t('Kaydedilmemiş değişiklikler var. Bu sayfadan ayrılınsın mı?'))) return;
    state.formDirty = false;
    navigate(target);
  });
  window.addEventListener('beforeunload', (event) => {
    // Temporary passwords are shown once; closing the tab would lose them.
    if (!state.formDirty && !(state.route && userViews.hasPasswords())) return;
    event.preventDefault();
    event.returnValue = '';
  });

  async function api(path, options = {}) {
    const response = await fetch(path, { cache: 'no-store', ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body.error || t('İşlem tamamlanamadı'));
      error.status = response.status;
      throw error;
    }
    return body;
  }

  // Tabs, filter chips and the format select change the address without a link click, so the leave guard
  // for links never sees them. They ask the same question before they navigate away from an edited form.
  function goTo(url, restore) {
    if (state.formDirty) {
      if (!window.confirm(t('Kaydedilmemiş değişiklikler var. Bu sayfadan ayrılınsın mı?'))) { restore?.(); return false; }
      state.formDirty = false;
    }
    navigate(url);
    return true;
  }

  function setChrome(route) {
    const item = SECTIONS.flatMap((group) => group.items).find((entry) => entry.name === route.name) || null;
    const crumbs = [el('a', { href: '/admin', 'data-link': true, class: 'adm-crumb', text: t('Yönetim') })];
    if (route.name === 'admin.overview') crumbs.push(el('span', { class: 'adm-crumb-sep', text: '/' }), el('span', { class: 'adm-crumb-current', text: t('Genel bakış') }));
    else if (route.name === 'admin.workNew') crumbs.push(el('span', { class: 'adm-crumb-sep', text: '/' }), el('a', { href: '/admin/works', 'data-link': true, class: 'adm-crumb', text: t('Eserler') }), el('span', { class: 'adm-crumb-sep', text: '/' }), el('span', { class: 'adm-crumb-current', text: t('Eser ekle') }));
    else if (route.name === 'admin.work') crumbs.push(el('span', { class: 'adm-crumb-sep', text: '/' }), el('a', { href: '/admin/works', 'data-link': true, class: 'adm-crumb', text: t('Eserler') }), el('span', { class: 'adm-crumb-sep', text: '/' }), el('span', { class: 'adm-crumb-current', text: t('Eser ayrıntısı') }));
    else if (route.name === 'admin.collection') crumbs.push(el('span', { class: 'adm-crumb-sep', text: '/' }), el('a', { href: '/admin/collections', 'data-link': true, class: 'adm-crumb', text: t('Koleksiyonlar') }), el('span', { class: 'adm-crumb-sep', text: '/' }), el('span', { class: 'adm-crumb-current', text: t('Koleksiyon ayrıntısı') }));
    else if (route.name === 'admin.user') crumbs.push(el('span', { class: 'adm-crumb-sep', text: '/' }), el('a', { href: '/admin/users', 'data-link': true, class: 'adm-crumb', text: t('Kullanıcılar') }), el('span', { class: 'adm-crumb-sep', text: '/' }), el('span', { class: 'adm-crumb-current', text: t('Kullanıcı ayrıntısı') }));
    else crumbs.push(el('span', { class: 'adm-crumb-sep', text: '/' }), el('span', { class: 'adm-crumb-current', text: t(item?.label || 'Yönetim') }));
    breadcrumb.replaceChildren(...crumbs);
    document.title = `LibRead — ${t(item?.label || 'Yönetim')}`;
  }

  function scopeBanner() {
    const tenant = state.data?.tenant;
    const scope = state.data?.scope;
    if (!tenant) return null;
    const platform = scope?.platform === true;
    // platform describes the administrator's authority, not the rows returned by
    // adminWorkspace(): users/collections/grants remain tenant-scoped for everyone.
    const page = state.route?.name;
    let label = t('Yalnız bu kurumun verileri');
    if (page === 'admin.settings') {
      label = t('Platform genelindeki okuyucu özelliklerini yönetin.');
    } else if (['admin.works', 'admin.work', 'admin.workNew', 'admin.files'].includes(page)) {
      label = ['Bu kurumun ve ortak kataloğun eserleri', 'Works from this institution and the shared catalogue'][getLang() === 'en' ? 1 : 0];
    } else if (['admin.overview', 'admin.system'].includes(page)) {
      label = ['Bu kurumun verileri · eser ve dosya sayıları ortak kataloğu içerir', 'This institution’s data · work and file counts include the shared catalogue'][getLang() === 'en' ? 1 : 0];
    }
    return el('div', { class: 'adm-scope' },
      el('span', { class: 'adm-scope-dot', 'aria-hidden': 'true' }),
      el('strong', { text: tenant.name || tenant.id }),
      el('span', { class: 'adm-scope-text', text: label }),
      el('span', { class: `adm-pill ${platform ? 'platform' : ''}`, text: roleLabel(scope?.role || '') }));
  }

  function warningBanner() {
    const warning = warningForRoute(state.route);
    if (!warning) return null;
    return el('div', { class: 'adm-toolbar', role: 'status' },
      el('strong', { text: `${t('Dikkat gerektirenler')}: ${t(warning.label)}` }),
      el('a', { class: 'adm-btn', href: warning.path, 'data-link': true, text: t('Tümü') }));
  }

  function placeholder(title, text) {
    return el('div', { class: 'adm-empty' },
      el('p', { class: 'adm-empty-title', text: title }),
      text ? el('p', { class: 'adm-empty-text', text }) : null);
  }

  function errorPanel(error) {
    if (error?.status === 401) {
      // The session expired while the panel was open. Say so and offer the sign-in page
      // instead of pretending the data failed to load.
      return el('div', { class: 'adm-empty' },
        el('p', { class: 'adm-empty-title', text: t('Oturum sona erdi.') }),
        el('p', { class: 'adm-empty-text', text: t('Yeniden giriş yapmanız gerekiyor; bu sayfadaki veriler gösterilmedi.') }),
        el('a', { class: 'adm-link', href: '/', 'data-link': true, text: t('Giriş ekranına dön') }));
    }
    if (error?.status === 403) {
      return el('div', { class: 'adm-empty' },
        el('p', { class: 'adm-empty-title', text: t('Bu alan yönetici veya kütüphaneci yetkisi ister.') }),
        el('p', { class: 'adm-empty-text', text: t('Hesabınızın rolü bu kurumun yönetim verilerine erişemiyor.') }),
        el('a', { class: 'adm-link', href: '/', 'data-link': true, text: t('Kütüphaneye dön') }));
    }
    return el('div', { class: 'adm-empty' },
      el('p', { class: 'adm-empty-title', text: t('Yönetim verisi yüklenemedi.') }),
      el('p', { class: 'adm-empty-text', text: String(error?.message || '') }),
      el('button', { class: 'adm-btn', type: 'button', text: t('Yeniden dene'), onclick: () => load(true).catch(() => {}) }));
  }

  function renderNav() {
    const nav = document.getElementById('adminNav');
    if (!nav) return;
    nav.replaceChildren(...SECTIONS.map((group) => el('div', null,
      el('p', { class: 'adm-nav-label', text: t(group.label) }),
      el('div', { class: 'adm-nav' }, group.items.map((item) => el('a', {
        class: 'adm-nav-item', href: item.path, 'data-link': true, 'data-admin-nav': item.path,
      },
      el('span', { class: 'adm-nav-icon', html: icon(item.icon) }),
      el('span', { text: t(item.label) })))))));
    for (const button of root.querySelectorAll('[data-admin-nav]')) {
      const active = button.dataset.adminNav === (state.route?.name === 'admin.work' ? '/admin/works'
        : state.route?.name === 'admin.user' ? '/admin/users'
          : state.route?.name === 'admin.collection' ? '/admin/collections'
            : SECTIONS.flatMap((group) => group.items).find((item) => item.name === state.route?.name)?.path || '');
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    }
  }

  async function load(force = false) {
    if (state.loading) return;
    state.loading = true;
    state.error = null;
    refreshButton?.classList.add('spinning');
    try {
      if (!state.data || force) {
        // A failed grants request must not read as "no access rules": it is remembered and shown as unread.
        let grantsFailed = false;
        const [data, grants] = await Promise.all([
          api('/api/admin/workspace'),
          api('/api/grants').catch(() => { grantsFailed = true; return []; }),
        ]);
        state.data = data;
        state.grants = Array.isArray(grants) ? grants : [];
        state.grantsFailed = grantsFailed;
      }
      render();
    } catch (error) {
      state.error = error;
      render();
    } finally {
      state.loading = false;
      refreshButton?.classList.remove('spinning');
    }
  }

  const workById = (id) => (state.data?.works || []).find((work) => String(work.id) === String(id));
  const collectionById = (id) => (state.data?.collections || []).find((collection) => String(collection.id) === String(id));
  // A shared collection belongs to the shared catalogue, not to this institution: every institution reads its
  // membership, so only a platform administrator (with the catalogue role on the server) may change it, and only
  // shared works can go into it.
  const canEditShared = () => state.data?.scope?.shared_collections_editable === true;
  const sharedNote = () => (canEditShared()
    ? t('Ortak katalog koleksiyonu: içeriği tüm kurumlara görünür. Eser ekleme ve çıkarma bütün kurumlarda görünür; yalnız ortak katalogdaki eserler eklenebilir.')
    : t('Ortak katalog koleksiyonu: içeriği tüm kurumlara görünür. Eser ekleme ve çıkarmayı yalnız platform yöneticisi yapabilir.'));
  const userById = (id) => (state.data?.users || []).find((user) => String(user.id) === String(id));
  const groupById = (id) => (state.data?.groups || []).find((group) => String(group.id) === String(id));

  function grantsForWork(work) {
    return (state.grants || [])
      .filter((grant) => grantMatchesBook(grant, work))
      .map((grant) => ({ ...grant, state: grantState(grant, new Date()) }));
  }

  function grantStateOf(grant) {
    return grantState(grant, new Date());
  }

  function subjectLabel(grant) {
    if (grant.subject_type === 'user') {
      const user = userById(grant.subject_id);
      return user ? `${user.display_name} · ${user.email}` : String(grant.subject_id || '').slice(0, 8);
    }
    if (grant.subject_type === 'group') {
      const group = groupById(grant.subject_id);
      return group ? `${group.name} (${t('grup')})` : `${t('Grup')} ${String(grant.subject_id || '').slice(0, 8)}`;
    }
    return t('Tüm kurum');
  }

  function scopeLabel(grant) {
    if (grant.scope_type === 'all') return t('Tüm yayınlar');
    if (grant.scope_type === 'collection') {
      return `${t('Koleksiyon')}: ${collectionById(grant.scope_id)?.title || String(grant.scope_id || '').slice(0, 8)}`;
    }
    if (grant.scope_type === 'title') {
      return `${t('Eser')}: ${workById(grant.scope_id)?.title || String(grant.scope_id || '').slice(0, 8)}`;
    }
    return `${grant.scope_type === 'publisher' ? t('Yayıncı') : t('Konu')}: ${grant.scope_key || ''}`;
  }

  // ---------- overview ----------
  // Every number is a link to the list it counts, with the same filter in the address, so the
  // administrator goes from "3 works without files" to those three works in one step.
  function renderOverview() {
    const works = state.data?.works || [];
    const collections = state.data?.collections || [];
    const users = state.data?.users || [];
    const groups = state.data?.groups || [];
    const assets = works.flatMap((work) => work.assets || []);
    const grantsUnread = state.grantsFailed === true;
    const activeGrants = (state.grants || []).filter((grant) => grantStateOf(grant) === 'active').length;
    const unlinked = assets.filter(ADMIN_WARNINGS['missing-storage'].matches).length;
    const noAssets = works.filter(ADMIN_WARNINGS['no-assets'].matches).length;
    const noCollections = works.filter(ADMIN_WARNINGS['no-collection'].matches).length;
    const emptyCollections = collections.filter(ADMIN_WARNINGS['empty-collection'].matches).length;
    const warningCounts = { 'no-assets': noAssets, 'missing-storage': unlinked, 'no-collection': noCollections, 'empty-collection': emptyCollections };
    const byFormat = (format) => assets.filter((asset) => String(asset.format).toLowerCase() === format).length;
    const link = (path, params, label) => el('a', { class: 'adm-metric-sublink', href: adminUrl(path, params), 'data-link': true, text: label });
    const metrics = [
      { label: 'Eser', value: works.length, href: '/admin/works',
        note: [link('/admin/works', { warning: 'no-assets' }, `${noAssets} ${t('dosyasız')}`)] },
      { label: 'Koleksiyon', value: collections.length, href: '/admin/collections',
        note: [link('/admin/collections', { warning: 'empty-collection' }, `${emptyCollections} ${t('boş')}`)] },
      { label: 'Dosya', value: assets.length, href: '/admin/files',
        note: [link('/admin/files', { format: 'pdf' }, `PDF ${byFormat('pdf')}`), ' · ', link('/admin/files', { format: 'epub' }, `EPUB ${byFormat('epub')}`)] },
      { label: 'Bağlı olmayan dosya', value: unlinked, href: adminUrl('/admin/files', { warning: 'missing-storage' }),
        note: [unlinked ? t('Dosya anahtarı yok') : t('Tümü bağlı')], warn: unlinked > 0 },
      { label: 'Kullanıcı', value: users.length, href: '/admin/users',
        note: [link('/admin/users', { tab: 'groups' }, `${groups.length} ${t('grup')}`)] },
      { label: 'Aktif erişim tanımı', value: grantsUnread ? '—' : activeGrants,
        href: adminUrl('/admin/users', { tab: 'grants', status: 'active' }),
        note: [grantsUnread ? t('Erişim tanımları okunamadı') : `${state.grants?.length || 0} ${t('kayıt')}`], warn: grantsUnread },
    ];
    // Only real problems are listed; a row for every check with a zero beside it is noise.
    const problems = Object.entries(ADMIN_WARNINGS).filter(([key]) => warningCounts[key] > 0);
    const quick = [
      { href: '/admin/works/new', label: 'Eser ekle', icon: 'plus' },
      { href: '/admin/collections', label: 'Koleksiyon oluştur', icon: 'layers' },
      { href: adminUrl('/admin/users', { tab: 'grants' }), label: 'Erişim tanımı ekle', icon: 'users' },
    ];
    return el('div', { class: 'adm-page' },
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('LIBREAD / YÖNETİM') }),
          el('h1', { text: t('Genel bakış') }),
          el('p', { class: 'adm-lede', text: t('Kurumun katalog, dosya ve erişim durumunun ölçülen özeti.') }))),
      scopeBanner(),
      el('div', { class: 'adm-metrics' }, metrics.map((metric) => el('div', { class: `adm-metric${metric.warn ? ' warn' : ''}` },
        el('a', { class: 'adm-metric-main', href: metric.href, 'data-link': true },
          el('span', { class: 'adm-metric-label', text: t(metric.label) }),
          el('strong', { class: 'adm-metric-value', text: String(metric.value) })),
        el('span', { class: 'adm-metric-note' }, metric.note)))),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' },
          el('h2', { text: t('Dikkat gerektirenler') }),
          el('span', { class: 'adm-hint', text: t('Yalnız ölçülen kayıtlardan hesaplanır.') })),
        problems.length
          ? el('ul', { class: 'adm-list' }, problems.map(([key, warning]) =>
            el('li', null, el('a', { class: 'adm-row-link', href: `${warning.path}?warning=${key}`, 'data-link': true },
              el('strong', { text: `${warningCounts[key]} ${t(warning.unit)} ` }),
              el('span', { text: t(warning.label) })))))
          : el('p', { class: 'adm-hint', role: 'status', text: t('Şu an dikkat gerektiren kayıt yok.') })),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Hızlı işlemler') })),
        el('div', { class: 'adm-quick' }, quick.map((item) => el('a', { class: 'adm-quick-link', href: item.href, 'data-link': true },
          el('span', { class: 'adm-quick-icon', html: icon(item.icon) }),
          el('span', { text: t(item.label) }),
          el('span', { class: 'adm-quick-arrow', html: icon('arrow') }))))));
  }

  // ---------- upload ----------
  // The page reuses POST /api/upload: multipart file + the same metadata fields the library
  // dialog sends, plus content_type. It is a page so the upload is a daily admin task, not a
  // detour through the catalogue dialog.
  function readCsrf() {
    const entry = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('akademik_csrf='));
    return entry ? decodeURIComponent(entry.slice('akademik_csrf='.length)) : '';
  }

  function formatBytes(bytes) {
    const size = Number(bytes);
    if (!Number.isFinite(size) || size <= 0) return '—';
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }

  function uploadErrorText(message) {
    if (message === 'already uploaded') return t('Bu dosya zaten yüklü.');
    if (message === 'yetkiniz yok') return t('Bu işlem için yetkiniz yok.');
    if (message === 'file too large') return t('Dosya 300 MB sınırını aşıyor.');
    if (message === 'empty file') return t('Dosya boş.');
    if (message === 'not a PDF or EPUB') return t('Yalnızca PDF veya EPUB yüklenebilir.');
    if (/^EPUB indirilemiyor/.test(message)) return message;
    if (message === 'network') return t('Sunucuya ulaşılamadı; bağlantıyı kontrol edip yeniden deneyin.');
    return t('Eser yüklenemedi.');
  }

  function renderWorkNew() {
    const filename = el('span', { class: 'adm-hint', id: 'adminUploadFileName', text: t('Henüz dosya seçilmedi.') });
    const fileMeta = el('span', { class: 'adm-hint', id: 'adminUploadFileMeta' });
    const fileInput = el('input', {
      type: 'file', id: 'adminUploadFile', name: 'file', required: true,
      accept: '.pdf,.epub,application/pdf,application/epub+zip',
      onchange: () => {
        const file = fileInput.files?.[0];
        filename.textContent = file ? file.name : t('Henüz dosya seçilmedi.');
        fileMeta.textContent = file ? formatBytes(file.size) : '';
        formDirty();
      },
    });
    const progress = el('progress', { id: 'adminUploadProgress', max: '100', value: '0', hidden: true, 'aria-label': t('Yükleme ilerlemesi') });
    const percent = el('span', { id: 'adminUploadPercent', class: 'adm-hint', text: '' });
    const status = el('p', { id: 'adminUploadStatus', class: 'adm-hint', role: 'status', 'aria-live': 'polite' });
    const errorBox = el('div', { id: 'adminUploadError', class: 'adm-upload-error', role: 'alert', hidden: true });
    const submit = el('button', { class: 'adm-btn primary', id: 'adminUploadSubmit', type: 'submit', text: t('Eseri yükle') });

    const form = el('form', { class: 'adm-form upload', id: 'adminUploadForm' },
      el('label', { class: 'wide' }, el('span', { text: t('PDF veya EPUB dosyası (en fazla 300 MB)') }),
        fileInput,
        el('span', { class: 'adm-file-row' }, filename, fileMeta)),
      el('label', null, el('span', { text: t('Eser türü') }),
        el('select', { id: 'adminUploadType', name: 'contentType' },
          el('option', { value: 'monograph', text: t('Kitap') }),
          el('option', { value: 'article', text: t('Makale') }),
          el('option', { value: 'thesis', text: t('Tez') }))),
      el('label', null, el('span', { text: t('Dil') }),
        el('select', { id: 'adminUploadLanguage', name: 'language' },
          el('option', { value: 'tr', text: t('Türkçe') }),
          el('option', { value: 'en', text: 'English' }))),
      el('label', null, el('span', { text: t('Yayın yılı') }),
        el('input', { id: 'adminUploadYear', name: 'year', type: 'number', min: '1800', max: '2100' })),
      el('label', { class: 'wide' }, el('span', { text: t('Başlık') }),
        el('input', { id: 'adminUploadTitle', name: 'title', maxlength: '300', placeholder: t('Boş bırakılırsa dosya adı kullanılır') })),
      el('label', { class: 'wide' }, el('span', { text: t('Alt başlık') }),
        el('input', { id: 'adminUploadSubtitle', name: 'subtitle', maxlength: '300' })),
      el('label', null, el('span', { text: t('Yayıncı') }),
        el('input', { id: 'adminUploadPublisher', name: 'publisher', maxlength: '200' })),
      el('label', { class: 'wide' }, el('span', { text: t('Yazarlar (; ile ayırın; "Soyad, Ad")') }),
        el('input', { id: 'adminUploadAuthors', name: 'authors', placeholder: 'Yılmaz, Ayşe; Kaya, Mehmet' })),
      el('label', { class: 'wide' }, el('span', { text: t('Konular (noktalı virgülle)') }),
        el('input', { id: 'adminUploadSubjects', name: 'subjects', placeholder: t('Tıp;Klinik araştırma') })),
      el('div', { class: 'adm-upload-progress wide' }, progress, percent),
      status,
      errorBox,
      el('div', { class: 'adm-form-actions' },
        el('a', { class: 'adm-btn', href: '/admin/works', 'data-link': true, text: t('Vazgeç') }),
        submit));

    form.addEventListener('input', formDirty);
    form.addEventListener('change', formDirty);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const file = fileInput.files?.[0];
      errorBox.hidden = true;
      errorBox.textContent = '';
      if (!file) {
        errorBox.textContent = t('Önce bir PDF veya EPUB seçin.');
        errorBox.hidden = false;
        fileInput.focus();
        return;
      }
      if (file.size > 300 * 1024 * 1024) {
        errorBox.textContent = t('Dosya 300 MB sınırını aşıyor.');
        errorBox.hidden = false;
        return;
      }
      const data = new FormData();
      data.append('file', file, file.name);
      const value = (name) => String(new FormData(form).get(name) || '').trim();
      if (value('title')) data.append('title', value('title'));
      if (value('subtitle')) data.append('subtitle', value('subtitle'));
      data.append('language', value('language') || 'tr');
      data.append('contentType', value('contentType') || 'monograph');
      if (value('year')) data.append('year', value('year'));
      if (value('publisher')) data.append('publisher', value('publisher'));
      if (value('subjects')) data.append('subjects', value('subjects'));
      if (value('authors')) data.append('authors', value('authors'));

      const xhr = new XMLHttpRequest();
      const csrf = readCsrf();
      xhr.open('POST', '/api/upload');
      if (csrf) xhr.setRequestHeader('x-csrf-token', csrf);
      submit.disabled = true;
      submit.textContent = t('Yükleniyor…');
      progress.hidden = false;
      progress.value = 0;
      percent.textContent = '0%';
      status.textContent = t('Yükleniyor…');
      xhr.upload.onprogress = (progressEvent) => {
        if (!progressEvent.lengthComputable) return;
        const pct = Math.min(100, Math.round((progressEvent.loaded / progressEvent.total) * 100));
        progress.value = pct;
        percent.textContent = `${pct}% · ${formatBytes(progressEvent.loaded)} / ${formatBytes(progressEvent.total)}`;
      };
      const finishWithError = (message) => {
        submit.disabled = false;
        submit.textContent = t('Yeniden dene');
        progress.hidden = true;
        status.textContent = '';
        errorBox.textContent = uploadErrorText(message);
        errorBox.hidden = false;
      };
      xhr.onload = async () => {
        let payload = {};
        try { payload = JSON.parse(xhr.responseText || '{}'); } catch { payload = {}; }
        if (xhr.status >= 200 && xhr.status < 300 && payload.id) {
          progress.value = 100;
          percent.textContent = '100%';
          status.textContent = t('Eser eklendi; ayrıntı sayfası açılıyor…');
          state.formDirty = false;
          toast(t('Eser eklendi.'));
          // The panel's cached workspace predates this upload; refresh before opening the detail.
          await load(true);
          navigate(`/admin/works/${encodeURIComponent(payload.id)}`);
          return;
        }
        finishWithError(payload.error || `HTTP ${xhr.status}`);
      };
      xhr.onerror = () => finishWithError('network');
      xhr.send(data);
    });

    return el('div', { class: 'adm-page' },
      el('div', { class: 'adm-back-row' }, el('a', { class: 'adm-back', href: '/admin/works', 'data-link': true }, el('span', { html: icon('back') }), t('Eserler'))),
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('LIBREAD / YÖNETİM') }),
          el('h1', { text: t('Eser ekle') }),
          el('p', { class: 'adm-lede', text: t('Kitap, makale veya tez yükleyin. Dosya sunucuya gider; künye aynı akışta girilir.') }))),
      scopeBanner(),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Dosya ve künye') }),
          el('span', { class: 'adm-hint', text: t('Yükleme tamamlanınca eser ayrıntısı açılır.') })),
        form));
  }

  // ---------- works ----------
  function workRows() {
    const query = state.query.trim().toLocaleLowerCase('tr');
    return (state.data?.works || []).filter((work) => {
      const warning = warningForRoute(state.route);
      if (warning && !warning.matches(work)) return false;
      if (state.format === 'missing') {
        if ((work.assets || []).length && (work.assets || []).every((asset) => asset.storage_key)) return false;
      } else if (state.format && !(work.assets || []).some((asset) => String(asset.format).toLowerCase() === state.format)) {
        return false;
      }
      if (!query) return true;
      return `${work.title} ${work.publisher || ''} ${(work.subjects || []).join(' ')}`.toLocaleLowerCase('tr').includes(query);
    });
  }

  // ---------- bulk access settings (copy / download / print / watermark) ----------
  const PERM_FIELDS = [['allow_copy', 'Kopyalama'], ['allow_download', 'İndirme'], ['allow_print', 'Yazdırma'], ['watermark', 'Filigran']];

  function permSummary(result) {
    const lines = [`${tn(result.matched, '{n} eser kapsamda')} · ${tn(result.will_change, '{n} eserin ayarı değişecek')}.`];
    const parts = PERM_FIELDS.filter(([name]) => name in result.set)
      .map(([name, label]) => `${t(label)}: ${result.set[name] ? t('izin verilecek') : t('kapatılacak')}`);
    if (parts.length) lines.push(parts.join(' · '));
    if (result.skipped_shared) lines.push(tn(result.skipped_shared, '{n} ortak katalog kaydı atlanacak (kuruma ait değil, değiştirilemez).'));
    if (result.skipped_unknown) lines.push(tn(result.skipped_unknown, '{n} eser bulunamadı veya kaldırılmış, atlanacak.'));
    if (!result.will_change) lines.push(t('Bu seçimde değişecek bir ayar yok.'));
    return lines;
  }

  // scopeKey changes when the set of works changes, which drops a preview that no longer matches.
  function permPanel(scopeKey, scope, heading) {
    if (!state.perm || state.perm.key !== scopeKey) state.perm = { key: scopeKey, set: {}, preview: null, busy: false, error: '' };
    const perm = state.perm;
    const send = (apply) => api('/api/admin/works/permissions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...scope, set: perm.set, apply }),
    });
    const pickers = PERM_FIELDS.map(([name, label]) => el('label', { class: 'adm-field' },
      el('span', { text: t(label) }),
      el('select', {
        'aria-label': t(label), name,
        onchange: (event) => {
          const value = event.target.value;
          if (value === '') delete perm.set[name]; else perm.set[name] = value === 'on';
          perm.preview = null; perm.error = '';
          render();
        },
      },
      el('option', { value: '', text: t('Değiştirme') }),
      el('option', { value: 'on', text: t('İzin ver'), selected: perm.set[name] === true }),
      el('option', { value: 'off', text: t('Kapat'), selected: perm.set[name] === false }))));
    const chosen = Object.keys(perm.set).length > 0;
    const preview = el('button', {
      class: 'adm-btn', type: 'button', id: 'permPreview', text: t('Özeti göster'), disabled: !chosen || perm.busy,
      onclick: async () => {
        perm.busy = true; perm.error = ''; render();
        try { perm.preview = await send(false); } catch (error) { perm.error = error.message; perm.preview = null; }
        perm.busy = false; render();
      },
    });
    const apply = perm.preview && perm.preview.will_change > 0 ? el('button', {
      class: 'adm-btn primary', type: 'button', id: 'permApply', disabled: perm.busy,
      text: tn(perm.preview.will_change, 'Uygula ({n} eser)'),
      onclick: async () => {
        perm.busy = true; perm.error = ''; render();
        try {
          const done = await send(true);
          toast(tn(done.changed, '{n} eserin izin ayarı güncellendi.'));
          state.selected = new Set();
          state.perm = null;
          await load(true);
          return;
        } catch (error) { perm.error = error.message; }
        perm.busy = false; render();
      },
    }) : null;
    return el('section', { class: 'adm-card', id: 'permPanel' },
      el('div', { class: 'adm-card-head' }, el('h2', { text: heading })),
      el('p', { class: 'adm-hint', text: t('Her ayar için “Değiştirme” seçilirse o ayara dokunulmaz. Önce özet gösterilir, onaylayınca uygulanır ve denetim kaydına yazılır.') }),
      el('div', { class: 'adm-inline-form' }, pickers, preview,
        scope.work_ids ? el('button', { class: 'adm-btn', type: 'button', id: 'permClear', text: t('Seçimi temizle'), onclick: () => { state.selected = new Set(); state.perm = null; render(); } }) : null),
      perm.preview ? el('div', { class: 'adm-diagnosis', id: 'permSummary', 'aria-live': 'polite' },
        permSummary(perm.preview).map((line) => el('p', { text: line })),
        el('div', { class: 'adm-inline-form' }, apply,
          el('button', { class: 'adm-btn', type: 'button', text: t('Vazgeç'), onclick: () => { perm.preview = null; render(); } }))) : null,
      perm.error ? el('p', { class: 'adm-hint', role: 'alert', id: 'permError', text: `${t('İşlem tamamlanamadı')}: ${perm.error}` }) : null);
  }

  function renderWorks() {
    const all = state.data?.works || [];
    const rows = workRows().slice(0, 100);
    return el('div', { class: 'adm-page' },
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('LIBREAD / YÖNETİM') }),
          el('h1', { text: t('Eserler') }),
          el('p', { class: 'adm-lede', text: t('Kurum kapsamındaki eserler, formatları ve koleksiyonları.') })),
        el('div', { class: 'adm-page-actions' },
          el('a', { class: 'adm-btn primary', href: '/admin/works/new', 'data-link': true, id: 'adminAddWork', text: `+ ${t('Eser ekle')}` }),
          el('a', { class: 'adm-btn', href: '/admin/collections', 'data-link': true, text: t('Koleksiyonlar') }))),
      scopeBanner(),
      warningBanner(),
      state.selected.size ? permPanel(`works:${[...state.selected].sort().join(',')}`, { work_ids: [...state.selected] },
        tn(state.selected.size, '{n} eser seçili: izinleri toplu ayarla')) : null,
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-toolbar' },
          el('label', { class: 'adm-search' },
            el('span', { class: 'sr-only', text: t('Eser ara') }),
            el('input', {
              type: 'search', placeholder: t('Başlık, yayıncı veya konu ara'), value: state.query, 'data-keep-focus': 'works-search',
              oninput: (event) => { state.query = event.target.value; render(); },
            })),
          el('label', { class: 'adm-select' },
            el('span', { text: t('Format') }),
            el('select', { 'aria-label': t('Format'), onchange: (event) => goTo(adminUrl(state.route.path, { warning: state.route.query.get('warning'), format: event.target.value }), () => { event.target.value = state.format; }) },
              el('option', { value: '', text: t('Tümü') }),
              el('option', { value: 'pdf', text: 'PDF', selected: state.format === 'pdf' }),
              el('option', { value: 'epub', text: 'EPUB', selected: state.format === 'epub' }),
              el('option', { value: 'missing', text: t('Depolama kaydı yok'), selected: state.format === 'missing' }))),
          el('span', { class: 'adm-hint', text: `${rows.length} / ${all.length}` })),
        rows.length ? el('div', { class: 'adm-table-wrap' },
          el('table', { class: 'adm-table' },
            el('thead', null, el('tr', null,
              el('th', null, el('input', {
                type: 'checkbox', id: 'selectAllWorks', 'aria-label': t('Görünen tüm eserleri seç'),
                checked: rows.length > 0 && rows.every((work) => state.selected.has(String(work.id))),
                onchange: (event) => {
                  for (const work of rows) { if (event.target.checked) state.selected.add(String(work.id)); else state.selected.delete(String(work.id)); }
                  render();
                },
              })),
              el('th', { text: t('Eser') }), el('th', { text: t('Format') }),
              el('th', { text: t('Koleksiyonlar') }), el('th', { text: t('Erişim') }), el('th', { text: '' }))),
            el('tbody', null, rows.map((work) => el('tr', null,
              el('td', null, el('input', {
                type: 'checkbox', class: 'work-select', 'aria-label': `${t('Seç')}: ${work.title}`,
                checked: state.selected.has(String(work.id)),
                onchange: (event) => { if (event.target.checked) state.selected.add(String(work.id)); else state.selected.delete(String(work.id)); render(); },
              })),
              el('td', null,
                el('a', { class: 'adm-row-title', href: `/admin/works/${work.id}`, 'data-link': true, text: work.title }),
                el('span', { class: 'adm-row-meta', text: [work.publisher, work.publication_year].filter(Boolean).join(' · ') || t('Yayıncı bilgisi yok') })),
              el('td', null, el('div', { class: 'adm-badges' }, badgesFor(work))),
              el('td', { text: (work.collection_ids || []).map((id) => collectionById(id)?.title).filter(Boolean).join(', ') || t('Koleksiyonsuz') }),
              el('td', { text: accessLabel((work.assets || [])[0]?.access_status || 'open') }),
              el('td', null, el('a', { class: 'adm-row-link', href: `/admin/works/${work.id}`, 'data-link': true, text: t('Ayrıntı') })))))))
          : placeholder(t('Eşleşen eser yok.'), t('Arama terimini veya format filtresini değiştirin.'))));
  }

  // ---------- work detail ----------
  function workDetail(route) {
    const work = workById(route.params.id);
    if (!work) return placeholder(t('Eser bulunamadı.'), t('Bu eser bu kurumun kapsamında değil veya kaldırılmış.'));
    const tabs = [['record', 'Künye'], ['files', 'Dosyalar'], ['collections', 'Koleksiyonlar'], ['access', 'Erişim'], ['activity', 'İşlem geçmişi']];
    const active = tabs.some(([key]) => key === state.section) ? state.section : 'record';
    return el('div', { class: 'adm-page' },
      el('div', { class: 'adm-back-row' }, el('a', { class: 'adm-back', href: '/admin/works', 'data-link': true }, el('span', { html: icon('back') }), t('Eserler'))),
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('Eser ayrıntısı') }),
          el('h1', { text: work.title }),
          el('p', { class: 'adm-lede', text: [work.publisher, work.publication_year, work.language?.toUpperCase()].filter(Boolean).join(' · ') || '—' }))),
      el('div', { class: 'adm-tabs', role: 'tablist', 'aria-label': t('Eser bölümleri') },
        tabs.map(([key, label]) => el('button', {
          type: 'button', class: `adm-tab${key === active ? ' active' : ''}`, role: 'tab',
          'aria-selected': String(key === active), text: t(label),
          onclick: () => { state.section = key; render(); },
        }))),
      active === 'record' ? workRecord(work)
        : active === 'files' ? workFiles(work)
          : active === 'collections' ? workCollections(work)
            : active === 'access' ? workAccess(work)
              : workActivity(work));
  }

  function definition(rows) {
    return el('dl', { class: 'adm-defs' }, rows.flatMap(([label, value]) => [
      el('dt', { text: t(label) }),
      el('dd', { text: value || '—' }),
    ]));
  }

  function workRecord(work) {
    const editing = state.draft.editWork === work.id;
    const form = el('form', { class: 'adm-form' },
      el('label', null, el('span', { text: t('Başlık') }),
        el('input', { name: 'title', required: true, value: work.title, maxlength: '400' })),
      el('label', null, el('span', { text: t('Alt başlık') }),
        el('input', { name: 'subtitle', value: work.subtitle || '' })),
      el('label', null, el('span', { text: t('Dil') }),
        el('input', { name: 'language', value: work.language || '', maxlength: '12' })),
      el('label', null, el('span', { text: t('Yayıncı') }),
        el('input', { name: 'publisher', value: work.publisher || '' })),
      el('label', null, el('span', { text: t('Yayın yılı') }),
        el('input', { name: 'year', type: 'number', min: '1', max: '9999', value: work.publication_year || '' })),
      el('label', { class: 'wide' }, el('span', { text: t('Konular (virgülle)') }),
        el('input', { name: 'subjects', value: (work.subjects || []).join(', ') })),
      el('div', { class: 'adm-form-actions' },
        el('button', { class: 'adm-btn', type: 'button', text: t('Vazgeç'), onclick: () => { delete state.draft.editWork; render(); } }),
        el('button', { class: 'adm-btn primary', type: 'submit', text: t('Künyeyi kaydet') })));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const body = {
        title: String(data.get('title') || '').trim(),
        subtitle: String(data.get('subtitle') || '').trim() || null,
        language: String(data.get('language') || '').trim(),
        publisher: String(data.get('publisher') || '').trim() || null,
        year: data.get('year') ? Number(data.get('year')) : null,
        subjects: String(data.get('subjects') || '').split(',').map((item) => item.trim()).filter(Boolean),
      };
      try {
        await api(`/api/books/${encodeURIComponent(work.id)}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        });
        clearDirty(); toast(t('Künye kaydedildi.'));
        delete state.draft.editWork;
        await load(true);
      } catch (error) {
        toast(error.message === 'shared catalogue record'
          ? t('Paylaşılan katalog kaydı buradan düzenlenemez.')
          : t('Künye kaydedilemedi.'));
      }
    });
    return el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' },
        el('h2', { text: t('Künye') }),
        el('button', {
          class: 'adm-btn', type: 'button', text: editing ? t('Vazgeç') : t('Künyeyi düzenle'),
          onclick: () => { if (editing) delete state.draft.editWork; else state.draft.editWork = work.id; render(); },
        })),
      definition([
        ['Başlık', work.title], ['Alt başlık', work.subtitle], ['Yayıncı', work.publisher],
        ['Yayın yılı', work.publication_year ? String(work.publication_year) : ''],
        ['Dil', work.language?.toUpperCase()], ['Tür', contentTypeLabel(work.content_type || 'monograph')],
        ['Konular', (work.subjects || []).join(', ')], ['Eser kimliği', work.id],
      ]),
      el('p', { class: 'adm-hint', text: t('Paylaşılan (global) katalog kayıtları kurum yöneticisi tarafından değiştirilemez; sunucu bunu reddeder.') }),
      editing ? form : null);
  }

  function workFiles(work) {
    const assets = work.assets || [];
    if (!assets.length) return el('div', { class: 'adm-stack' },
      el('section', { class: 'adm-card' }, placeholder(t('Bu eser için dosya kaydı yok.'), t('Aşağıdan bir PDF veya EPUB ekleyebilirsiniz.'))),
      addFileCard(work));
    return el('div', { class: 'adm-stack' }, el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' }, el('h2', { text: t('Dosyalar ve formatlar') })),
      el('div', { class: 'adm-table-wrap' },
        el('table', { class: 'adm-table' },
          el('thead', null, el('tr', null,
            el('th', { text: t('Format') }), el('th', { text: t('Dosya') }), el('th', { text: t('Sayfa') }),
            el('th', { text: t('İçerik') }), el('th', { text: t('İzinler') }))),
          el('tbody', null, assets.map((asset) => el('tr', null,
            el('td', null, el('span', { class: `adm-badge ${String(asset.format).toLowerCase()}`, text: String(asset.format).toUpperCase() })),
            fileCheckCell(asset),
            el('td', { text: asset.page_count ? String(asset.page_count) : '—' }),
            el('td', { text: accessLabel(asset.access_status) }),
            el('td', { text: [asset.allow_copy ? t('Kopya') : t('Kopya yok'),
              asset.allow_download ? t('İndirme') : t('İndirme yok'),
              asset.allow_print ? t('Yazdırma') : t('Yazdırma yok'),
              asset.watermark ? t('Filigran') : t('Filigran yok')].join(' · ') }))))))),
      addFileCard(work));
  }

  // ---------- add a file to an existing work ----------
  function addFileErrorText(message) {
    if (message === 'format_exists') return t('Bu eserde aynı biçimde bir dosya zaten var.');
    if (message === 'shared_record') return t('Ortak katalog kaydına dosya eklenemez.');
    if (message === 'work not found') return t('Eser bulunamadı.');
    if (message === 'invalid request') return t('İstek geçersiz.');
    const text = uploadErrorText(message);
    return text === t('Eser yüklenemedi.') ? t('Dosya eklenemedi.') : text;
  }
  // The other format of the same work (an EPUB next to a PDF). The file joins the work's first edition and keeps
  // the access settings of the file that is already there. The server decides; the checks here only save a long upload.
  function addFileCard(work) {
    const formats = new Set((work.assets || []).map((asset) => String(asset.format).toLowerCase()));
    const head = el('div', { class: 'adm-card-head' }, el('h2', { text: t('Başka biçimde dosya ekle') }));
    if (work.shared) {
      return el('section', { class: 'adm-card', id: 'adminAddFile' }, head,
        el('p', { class: 'adm-hint', text: t('Ortak katalog kaydına dosya eklenemez.') }));
    }
    if (formats.has('pdf') && formats.has('epub')) {
      return el('section', { class: 'adm-card', id: 'adminAddFile' }, head,
        el('p', { class: 'adm-hint', text: t('Bu eserde PDF ve EPUB zaten var.') }));
    }
    const missing = formats.has('pdf') ? 'EPUB' : formats.has('epub') ? 'PDF' : 'PDF/EPUB';
    const input = el('input', { type: 'file', id: 'adminAddFileInput', accept: '.pdf,.epub,application/pdf,application/epub+zip' });
    const status = el('span', { class: 'adm-hint', id: 'adminAddFileStatus', role: 'status' });
    const errorBox = el('div', { class: 'adm-upload-error', id: 'adminAddFileError', role: 'alert', hidden: true });
    const progress = el('progress', { max: '100', value: '0', hidden: true, 'aria-label': t('Yükleme ilerlemesi') });
    const submit = el('button', { class: 'adm-btn primary', type: 'submit', id: 'adminAddFileSubmit', text: t('Dosyayı ekle') });
    const form = el('form', { class: 'adm-form upload', id: 'adminAddFileForm' },
      el('label', { class: 'wide' }, el('span', { text: `${t('Eklenecek dosya')} (${missing}, ${t('en fazla 300 MB')})` }), input),
      progress, status, errorBox,
      el('div', { class: 'adm-form-actions' }, submit));
    const fail = (message) => {
      submit.disabled = false;
      submit.textContent = t('Yeniden dene');
      progress.hidden = true;
      status.textContent = '';
      errorBox.textContent = addFileErrorText(message);
      errorBox.hidden = false;
    };
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      errorBox.hidden = true;
      const file = input.files?.[0];
      if (!file) { errorBox.textContent = t('Önce bir PDF veya EPUB seçin.'); errorBox.hidden = false; input.focus(); return; }
      if (file.size > 300 * 1024 * 1024) { errorBox.textContent = t('Dosya 300 MB sınırını aşıyor.'); errorBox.hidden = false; return; }
      const extension = (file.name.split('.').pop() || '').toLowerCase();
      if (formats.has(extension)) { errorBox.textContent = addFileErrorText('format_exists'); errorBox.hidden = false; return; }
      const data = new FormData();
      data.append('file', file, file.name);
      const xhr = new XMLHttpRequest();
      const csrf = readCsrf();
      xhr.open('POST', `/api/admin/works/${encodeURIComponent(work.id)}/assets`);
      if (csrf) xhr.setRequestHeader('x-csrf-token', csrf);
      submit.disabled = true;
      submit.textContent = t('Yükleniyor…');
      progress.hidden = false;
      progress.value = 0;
      status.textContent = t('Yükleniyor…');
      xhr.upload.onprogress = (progressEvent) => {
        if (progressEvent.lengthComputable) progress.value = Math.min(100, Math.round((progressEvent.loaded / progressEvent.total) * 100));
      };
      xhr.onload = async () => {
        let payload = {};
        try { payload = JSON.parse(xhr.responseText || '{}'); } catch { payload = {}; }
        if (xhr.status >= 200 && xhr.status < 300 && payload.asset_id) {
          toast(t('Dosya eklendi.'));
          // The panel's cached workspace predates this file; reload it, then draw the files tab again.
          await load(true);
          if (state.route?.name?.startsWith('admin.work')) render();
          return;
        }
        fail(payload.error || `HTTP ${xhr.status}`);
      };
      xhr.onerror = () => fail('network');
      xhr.send(data);
    });
    return el('section', { class: 'adm-card', id: 'adminAddFile' }, head,
      el('p', { class: 'adm-hint', text: t('Dosya, bu eserin mevcut baskısına eklenir ve mevcut dosyanın erişim ayarlarını devralır.') }),
      form);
  }

  function workCollections(work) {
    const collections = state.data?.collections || [];
    const current = new Set((work.collection_ids || []).map(String));
    const candidates = collections.filter((collection) => !current.has(String(collection.id)) && !collection.archived_at
      && (!collection.shared || (canEditShared() && work.shared)));
    const select = el('select', { 'aria-label': t('Koleksiyon seç') },
      candidates.length
        ? candidates.map((collection) => el('option', { value: collection.id, text: collection.title }))
        : el('option', { value: '', text: t('Eklenecek koleksiyon yok') }));
    return el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' }, el('h2', { text: t('Koleksiyonlar') })),
      el('ul', { class: 'adm-list' },
        collections.filter((collection) => current.has(String(collection.id))).map((collection) => el('li', null,
          el('a', { href: `/admin/collections/${collection.id}`, 'data-link': true, text: collection.title }),
          el('span', { text: `${collection.item_count} ${t('eser')} · ${visibilityLabel(collection.visibility)}${collection.shared ? ` · ${t('Ortak katalog')}` : ''}` }),
          collection.shared && !canEditShared() ? null : el('button', {
            class: 'adm-mini', type: 'button', text: t('Çıkar'),
            onclick: async () => {
              try {
                await api(`/api/admin/collections/${encodeURIComponent(collection.id)}/items/${encodeURIComponent(work.id)}`, { method: 'DELETE' });
                clearDirty(); toast(t('Eser koleksiyondan çıkarıldı; eser silinmedi.'));
                await load(true);
              } catch { toast(t('İşlem tamamlanamadı')); }
            },
          }))),
        current.size ? null : el('li', null, el('span', { text: t('Bu eser hiçbir koleksiyonda değil.') }))),
      el('p', { class: 'adm-hint', text: t('Koleksiyondan çıkarmak eseri veya dosyayı silmez. Koleksiyon kapsamlı erişim tanımının kapsamı değişir; erişim tanımı kaydı kendiliğinden değişmez.') }),
      el('div', { class: 'adm-inline-form' }, select,
        el('button', {
          class: 'adm-btn primary', type: 'button', text: t('Koleksiyona ekle'),
          onclick: async () => {
            if (!select.value) return;
            try {
              await api(`/api/admin/collections/${encodeURIComponent(select.value)}/items`, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workId: work.id }),
              });
              clearDirty(); toast(t('Eser koleksiyona eklendi.'));
              await load(true);
            } catch { toast(t('İşlem tamamlanamadı')); }
          },
        })));
  }

  function diagnosisBlock(body) {
    return el('div', { class: `adm-verdict ${body.decision?.can_open ? 'ok' : 'blocked'}` },
      el('strong', { text: reasonLabel(body.decision?.reason) }),
      el('span', { text: `${body.user?.display_name || body.user?.email} · ${body.work?.title}` }),
      REASON_HELP[body.decision?.reason] ? el('span', { class: 'adm-hint', text: t(REASON_HELP[body.decision.reason]) }) : null,
      body.decision?.hints?.length
        ? el('span', { class: 'adm-hint', text: `${t('İpuçları')}: ${body.decision.hints.map(reasonLabel).join(' · ')}` })
        : null,
      (body.grants || []).length ? el('div', { class: 'adm-list' }, body.grants.map((grant) => {
        // The diagnosis only carries ids; the full rule is in the loaded list, so the row names who it
        // was given to and what it covers instead of printing codes.
        const full = (state.grants || []).find((row) => String(row.id) === String(grant.id)) || grant;
        return el('div', { class: 'adm-grant-row' },
          el('span', { class: `adm-dotstate ${grant.state}`, text: grantStateLabel(grant.state) }),
          el('span', { text: `${subjectLabel(full)} → ${scopeLabel(full)}` }),
          el('span', { text: grant.covers_work === null ? '—' : (grant.covers_work ? t('Bu eseri kapsıyor') : t('Bu eseri kapsamıyor')) }));
      })) : el('p', { class: 'adm-hint', text: t('Bu kullanıcıya uygulanan erişim tanımı yok.') }));
  }

  function workAccess(work) {
    const grants = grantsForWork(work);
    const users = state.data?.users || [];
    const diagnosis = state.diagnosis?.workId === work.id ? state.diagnosis : null;
    const userSelect = el('select', { 'aria-label': t('Kullanıcı seç') },
      users.map((user) => el('option', { value: user.id, text: `${user.display_name} · ${user.email}` })));
    const result = el('div', { class: 'adm-diagnosis', 'aria-live': 'polite' },
      diagnosis ? diagnosisBlock(diagnosis.body)
        : el('p', { class: 'adm-hint', text: t('Bir kullanıcı seçip bu eser için erişim durumunu görün.') }));
    return el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' },
        el('h2', { text: t('Bu eseri kapsayan erişim tanımları') }),
        el('span', { class: 'adm-hint', text: `${grants.length} ${t('erişim tanımı')}` })),
      grants.length ? el('div', { class: 'adm-table-wrap' },
        el('table', { class: 'adm-table' },
          el('thead', null, el('tr', null,
            el('th', { text: t('Kapsam') }), el('th', { text: t('Kime verildi?') }), el('th', { text: t('Durum') }), el('th', { text: t('Bitiş') }))),
          el('tbody', null, grants.map((grant) => el('tr', null,
            el('td', { text: scopeLabel(grant) }),
            el('td', { text: subjectLabel(grant) }),
            el('td', null, el('span', { class: `adm-dotstate ${grant.state}`, text: grantStateLabel(grant.state) })),
            el('td', { text: grant.valid_to ? formatDate(grant.valid_to) : '—' }))))))
        : placeholder(t('Bu eseri kapsayan erişim tanımı yok.'), t('Eser yalnız katalogda görünür; kimse açamaz.')),
      el('div', { class: 'adm-card-head sub' }, el('h2', { text: t('Kullanıcı erişim teşhisi') })),
      el('div', { class: 'adm-inline-form' }, userSelect,
        el('button', {
          class: 'adm-btn', type: 'button', text: t('Teşhis et'),
          onclick: async () => {
            if (!userSelect.value) return;
            result.textContent = t('Hesaplanıyor…');
            try {
              const body = await api(`/api/admin/access-diagnosis?userId=${encodeURIComponent(userSelect.value)}&workId=${encodeURIComponent(work.id)}`);
              state.diagnosis = { workId: work.id, body };
              render();
            } catch (error) { result.textContent = error.message; }
          },
        })),
      result);
  }

  function workActivity(work) {
    const key = `work:${work.id}`;
    const cached = state.activity?.key === key ? state.activity : null;
    if (!cached && !state.activityLoading) {
      state.activityLoading = true;
      api(`/api/admin/activity?objectType=work&objectId=${encodeURIComponent(work.id)}&limit=50`)
        .then((response) => { state.activity = { key, events: response.events || [] }; })
        .catch((error) => { state.activity = { key, events: [], error }; })
        .finally(() => { state.activityLoading = false; if (state.route?.name === 'admin.work') render(); });
    }
    return el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' }, el('h2', { text: t('İşlem geçmişi') }),
        el('span', { class: 'adm-hint', text: t('Son 50 kayıt gösterilir; künye düzenlemeleri, dosya okuma/indirme ve koleksiyon değişiklikleri.') })),
      el('div', { class: 'adm-activity' },
        cached?.error ? el('p', { class: 'adm-hint', text: cached.error.message })
          : cached ? activityTable(cached.events) : el('p', { class: 'adm-hint', text: t('Yükleniyor…') })));
  }

  function activityTable(events) {
    if (!events?.length) return placeholder(t('Kayıt yok.'), t('Bu nesne için henüz denetim kaydı yazılmamış.'));
    return el('div', { class: 'adm-table-wrap' },
      el('table', { class: 'adm-table' },
        el('thead', null, el('tr', null,
          el('th', { text: t('Zaman') }), el('th', { text: t('İşlem') }), el('th', { text: t('Kullanıcı') }), el('th', { text: t('Nesne') }))),
        el('tbody', null, events.map((event) => el('tr', null,
          el('td', { class: 'adm-nowrap', text: formatDate(event.created_at) }),
          el('td', { text: actionLabel(event.action) }),
          el('td', { text: event.actor_email || '—' }),
          el('td', null, el('span', { text: objectName(event) }), changeSummary(event)))))));
  }

  // Names the object an event is about from the lists already loaded, so the log reads "Tıp Fakültesi"
  // and not "collection 4773fe55". When the object is gone, the short id is the honest fallback.
  function objectName(event) {
    const id = String(event.object_id || '');
    const type = event.object_type || '';
    const payload = event.payload || {};
    let name = null;
    if (type === 'work') name = workById(id)?.title;
    else if (type === 'collection') name = collectionById(id)?.title || payload.title;
    else if (type === 'user') { const user = userById(id); name = user ? (user.display_name || user.email) : null; }
    else if (type === 'asset') {
      const work = (state.data?.works || []).find((row) => (row.assets || []).some((asset) => String(asset.id) === id));
      name = work ? `${work.title} (${t('Dosya')})` : null;
    } else if (type === 'grant') {
      const grant = (state.grants || []).find((row) => String(row.id) === id);
      name = grant ? `${subjectLabel(grant)} → ${scopeLabel(grant)}` : null;
    }
    const kind = { work: t('Eser'), collection: t('Koleksiyon'), user: t('Kullanıcı'), asset: t('Dosya'), grant: t('Erişim tanımı') }[type] || type;
    return name ? `${kind}: ${name}` : `${kind} ${id.slice(0, 8)}`.trim();
  }

  function changeSummary(event) {
    const payload = event.payload || {};
    const parts = [];
    const work = payload.work_id ? workById(payload.work_id) : null;
    if (work) parts.push(`${t('Eser')}: ${work.title}`);
    if (payload.title && event.object_type === 'collection' && !objectName(event).includes(String(payload.title))) parts.push(String(payload.title));
    const changes = valueChanges(payload);
    if (changes.length) parts.push(...changes);
    else if (UPDATE_ACTIONS.has(event.action)) {
      // An older record: it says which fields were touched, never their values.
      const names = Array.isArray(payload.fields) ? payload.fields.map(fieldLabel).filter(Boolean) : [];
      parts.push(names.length
        ? `${t('Değişen alanlar')}: ${names.join(', ')} (${t('Ayrıntı kaydedilmemiş')})`
        : t('Ayrıntı kaydedilmemiş'));
    }
    if (!parts.length) return null;
    return el('span', { class: 'adm-hint adm-event-detail', text: parts.join(' · ') });
  }

  const CHANGE_FIELD_LABELS = {
    title: 'Başlık', subtitle: 'Alt başlık', language: 'Dil', publisher: 'Yayıncı', publication_year: 'Yıl',
    subjects: 'Konular', authors: 'Yazarlar', description: 'Açıklama', visibility: 'Görünürlük',
    allow_copy: 'Kopyalama', allow_download: 'İndirme', allow_print: 'Yazdırma', watermark: 'Filigran',
  };
  const UPDATE_ACTIONS = new Set(['work.update', 'catalog.work.update', 'collection.update']);
  const fieldLabel = (key) => (CHANGE_FIELD_LABELS[key] ? t(CHANGE_FIELD_LABELS[key]) : null);
  function changeValue(value) {
    if (value === null || value === undefined || value === '') return t('boş');
    if (value === true) return t('Evet');
    if (value === false) return t('Hayır');
    return String(value);
  }
  // payload.changes = { field: { from, to } } (or { changed: true } for a long text) -> "Başlık: A → B"
  function valueChanges(payload) {
    const changes = payload && typeof payload.changes === 'object' && payload.changes ? payload.changes : null;
    if (!changes) return [];
    return Object.entries(changes).map(([key, change]) => {
      const label = fieldLabel(key);
      if (!label || !change || typeof change !== 'object') return null;
      if ('from' in change || 'to' in change) return `${label}: ${changeValue(change.from)} → ${changeValue(change.to)}`;
      return `${label}: ${t('değişti')}`;
    }).filter(Boolean);
  }

  // ---------- on-demand file check ----------
  function fileCheckText(result) {
    if (!result) return '';
    if (result.status === 'ok') return `${t('Dosya depoda bulundu')}${result.size ? ` · ${formatBytes(result.size)}` : ''}`;
    if (result.status === 'missing') return t('Dosya depoda bulunamadı');
    if (result.status === 'busy') return t('Çok sık denetlendi; biraz bekleyip yeniden deneyin.');
    return t('Depo yanıt vermedi; daha sonra yeniden deneyin.');
  }
  async function checkAssetFile(asset) {
    state.fileChecks = { ...(state.fileChecks || {}), [asset.id]: { status: 'pending' } };
    render();
    try {
      const result = await api(`/api/admin/assets/${encodeURIComponent(asset.id)}/check`, { method: 'POST' });
      state.fileChecks[asset.id] = result;
    } catch (error) {
      state.fileChecks[asset.id] = { status: /too many/i.test(error?.message || '') ? 'busy' : 'unreadable' };
    }
    if (state.route?.name?.startsWith('admin.work')) render();
  }
  function fileCheckCell(asset) {
    const result = state.fileChecks?.[asset.id];
    const pending = result?.status === 'pending';
    const when = result?.checked_at ? new Date(result.checked_at).toLocaleTimeString(getLang() === 'en' ? 'en-GB' : 'tr-TR', { hour: '2-digit', minute: '2-digit' }) : '';
    return el('td', null,
      el('span', { class: `adm-state ${asset.storage_key ? 'ok' : 'warn'}`, text: asset.storage_key ? t('Depolama kaydı var') : t('Depolama kaydı yok') }),
      asset.storage_key ? el('button', {
        class: 'adm-btn adm-file-check', type: 'button', 'data-asset-id': asset.id, disabled: pending,
        text: pending ? t('Denetleniyor…') : t('Şimdi denetle'),
        onclick: () => checkAssetFile(asset),
      }) : null,
      result && !pending ? el('span', { class: `adm-hint adm-file-check-result ${result.status}`, role: 'status',
        text: `${fileCheckText(result)}${when ? ` · ${when}` : ''}` }) : null);
  }

  // ---------- collections ----------
  async function setCollectionArchived(collection, archived) {
    try {
      await api(`/api/admin/collections/${encodeURIComponent(collection.id)}/archive`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ archived }),
      });
      clearDirty();
      toast(t(archived ? 'Koleksiyon arşivlendi; eserler ve erişim tanımları korunuyor.' : 'Koleksiyon arşivden çıkarıldı.'));
      await load(true);
    } catch {
      toast(t('Koleksiyon durumu değiştirilemedi.'));
    }
  }

  async function deleteCollection(collection) {
    if (!window.confirm(t('Boş ve hiçbir erişim tanımının bağlı olmadığı bu koleksiyon kalıcı olarak silinsin mi? Eserler ve dosyalar silinmez.'))) return;
    try {
      await api(`/api/admin/collections/${encodeURIComponent(collection.id)}`, { method: 'DELETE' });
      clearDirty();
      toast(t('Koleksiyon silindi; eserler ve dosyalar korunuyor.'));
      navigate('/admin/collections');
      await load(true);
    } catch (error) {
      toast(t(error.message === 'collection_not_empty'
        ? 'Koleksiyon boş değil; önce eserleri çıkarın.'
        : error.message === 'collection_has_grants'
          ? 'Koleksiyona bağlı erişim tanımı var; kalıcı silme yapılamaz.'
          : 'Koleksiyon silinemedi.'));
    }
  }

  function renderCollections() {
    const warning = warningForRoute(state.route);
    const allCollections = (state.data?.collections || []).filter(collection => !warning || warning.matches(collection));
    const status = collectionStatusForRoute(state.route);
    const needle = state.query.trim().toLocaleLowerCase('tr');
    const collections = allCollections.filter((collection) => {
      if (status === 'active' && collection.archived_at) return false;
      if (status === 'archived' && !collection.archived_at) return false;
      return !needle || String(collection.title || '').toLocaleLowerCase('tr').includes(needle);
    });
    const countOf = (list, wanted) => list.filter((collection) => Boolean(collection.archived_at) === wanted).length;
    const statusChips = [
      ['', `${t('Tümü')} ${allCollections.length}`],
      ['active', `${t('Aktif')} ${countOf(allCollections, false)}`],
      ['archived', `${t('Arşivde')} ${countOf(allCollections, true)}`],
    ];
    const createForm = el('form', { class: 'adm-inline-form' },
      el('label', { class: 'adm-field' }, el('span', { text: t('Yeni koleksiyon') }),
        el('input', { name: 'title', required: true, maxlength: '160', placeholder: t('Örn. Tıp Fakültesi') })),
      el('label', { class: 'adm-field' }, el('span', { text: t('Görünürlük') }),
        el('select', { name: 'visibility' },
          el('option', { value: 'tenant', text: t('Kuruma açık') }),
          el('option', { value: 'public', text: t('Herkese açık') }),
          el('option', { value: 'private', text: t('Özel') }))),
      el('button', { class: 'adm-btn primary', type: 'submit', text: t('Koleksiyon oluştur') }));
    createForm.id = 'adminCollectionForm';
    createForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(createForm);
      try {
        await api('/api/admin/collections', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: String(data.get('title') || '').trim(), visibility: data.get('visibility') }),
        });
        clearDirty(); toast(t('Koleksiyon oluşturuldu.'));
        createForm.reset();
        state.showCollectionForm = false;
        await load(true);
      } catch (error) {
        toast(error.message === 'title required' ? t('Koleksiyon adı gerekli.') : t('Koleksiyon oluşturulamadı.'));
      }
    });
    return el('div', { class: 'adm-page' },
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('LIBREAD / YÖNETİM') }),
          el('h1', { text: t('Koleksiyonlar') }),
          el('p', { class: 'adm-lede', text: t('Koleksiyonlar eserleri gruplar; koleksiyon kapsamlı erişim tanımı bu eserlere erişimi belirler.') })),
        el('div', { class: 'adm-page-actions' },
          el('button', {
            class: 'adm-btn primary', type: 'button', id: 'adminNewCollection', 'aria-expanded': String(Boolean(state.showCollectionForm)),
            text: `+ ${t('Koleksiyon oluştur')}`,
            onclick: () => { state.showCollectionForm = !state.showCollectionForm; render(); if (state.showCollectionForm) document.querySelector('#adminCollectionForm input[name="title"]')?.focus(); },
          }))),
      scopeBanner(),
      warningBanner(),
      state.showCollectionForm ? el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Yeni koleksiyon') })), createForm) : null,
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Koleksiyon listesi') }),
          el('span', { class: 'adm-hint', text: `${collections.length} / ${allCollections.length}` })),
        el('div', { class: 'adm-toolbar' },
          el('label', { class: 'adm-search' },
            el('span', { class: 'sr-only', text: t('Koleksiyon ara') }),
            el('input', {
              type: 'search', placeholder: t('Koleksiyon adı ara'), value: state.query, 'data-keep-focus': 'collections-search',
              oninput: (event) => { state.query = event.target.value; render(); },
            }))),
        el('div', { class: 'adm-chips' }, statusChips.map(([value, label]) => el('button', {
          type: 'button', class: `adm-chip${status === value ? ' active' : ''}`, 'aria-pressed': String(status === value),
          text: label, onclick: () => goTo(adminUrl(state.route.path, { warning: state.route.query.get('warning'), status: value })),
        }))),
        el('p', { class: 'adm-hint', text: t('Arşivleme mevcut kullanıcı erişimini kaldırmaz; koleksiyon aktif listelerden ve yeni erişim tanımı atamalarından çıkar. Eserler, dosyalar ve erişim tanımı kayıtları korunur. Kalıcı silme yalnız boş ve hiçbir erişim tanımının bağlı olmadığı koleksiyonda yapılır.') }),
        collections.length ? el('div', { class: 'adm-table-wrap' },
          el('table', { class: 'adm-table' },
            el('thead', null, el('tr', null,
              el('th', { text: t('Koleksiyon') }), el('th', { text: t('Görünürlük') }), el('th', { text: t('Eser') }), el('th', { text: t('Erişim tanımı') }), el('th', { text: t('Durum') }), el('th', { text: '' }))),
            el('tbody', null, collections.map((collection) => {
              const grants = (state.grants || []).filter((grant) => grant.scope_type === 'collection' && String(grant.scope_id) === String(collection.id));
              const archived = Boolean(collection.archived_at);
              const deletable = !archived && Number(collection.item_count || 0) === 0 && grants.length === 0;
              return el('tr', { class: archived ? 'adm-row-archived' : '' },
                el('td', null, el('a', { class: 'adm-row-title', href: `/admin/collections/${collection.id}`, 'data-link': true, text: collection.title }),
                  collection.shared ? el('span', { class: 'adm-pill', text: t('Ortak katalog') }) : null),
                el('td', { text: visibilityLabel(collection.visibility) }),
                el('td', null, el('a', { class: 'adm-row-link', href: `/admin/collections/${collection.id}`, 'data-link': true, 'aria-label': `${collection.title}: ${t('Eser')}`, text: String(collection.item_count || 0) })),
                el('td', null, el('a', { class: 'adm-row-link', href: `/admin/collections/${collection.id}`, 'data-link': true, 'aria-label': `${collection.title}: ${t('Erişim tanımı')}`, text: String(grants.length) })),
                el('td', { text: archived ? t('Arşivde') : t('Aktif') }),
                el('td', { class: 'adm-nowrap' },
                  collection.shared ? null : el('button', {
                    class: 'adm-btn', type: 'button',
                    text: archived ? t('Arşivden çıkar') : t('Arşivle'),
                    onclick: () => setCollectionArchived(collection, !archived),
                  }),
                  deletable && !collection.shared ? el('button', {
                    class: 'adm-btn danger', type: 'button', text: t('Kalıcı sil'),
                    onclick: () => deleteCollection(collection),
                  }) : null,
                  el('a', { class: 'adm-row-link', href: `/admin/collections/${collection.id}`, 'data-link': true, text: t('Ayrıntı') })));
            }))))
          : (allCollections.length
            ? placeholder(t('Eşleşen koleksiyon yok.'), t('Aramayı veya durum süzgecini değiştirin.'))
            : placeholder(t('Koleksiyon yok.'), t('İlk koleksiyonu “Koleksiyon oluştur” düğmesiyle ekleyin.')))));
  }

  function collectionDetail(route) {
    const collection = collectionById(route.params.id);
    if (!collection) return placeholder(t('Koleksiyon bulunamadı.'), t('Bu koleksiyon bu kurumun kapsamında değil.'));
    const works = state.data?.works || [];
    const members = works.filter((work) => (work.collection_ids || []).map(String).includes(String(collection.id)));
    const memberIds = new Set(members.map((work) => String(work.id)));
    const query = String(state.draft.collectionQuery || '').toLocaleLowerCase('tr');
    const shared = Boolean(collection.shared);
    const mayChange = !shared || canEditShared();
    const candidates = works.filter((work) => !memberIds.has(String(work.id))
      && (!shared || work.shared)
      && (!query || String(work.title).toLocaleLowerCase('tr').includes(query))).slice(0, 50);
    const grants = (state.grants || []).filter((grant) => grant.scope_type === 'collection' && String(grant.scope_id) === String(collection.id));

    const rename = el('form', { class: 'adm-inline-form' },
      el('label', { class: 'adm-field grow' }, el('span', { text: t('Koleksiyon adı') }),
        el('input', { name: 'title', value: collection.title, maxlength: '160', required: true })),
      el('button', { class: 'adm-btn', type: 'submit', text: t('Adı kaydet') }));
    rename.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(rename);
      try {
        await api(`/api/admin/collections/${encodeURIComponent(collection.id)}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: String(data.get('title') || '').trim() }),
        });
        clearDirty(); toast(t('Koleksiyon güncellendi.'));
        await load(true);
      } catch { toast(t('Koleksiyon güncellenemedi.')); }
    });
    const search = el('input', {
      type: 'search', placeholder: t('Eser ara'), value: state.draft.collectionQuery || '',
      oninput: (event) => { state.draft.collectionQuery = event.target.value; render(); },
    });
    const select = el('select', { 'aria-label': t('Eser seç') },
      candidates.length ? candidates.map((work) => el('option', { value: work.id, text: work.title }))
        : el('option', { value: '', text: t('Eklenecek eser yok') }));
    return el('div', { class: 'adm-page' },
      el('div', { class: 'adm-back-row' }, el('a', { class: 'adm-back', href: '/admin/collections', 'data-link': true }, el('span', { html: icon('back') }), t('Koleksiyonlar'))),
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('Koleksiyon ayrıntısı') }),
          el('h1', { text: collection.title }),
          el('p', { class: 'adm-lede', text: `${members.length} ${t('eser')} · ${visibilityLabel(collection.visibility)}${collection.archived_at ? ` · ${t('Arşivde')}` : ''}` })),
        shared ? null : el('div', { class: 'adm-actions' },
          el('button', {
            class: 'adm-btn', type: 'button', text: collection.archived_at ? t('Arşivden çıkar') : t('Arşivle'),
            onclick: () => setCollectionArchived(collection, !collection.archived_at),
          }),
          !collection.archived_at && Number(collection.item_count || 0) === 0 && !state.grants?.some((grant) => grant.scope_type === 'collection' && String(grant.scope_id) === String(collection.id))
            ? el('button', { class: 'adm-btn danger', type: 'button', text: t('Kalıcı sil'), onclick: () => deleteCollection(collection) })
            : null)),
      shared
        ? el('section', { class: 'adm-card', id: 'sharedCollectionNote' }, el('div', { class: 'adm-card-head' }, el('h2', { text: t('Ortak katalog') })), el('p', { class: 'adm-hint', text: sharedNote() }))
        : el('section', { class: 'adm-card' }, el('div', { class: 'adm-card-head' }, el('h2', { text: t('Koleksiyon bilgisi') })), rename),
      members.length && !shared ? permPanel(`collection:${collection.id}`, { collection_id: collection.id }, `${t('Koleksiyondaki tüm eserlerin izinleri')} (${members.length})`) : null,
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Eserler') }), el('span', { class: 'adm-hint', text: `${members.length}` })),
        members.length ? el('ul', { class: 'adm-list' }, members.map((work) => el('li', null,
          el('a', { href: `/admin/works/${work.id}`, 'data-link': true, text: work.title }),
          el('span', { class: 'adm-badges' }, badgesFor(work)),
          !mayChange ? null : el('button', {
            class: 'adm-mini', type: 'button', text: t('Çıkar'),
            onclick: async () => {
              try {
                await api(`/api/admin/collections/${encodeURIComponent(collection.id)}/items/${encodeURIComponent(work.id)}`, { method: 'DELETE' });
                clearDirty(); toast(t('Eser koleksiyondan çıkarıldı; eser silinmedi.'));
                await load(true);
              } catch { toast(t('İşlem tamamlanamadı')); }
            },
          }))))
          : placeholder(t('Koleksiyon boş.'), mayChange ? t('Aşağıdan eser ekleyin.') : ''),
        !mayChange ? null : el('div', { class: 'adm-inline-form' }, search, select,
          el('button', {
            class: 'adm-btn primary', type: 'button', text: t('Ekle'),
            onclick: async () => {
              if (!select.value) return;
              try {
                await api(`/api/admin/collections/${encodeURIComponent(collection.id)}/items`, {
                  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workId: select.value }),
                });
                clearDirty(); toast(t('Eser koleksiyona eklendi.'));
                delete state.draft.collectionQuery;
                await load(true);
              } catch { toast(t('İşlem tamamlanamadı')); }
            },
          }))),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' },
          el('h2', { text: t('Erişime etkisi') }), el('span', { class: 'adm-hint', text: `${grants.length} ${t('erişim tanımı')}` })),
        grants.length ? el('div', { class: 'adm-table-wrap' },
          el('table', { class: 'adm-table' },
            el('thead', null, el('tr', null, el('th', { text: t('Kime verildi?') }), el('th', { text: t('Durum') }), el('th', { text: t('Kapsadığı eser') }))),
            el('tbody', null, grants.map((grant) => el('tr', null,
              el('td', { text: subjectLabel(grant) }),
              el('td', null, el('span', { class: `adm-dotstate ${grantStateOf(grant)}`, text: grantStateLabel(grantStateOf(grant)) })),
              el('td', { text: `${members.filter((work) => grantMatchesBook(grant, work)).length} ${t('eser')}` }))))))
          : placeholder(t('Bu koleksiyona bağlı erişim tanımı yok.'), t('Koleksiyon için erişim tanımı oluşturmak için Erişim bölümünü kullanın.')),
        el('p', { class: 'adm-hint', text: t('Koleksiyona eser eklemek, koleksiyon kapsamlı erişim tanımının kapsamını büyütür; erişim tanımı kaydı silinmez veya değiştirilmez. Çıkarmak kapsamı daraltır.') })));
  }

  // ---------- files ----------
  function renderFiles() {
    const works = state.data?.works || [];
    const rows = [];
    for (const work of works) for (const asset of work.assets || []) rows.push({ work, asset, format: String(asset.format).toLowerCase() });
    const warning = warningForRoute(state.route);
    const needle = state.query.trim().toLocaleLowerCase('tr');
    const filtered = rows.filter((row) => {
      if (warning && !warning.matches(row.asset)) return false;
      if (needle && !`${row.work.title} ${row.work.publisher || ''} ${row.work.language || ''}`.toLocaleLowerCase('tr').includes(needle)) return false;
      if (state.format && state.format !== 'missing' && state.format !== 'restricted' && row.format !== state.format) return false;
      if (state.format === 'missing' && row.asset.storage_key) return false;
      if (state.format === 'restricted' && row.asset.access_status === 'open') return false;
      return true;
    });
    const chips = [
      ['', `${rows.length} ${t('dosya')}`],
      ['pdf', `PDF ${rows.filter((row) => row.format === 'pdf').length}`],
      ['epub', `EPUB ${rows.filter((row) => row.format === 'epub').length}`],
      ['missing', `${t('Depolama kaydı yok')} ${rows.filter((row) => !row.asset.storage_key).length}`],
      ['restricted', `${t('İçerik kısıtlı')} ${rows.filter((row) => row.asset.access_status !== 'open').length}`],
    ];
    return el('div', { class: 'adm-page' },
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('LIBREAD / YÖNETİM') }),
          el('h1', { text: t('Dosyalar ve formatlar') }),
          el('p', { class: 'adm-lede', text: t('Her satır gerçek bir dosya kaydından gelir. “Depolama kaydı var”, dosyanın depoda kayıtlı olduğunu gösterir; açılıp açılmadığını doğrulamaz.') }))),
      scopeBanner(),
      warningBanner(),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-toolbar' },
          el('label', { class: 'adm-search' },
            el('span', { class: 'sr-only', text: t('Eser veya dosya ara') }),
            el('input', {
              type: 'search', placeholder: t('Eser adı, yayıncı veya dil ara'), value: state.query, 'data-keep-focus': 'files-search',
              oninput: (event) => { state.query = event.target.value; render(); },
            })),
          el('span', { class: 'adm-hint', text: `${filtered.length} / ${rows.length}` })),
        el('div', { class: 'adm-chips' }, chips.map(([value, label]) => el('button', {
          type: 'button', class: `adm-chip${state.format === value ? ' active' : ''}`, 'aria-pressed': String(state.format === value),
          text: label, onclick: () => goTo(adminUrl(state.route.path, { warning: state.route.query.get('warning'), format: value })),
        }))),
        filtered.length ? el('div', { class: 'adm-table-wrap' },
          el('table', { class: 'adm-table' },
            el('thead', null, el('tr', null,
              el('th', { text: t('Eser') }), el('th', { text: t('Dil') }), el('th', { text: t('Format') }), el('th', { text: t('Depolama') }),
              el('th', { text: t('Sayfa') }), el('th', { text: t('İçerik') }))),
            el('tbody', null, filtered.map(({ work, asset, format }) => el('tr', null,
              el('td', null, el('a', { class: 'adm-row-title', href: `/admin/works/${work.id}`, 'data-link': true, text: work.title })),
              el('td', { text: work.language ? String(work.language).toUpperCase() : '—' }),
              el('td', null, el('span', { class: `adm-badge ${format}`, text: format.toUpperCase() })),
              el('td', null, el('span', { class: `adm-state ${asset.storage_key ? 'ok' : 'warn'}`, text: asset.storage_key ? t('Depolama kaydı var') : t('Depolama kaydı yok') })),
              el('td', { text: asset.page_count ? String(asset.page_count) : '—' }),
              el('td', { text: accessLabel(asset.access_status) }))))))
          : placeholder(t('Eşleşen dosya yok.'), t('Filtreyi değiştirin.'))));
  }

  // ---------- users ----------
  const userViews = createUserViews({
    el, t, api, toast, roleLabel, clearDirty,
    groupName: (id) => groupById(id)?.name,
    userGrantCount: (user) => (state.grants || []).filter((grant) => (grant.subject_type === 'user' && String(grant.subject_id) === String(user.id))
      || (grant.subject_type === 'group' && (user.group_ids || []).map(String).includes(String(grant.subject_id)))).length,
    rerender: () => render(),
    reload: () => load(true),
  });

  function renderUsers() {
    const groups = state.data?.groups || [];
    const tab = userTabForRoute(state.route);
    return el('div', { class: 'adm-page' },
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('LIBREAD / YÖNETİM') }),
          el('h1', { text: t('Kullanıcılar, gruplar ve erişim') }),
          el('p', { class: 'adm-lede', text: t('Yalnız bu kurumun kullanıcıları ve erişim tanımları. Başka kurumun kaydı görünmez.') }))),
      scopeBanner(),
      el('div', { class: 'adm-tabs', role: 'tablist', 'aria-label': t('Erişim bölümleri') },
        [['users', 'Kullanıcılar'], ['groups', 'Gruplar'], ['grants', 'Erişim tanımları']].map(([key, label]) => el('button', {
          type: 'button', class: `adm-tab${key === tab ? ' active' : ''}`, role: 'tab', 'aria-selected': String(key === tab),
          text: t(label), onclick: () => goTo(adminUrl('/admin/users', { tab: key === 'users' ? '' : key })),
        }))),
      tab === 'users' ? userViews.usersTab() : tab === 'groups' ? groupsPanel(groups) : grantsPanel());
  }

  function groupsPanel(groups) {
    const users = state.data?.users || [];
    const form = el('form', { class: 'adm-inline-form' },
      el('label', { class: 'adm-field' }, el('span', { text: t('Yeni grup') }),
        el('input', { name: 'name', required: true, maxlength: '120', placeholder: t('Örn. Tıp Fakültesi') })),
      el('button', { class: 'adm-btn primary', type: 'submit', text: t('Grup oluştur') }));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      try {
        await api('/api/groups', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: String(data.get('name') || '').trim() }) });
        clearDirty(); toast(t('Grup oluşturuldu.'));
        form.reset();
        await load(true);
      } catch (error) { toast(error.message); }
    });
    return el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' }, el('h2', { text: t('Gruplar') })),
      form,
      groups.length ? el('ul', { class: 'adm-list groups' }, groups.map((group) => {
        const members = users.filter((user) => (user.group_ids || []).map(String).includes(String(group.id)));
        const email = el('input', { type: 'email', placeholder: t('Üye e-postası'), 'aria-label': t('Üye e-postası') });
        return el('li', { class: 'adm-group' },
          el('div', { class: 'adm-group-head' }, el('strong', { text: group.name }), el('span', { class: 'adm-hint', text: `${members.length} ${t('üye')}` })),
          members.length ? el('div', { class: 'adm-badges' }, members.map((user) => el('span', { class: 'adm-tag', text: user.display_name || user.email })))
            : el('span', { class: 'adm-hint', text: t('Üye yok.') }),
          el('div', { class: 'adm-inline-form tight' }, email,
            el('button', {
              class: 'adm-btn', type: 'button', text: t('Üye ekle'),
              onclick: async () => {
                if (!email.value.trim()) return;
                try {
                  await api(`/api/groups/${encodeURIComponent(group.id)}/members`, {
                    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email.value.trim() }),
                  });
                  clearDirty(); toast(t('Üye eklendi.'));
                  email.value = '';
                  await load(true);
                } catch (error) { toast(error.message); }
              },
            })));
      })) : placeholder(t('Grup yok.'), t('Gruplar toplu erişim tanımlamak için kullanılır.')));
  }

  function grantsPanel() {
    const users = state.data?.users || [];
    const groups = state.data?.groups || [];
    const collections = state.data?.collections || [];
    // shared collections are granted through the LibEdge subscription bridge, not from this form
    const activeCollections = collections.filter((collection) => !collection.archived_at && !collection.shared);
    const works = state.data?.works || [];
    const subjectType = state.draft.grantSubject || 'group';
    const scopeType = state.draft.grantScope || 'collection';
    const form = el('form', { class: 'adm-form wide' });
    const subjectField = subjectType === 'user'
      ? el('select', { name: 'subject' }, users.map((user) => el('option', { value: user.id, text: `${user.display_name} · ${user.email}` })))
      : subjectType === 'group'
        ? el('select', { name: 'subject' }, groups.map((group) => el('option', { value: group.id, text: group.name })))
        : el('input', { type: 'hidden', name: 'subject', value: '' });
    const scopeField = scopeType === 'collection'
      ? el('select', { name: 'scope' }, activeCollections.map((collection) => el('option', { value: collection.id, text: collection.title })))
      : scopeType === 'title'
        ? el('select', { name: 'scope' }, works.map((work) => el('option', { value: work.id, text: work.title })))
        : ['publisher', 'subject'].includes(scopeType)
          ? el('input', { name: 'scope', required: true, placeholder: scopeType === 'publisher' ? t('Yayıncı adı') : t('Konu adı') })
          : el('input', { type: 'hidden', name: 'scope', value: '' });
    form.append(
      el('label', null, el('span', { text: t('Kime') }),
        el('select', { onchange: (event) => { state.draft.grantSubject = event.target.value; render(); } },
          el('option', { value: 'group', text: t('Grup'), selected: subjectType === 'group' }),
          el('option', { value: 'user', text: t('Kullanıcı'), selected: subjectType === 'user' }),
          el('option', { value: 'tenant', text: t('Tüm kurum'), selected: subjectType === 'tenant' }))),
      el('label', null, el('span', { text: t('Kapsam') }),
        el('select', { onchange: (event) => { state.draft.grantScope = event.target.value; render(); } },
          el('option', { value: 'collection', text: t('Koleksiyon'), selected: scopeType === 'collection' }),
          el('option', { value: 'title', text: t('Eser'), selected: scopeType === 'title' }),
          el('option', { value: 'publisher', text: t('Yayıncı'), selected: scopeType === 'publisher' }),
          el('option', { value: 'subject', text: t('Konu'), selected: scopeType === 'subject' }),
          el('option', { value: 'all', text: t('Tüm yayınlar'), selected: scopeType === 'all' }))),
      el('label', null, el('span', { text: subjectType === 'user' ? t('Kullanıcı') : subjectType === 'group' ? t('Grup') : t('Kurum') }), subjectField),
      el('label', null, el('span', { text: t('Kapsam değeri') }), scopeField),
      el('div', { class: 'adm-form-actions' },
        el('button', { class: 'adm-btn primary', type: 'submit', text: t('Erişim tanımı ekle') })));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const body = {
        subjectType,
        subjectGroup: subjectType === 'group' ? String(data.get('subject') || '') : undefined,
        subjectEmail: subjectType === 'user' ? (userById(data.get('subject'))?.email || '') : undefined,
        scopeType,
        scopeId: ['collection', 'title'].includes(scopeType) ? String(data.get('scope') || '') : null,
        scopeKey: ['publisher', 'subject'].includes(scopeType) ? String(data.get('scope') || '').trim() : null,
      };
      try {
        await api('/api/grants', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        clearDirty(); toast(t('Erişim tanımı eklendi.'));
        await load(true);
      } catch (error) { toast(error.message || t('Erişim tanımı eklenemedi.')); }
    });
    const onlyActive = grantStatusForRoute(state.route) === 'active';
    const all = state.grants || [];
    const grants = onlyActive ? all.filter((grant) => grantStateOf(grant) === 'active') : all;
    return el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' }, el('h2', { text: t('Erişim tanımları') }), el('span', { class: 'adm-hint', text: onlyActive ? `${grants.length} / ${all.length}` : `${grants.length}` })),
      state.grantsFailed ? el('p', { class: 'adm-hint', role: 'alert', text: t('Erişim tanımları okunamadı; listedeki boşluk “tanım yok” anlamına gelmez. Sayfayı yenileyin.') }) : null,
      onlyActive ? el('div', { class: 'adm-toolbar adm-filter-note', role: 'status' },
        el('strong', { text: t('Yalnız şu an geçerli erişim tanımları gösteriliyor.') }),
        el('a', { class: 'adm-btn', href: adminUrl('/admin/users', { tab: 'grants' }), 'data-link': true, text: t('Tümünü göster') })) : null,
      form,
      el('div', { class: 'adm-table-wrap' },
        el('table', { class: 'adm-table' },
          el('thead', null, el('tr', null,
            el('th', { text: t('Kime verildi?') }), el('th', { text: t('Kapsam') }), el('th', { text: t('Durum') }), el('th', { text: t('Bitiş') }), el('th', { text: '' }))),
          el('tbody', null, grants.length ? null : el('tr', null, el('td', { colspan: '5', class: 'adm-hint', text: state.grantsFailed ? t('Okunamadı') : onlyActive ? t('Şu an geçerli erişim tanımı yok.') : t('Henüz erişim tanımı yok.') })),
            grants.map((grant) => el('tr', null,
            el('td', { text: subjectLabel(grant) }),
            el('td', { text: scopeLabel(grant) }),
            el('td', null, el('span', { class: `adm-dotstate ${grantStateOf(grant)}`, text: grantStateLabel(grantStateOf(grant)) })),
            el('td', { text: grant.valid_to ? formatDate(grant.valid_to) : '—' }),
            el('td', null, el('button', {
              class: 'adm-mini danger', type: 'button', text: t('Sil'),
              onclick: async () => {
                try {
                  await api(`/api/grants/${encodeURIComponent(grant.id)}`, { method: 'DELETE' });
                  clearDirty(); toast(t('Erişim tanımı silindi.'));
                  await load(true);
                } catch { toast(t('Erişim tanımı silinemedi.')); }
              },
            }))))))));
  }

  function renderUserDetail(route) {
    const user = userById(route.params.id);
    if (!user) {
      const missing = () => placeholder(t('Kullanıcı bulunamadı.'), t('Bu kullanıcı bu kurumun kapsamında değil.'));
      const holder = el('div', null, el('p', { class: 'adm-hint', text: t('Yükleniyor…') }));
      userViews.find(route.params.id).then((found) => {
        if (state.route?.params.id !== route.params.id || userById(found.id)) return;
        state.data.users.push(found);
        render();
      }).catch(() => holder.replaceChildren(missing()));
      return holder;
    }
    const groups = (user.group_ids || []).map((id) => groupById(id)).filter(Boolean);
    const grants = (state.grants || []).filter((grant) => (grant.subject_type === 'user' && String(grant.subject_id) === String(user.id))
      || (grant.subject_type === 'group' && (user.group_ids || []).map(String).includes(String(grant.subject_id))));
    const works = state.data?.works || [];
    const select = el('select', { 'aria-label': t('Eser seç') }, works.map((work) => el('option', { value: work.id, text: work.title })));
    const diagnosis = state.diagnosis?.userId === user.id ? state.diagnosis : null;
    const result = el('div', { class: 'adm-diagnosis', 'aria-live': 'polite' },
      diagnosis ? diagnosisBlock(diagnosis.body)
        : el('p', { class: 'adm-hint', text: t('Bir eser seçip bu kullanıcının erişim durumunu görün.') }));
    return el('div', { class: 'adm-page' },
      el('div', { class: 'adm-back-row' }, el('a', { class: 'adm-back', href: '/admin/users', 'data-link': true }, el('span', { html: icon('back') }), t('Kullanıcılar'))),
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('Kullanıcı ayrıntısı') }),
          el('h1', { text: user.display_name || user.email }),
          el('p', { class: 'adm-lede', text: user.email }))),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Hesap') })),
        definition([['Ad', user.display_name], ['E-posta', user.email], ['Rol', roleLabel(user.role)], ['Kimlik', user.id]])),
      userViews.accountCard(user.id),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Gruplar') }), el('span', { class: 'adm-hint', text: `${groups.length}` })),
        groups.length ? el('div', { class: 'adm-badges' }, groups.map((group) => el('span', { class: 'adm-tag', text: group.name })))
          : el('p', { class: 'adm-hint', text: t('Kullanıcı hiçbir grupta değil.') })),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Erişim tanımları') }), el('span', { class: 'adm-hint', text: `${grants.length}` })),
        grants.length ? el('div', { class: 'adm-table-wrap' },
          el('table', { class: 'adm-table' },
            el('thead', null, el('tr', null, el('th', { text: t('Kaynak') }), el('th', { text: t('Kapsam') }), el('th', { text: t('Durum') }))),
            el('tbody', null, grants.map((grant) => el('tr', null,
              el('td', { text: grant.subject_type === 'user' ? t('Doğrudan') : `${t('Grup')}: ${subjectLabel(grant)}` }),
              el('td', { text: scopeLabel(grant) }),
              el('td', null, el('span', { class: `adm-dotstate ${grantStateOf(grant)}`, text: grantStateLabel(grantStateOf(grant)) })))))))
          : el('p', { class: 'adm-hint', text: t('Doğrudan veya grup üzerinden erişim tanımı yok.') })),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Erişim teşhisi') })),
        el('div', { class: 'adm-inline-form' }, select,
          el('button', {
            class: 'adm-btn', type: 'button', text: t('Teşhis et'),
            onclick: async () => {
              if (!select.value) return;
              result.textContent = t('Hesaplanıyor…');
              try {
                const body = await api(`/api/admin/access-diagnosis?userId=${encodeURIComponent(user.id)}&workId=${encodeURIComponent(select.value)}`);
                state.diagnosis = { userId: user.id, body };
                render();
              } catch (error) { result.textContent = error.message; }
            },
          })),
        result));
  }

  // ---------- settings ----------
  function ensureSettings() {
    if (state.settingsLoading || state.settingsLoaded) return;
    state.settingsLoading = true;
    Promise.all([
      api('/api/admin/ai').then((ai) => ({ ai })).catch((error) => ({ error })),
      api('/api/admin/translation-settings').then((translation) => ({ translation })).catch((error) => ({ error })),
      api('/api/admin/local-documents').then((value) => ({ value })).catch((error) => ({ error })),
      api('/api/admin/audit').then((rows) => ({ rows: rows || [] })).catch(() => ({ rows: [] })),
    ]).then(([aiResult, translationResult, localResult, auditResult]) => {
      state.aiError = aiResult.error || null;
      state.ai = aiResult.ai || null;
      state.translationError = translationResult.error || null;
      state.translation = translationResult.translation || null;
      state.localDocsError = localResult.error || null;
      state.localDocs = localResult.value || null;
      state.settingsAudit = auditResult.rows || [];
      state.settingsLoading = false;
      state.settingsLoaded = true;
      if (state.route?.name === 'admin.settings') render();
    });
  }

  function renderSettings() {
    ensureSettings();
    if (!state.settingsLoaded) {
      return el('div', { class: 'adm-page' }, el('p', { class: 'adm-hint', text: t('Yükleniyor…') }));
    }
    const ai = state.ai;
    const translation = state.translation;
    const localDocs = state.localDocs;
    const settingsTab = settingsTabForRoute(state.route);
    const draft = state.draft.settings || {};
    const value = (key, fallback) => (draft[key] !== undefined ? draft[key] : fallback);
    const setDraft = (key, next) => { state.draft.settings = { ...(state.draft.settings || {}), [key]: next }; };
    const aiForm = ai ? (() => {
      const form = el('form', { class: 'adm-form', id: 'adminAiForm' },
        el('label', { class: 'adm-check' },
          el('input', { type: 'checkbox', id: 'adminAiEnabled', name: 'enabled', checked: value('enabled', ai.effective.enabled), disabled: !ai.envEnabled }),
          el('span', { text: t('Açıklama ve özet özelliği açık') })),
        ai.envEnabled ? null : el('p', { class: 'adm-hint', text: t('Sunucuda kapalı: yapılandırma eksik ya da LIBREAD_AI_ENABLED açık değil. Panelden açılamaz.') }),
        el('label', null, el('span', { text: t('Kullanıcı / dakika') }),
          el('input', { id: 'adminPerMinute', name: 'perMinute', type: 'number', min: '1', max: String(ai.ceilings?.perMinute || ''), required: true, value: value('perMinute', ai.effective.perMinute) })),
        el('label', null, el('span', { text: t('Kullanıcı / gün') }),
          el('input', { id: 'adminPerUserDay', name: 'perUserDay', type: 'number', min: '1', max: String(ai.ceilings?.perUserDay || ''), required: true, value: value('perUserDay', ai.effective.perUserDay) })),
        el('label', null, el('span', { text: t('Toplam / gün') }),
          el('input', { id: 'adminPerGlobalDay', name: 'perGlobalDay', type: 'number', min: '1', max: String(ai.ceilings?.perGlobalDay || ''), required: true, value: value('perGlobalDay', ai.effective.perGlobalDay) })),
        el('p', { class: 'adm-hint' }, el('span', { text: `${t('Sunucu sınırları')}: ${ai.ceilings?.perMinute ?? '—'} ${t('kullanıcı/dk')} · ${ai.ceilings?.perUserDay ?? '—'} ${t('kullanıcı/gün')} · ${ai.ceilings?.perGlobalDay ?? '—'} ${t('toplam/gün')}` })),
        el('fieldset', { class: 'adm-fieldset' },
          el('legend', { text: t('İzinli koleksiyonlar') }),
          el('div', { class: 'adm-checks', id: 'adminCollections' }, (ai.collections || []).map((collection) => el('label', { class: 'adm-check' },
            el('input', { type: 'checkbox', name: 'collection', value: collection.id, checked: value('collectionIds', ai.effective.collectionIds || []).includes(collection.id) }),
            el('span', { text: collection.title }))))),
        el('p', { class: 'adm-hint', text: t('Hesap numarası, erişim anahtarı ve model adı sunucuda tutulur; burada gösterilmez ve değiştirilemez.') }),
        el('div', { class: 'adm-form-actions' }, el('button', { class: 'adm-btn primary', id: 'saveAdmin', type: 'submit', text: t('Kaydet') })));
      form.addEventListener('change', (event) => {
        const name = event.target.name;
        if (!name) return;
        if (name === 'collection') {
          const current = new Set(value('collectionIds', ai.effective.collectionIds || []));
          if (event.target.checked) current.add(event.target.value); else current.delete(event.target.value);
          setDraft('collectionIds', [...current]);
        } else if (name === 'enabled') setDraft('enabled', event.target.checked);
        else setDraft(name, Number(event.target.value));
      });
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const payload = {
          enabled: data.get('enabled') === 'on',
          perMinute: Number(data.get('perMinute')), perUserDay: Number(data.get('perUserDay')),
          perGlobalDay: Number(data.get('perGlobalDay')), collectionIds: data.getAll('collection').map(String),
        };
        try {
          await api('/api/admin/ai', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
          delete state.draft.settings;
          state.settingsLoaded = false;
          clearDirty(); toast(t('Kaydedildi'));
          ensureSettings();
          render();
          onSettingsChanged?.();
        } catch { toast(t('Geçersiz değer. Sınırları ve koleksiyon seçimini kontrol edin.')); }
      });
      return form;
    })() : null;

    const translationForm = translation ? (() => {
      const draft = state.draft.translation || {};
      const tval = (key, fallback) => (draft[key] !== undefined ? draft[key] : fallback);
      const form = el('form', { class: 'adm-form', id: 'adminTranslationForm' },
        el('label', { class: 'adm-check' },
          el('input', { type: 'checkbox', id: 'adminTranslationEnabled', name: 'enabled', checked: tval('enabled', translation.effective.enabled), disabled: !translation.envEnabled }),
          el('span', { text: t('Çeviri özelliği açık') })),
        translation.envEnabled ? null : el('p', { class: 'adm-hint', text: t('Sunucuda kapalı: çeviri yapılandırması ya da TRANSLATION_ENABLED açık değil. Panelden açılamaz.') }),
        el('p', { class: 'adm-hint', text: t('Varsayılan kapalıdır. Yalnızca platform yöneticisi açabilir; sağlayıcı anahtarı sunucuda kalır.') }),
        el('label', null, el('span', { text: t('Kullanıcı / dakika') }),
          el('input', { id: 'adminTranslationPerMinute', name: 'perMinute', type: 'number', min: '1', max: String(translation.ceilings?.perMinute || ''), required: true, value: tval('perMinute', translation.effective.perMinute) })),
        el('label', null, el('span', { text: t('Kullanıcı / gün') }),
          el('input', { id: 'adminTranslationPerUserDay', name: 'perUserDay', type: 'number', min: '1', max: String(translation.ceilings?.perUserDay || ''), required: true, value: tval('perUserDay', translation.effective.perUserDay) })),
        el('label', null, el('span', { text: t('Toplam / gün') }),
          el('input', { id: 'adminTranslationPerGlobalDay', name: 'perGlobalDay', type: 'number', min: '1', max: String(translation.ceilings?.perGlobalDay || ''), required: true, value: tval('perGlobalDay', translation.effective.perGlobalDay) })),
        el('label', null, el('span', { text: t('Kullanıcı denemesi / gün') }),
          el('input', { id: 'adminTranslationUserAttempts', name: 'perUserAttemptsDay', type: 'number', min: '1', max: String(translation.ceilings?.perUserAttemptsDay || ''), required: true, value: tval('perUserAttemptsDay', translation.effective.perUserAttemptsDay) })),
        el('label', null, el('span', { text: t('Toplam deneme / gün') }),
          el('input', { id: 'adminTranslationGlobalAttempts', name: 'perGlobalAttemptsDay', type: 'number', min: '1', max: String(translation.ceilings?.perGlobalAttemptsDay || ''), required: true, value: tval('perGlobalAttemptsDay', translation.effective.perGlobalAttemptsDay) })),
        el('p', { class: 'adm-hint', text: t('Deneme sınırı, iptal/hata/timeout sonrası sağlayıcı çağrılarının sınırsız tekrarlanmasını engeller; kullanım kotası iade edilir, deneme sayısı edilmez.') }),
        el('div', { class: 'adm-form-actions' }, el('button', { class: 'adm-btn primary', type: 'submit', text: t('Kaydet') })));
      form.addEventListener('change', (event) => {
        const name = event.target.name;
        if (!name) return;
        state.draft.translation = {
          ...(state.draft.translation || {}),
          [name]: name === 'enabled' ? event.target.checked : Number(event.target.value),
        };
      });
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const body = {
          enabled: data.get('enabled') === 'on',
          perMinute: Number(data.get('perMinute')),
          perUserDay: Number(data.get('perUserDay')),
          perGlobalDay: Number(data.get('perGlobalDay')),
          perUserAttemptsDay: Number(data.get('perUserAttemptsDay')),
          perGlobalAttemptsDay: Number(data.get('perGlobalAttemptsDay')),
        };
        try {
          await api('/api/admin/translation-settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
          delete state.draft.translation;
          state.settingsLoaded = false;
          toast(t('Kaydedildi'));
          ensureSettings();
          render();
          onSettingsChanged?.();
        } catch {
          toast(t('Çeviri ayarı kaydedilemedi. Sınırları kontrol edin.'));
        }
      });
      return form;
    })() : null;
    function translationUsageSummary(settings) {
      const summary = settings.usageSummary || {};
      const history = (settings.usage || []).filter((row) => row.scope === 'global').slice(0, 7);
      const todayUsers = (settings.usage || [])
        .filter((row) => row.scope === 'user' && row.day === summary.day)
        .sort((a, b) => Number(b.used || 0) - Number(a.used || 0))
        .slice(0, 10);
      const measured = summary.measured === true;
      const metric = (label, value) => el('li', null, el('span', { text: label }), el('strong', { text: value }));
      const userTable = el('div', { class: 'adm-table-wrap' }, el('table', { class: 'adm-table' },
        el('thead', null, el('tr', null, el('th', { text: t('Kullanıcı') }), el('th', { text: t('Başarılı') }), el('th', { text: t('Deneme') })))),
        el('tbody', null, todayUsers.map((row) => el('tr', null,
          el('td', { text: userById(row.subject)?.display_name || userById(row.subject)?.email || String(row.subject || '').slice(0, 8) }),
          el('td', { text: String(row.used ?? 0) }),
          el('td', { text: String(row.attempts ?? 0) })))));
      const historyTable = el('div', { class: 'adm-table-wrap' },
        el('table', { class: 'adm-table' },
          el('thead', null, el('tr', null,
            el('th', { text: t('Gün') }), el('th', { text: t('Başarılı') }), el('th', { text: t('Deneme') }), el('th', { text: t('Hata') }), el('th', { text: t('Ortalama gecikme') }))),
          el('tbody', null, history.map((row) => {
            const average = Number(row.samples || 0) > 0
              ? `${Math.round(Number(row.latency_ms || 0) / Number(row.samples))} ms`
              : t('Ölçüm yok');
            const measuredRow = Number(row.samples || 0) > 0;
            return el('tr', null,
              el('td', { text: row.day }),
              el('td', { text: String(row.used ?? 0) }),
              el('td', { text: String(row.attempts ?? 0) }),
              el('td', { text: measuredRow ? String(row.failures ?? 0) : t('Ölçüm yok') }),
              el('td', { text: average }));
          }))));
      const failures = measured ? String(summary.failures ?? 0) : t('Ölçüm yok');
      const timeouts = measured ? String(summary.timeouts ?? 0) : t('Ölçüm yok');
      return el('div', { class: 'adm-translation-usage', id: 'adminTranslationUsage' },
        el('h3', { text: t('Bugünkü çeviri kullanımı') }),
        el('ul', { class: 'adm-list' },
          metric(t('Başarılı'), String(summary.successful ?? 0)),
          metric(t('Deneme'), String(summary.attempts ?? 0)),
          metric(t('Kalan genel kota'), String(summary.remaining?.global ?? 0)),
          metric(t('Kalan genel deneme'), String(summary.remaining?.globalAttempts ?? 0)),
          metric(t('Kullanıcı başına kota (her kullanıcı)'), `${summary.remaining?.perUserDay ?? '—'} / ${summary.remaining?.perUserAttemptsDay ?? '—'}`),
          metric(t('Hata'), failures),
          metric(t('Zaman aşımı'), timeouts),
          metric(t('Ortalama gecikme'), summary.averageLatencyMs == null ? t('Ölçüm yok') : `${summary.averageLatencyMs} ms`)),
        el('p', { class: 'adm-hint', text: t('Yalnız sayaçlar ve gecikme toplamı tutulur; seçili metin, çeviri, dosya adı veya yol kaydedilmez. Ölçüm başlamadan önceki günler “Ölçüm yok” görünür; geçmiş günler uydurulmaz.') }),
        el('h4', { text: t('Bugün kullanıcı bazında kullanım') }),
        todayUsers.length ? userTable : el('p', { class: 'adm-hint', text: t('Bugün kullanıcı bazında kullanım yok.') }),
        history.length ? historyTable : el('p', { class: 'adm-hint', text: t('Geçmiş ölçüm yok.') }));
    }

    const localToggle = localDocs ? el('form', { class: 'adm-form' },
      el('div', { class: 'adm-toggle-row' },
        el('div', null,
          el('strong', { text: t('Kullanıcılar kendi PDF ve EPUB belgelerini cihazlarında okuyabilir.') }),
          el('p', { class: 'adm-hint', text: localDocs.enabled
            ? t('Belgelerim açık; cihazdaki belgeler ve notlar yerel kalır.')
            : t('Belgelerim kapalı. Kapatmak cihazdaki belge ve notları silmez.') })),
        el('label', { class: 'adm-switch' },
          el('input', { type: 'checkbox', name: 'enabled', checked: localDocs.enabled }),
          el('span', { class: 'adm-switch-track', 'aria-hidden': 'true' }),
          el('span', { class: 'adm-switch-text', text: localDocs.enabled ? t('Açık') : t('Kapalı') }))),
      el('p', { class: 'adm-hint', text: t('Kullanıcının yerel dosyaları ve notları yönetici tarafından görüntülenemez.') }),
      el('div', { class: 'adm-form-actions' }, el('button', { class: 'adm-btn primary', type: 'submit', text: t('Belgelerim ayarını kaydet') }))) : null;
    localToggle?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const enabled = localToggle.querySelector('[name="enabled"]').checked;
      try {
        await api('/api/admin/local-documents', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled }) });
        state.settingsLoaded = false;
        clearDirty(); toast(t('Kaydedildi'));
        ensureSettings();
        render();
        onSettingsChanged?.();
      } catch { toast(t('Belgelerim ayarı kaydedilemedi.')); }
    });

    const usage = ai?.usage || {};
    const today = Array.isArray(usage.days) ? usage.days[0] : null;
    const top = Array.isArray(usage.topToday) ? usage.topToday : [];
    // The server counts per UTC day and lists days newest first, so the first row is the latest day with
    // any use, not necessarily today. Say which day it is, in UTC, instead of calling an older row "today".
    const usageDayText = (row) => {
      const utcToday = new Date().toISOString().slice(0, 10);
      const line = (r) => `${r.day} · ${r.total ?? 0} ${t('istek')} · ${r.users ?? 0} ${t('kullanıcı')}`;
      if (row && row.day === utcToday) return `${t('Bugün')} (UTC ${utcToday}): ${line(row)}`;
      if (row) return `${t('Bugün')} (UTC ${utcToday}): ${t('kullanım kaydı yok.')} ${t('Son kayıt')}: ${line(row)}`;
      return `${t('Bugün')} (UTC ${utcToday}): ${t('kullanım kaydı yok.')}`;
    };
    // Settings history keeps the before/after summary: "what changed" is the useful part of
    // an audit row here, and the payload is already counts and booleans (no secrets).
    const detailSummary = (detail) => {
      const before = detail?.before || {};
      const after = detail?.after || {};
      const parts = [];
      if (after.enabled !== undefined) parts.push(`${t('ayar açık')}: ${before.enabled ? t('evet') : t('hayır')} → ${after.enabled ? t('evet') : t('hayır')}`);
      if (after.perGlobalDay !== undefined) parts.push(`${t('toplam/gün')}: ${before.perGlobalDay ?? '—'} → ${after.perGlobalDay}`);
      if (after.collectionIds !== undefined) parts.push(`${t('koleksiyon')}: ${(before.collectionIds || []).length} → ${(after.collectionIds || []).length}`);
      return parts.join(' · ');
    };
    const auditRows = (state.settingsAudit || []).map((row) => ({
      at: row.at || row.created_at, actor: row.actor_email || row.actor || '—',
      action: row.action, detail: detailSummary(row.detail),
    }));
    // Name, e-mail and tenant as the old panel showed them; the name is left out when it is
    // only the address again, and an unnamed user falls back to the id the server sent.
    const usageLabel = (row) => {
      const name = row.display_name && row.display_name !== row.email ? row.display_name : null;
      const parts = [name, row.email, row.tenant_slug].filter(Boolean);
      return parts.length ? parts.join(' · ') : String(row.user_id || '').slice(0, 8);
    };
    const auditTable = auditRows.length ? el('div', { class: 'adm-table-wrap' },
      el('table', { class: 'adm-table' },
        el('thead', null, el('tr', null, el('th', { text: t('Zaman') }), el('th', { text: t('Kullanıcı') }), el('th', { text: t('İşlem') }), el('th', { text: t('Ayrıntı') }))),
        el('tbody', null, auditRows.map((row) => el('tr', null,
          el('td', { class: 'adm-nowrap', text: formatDate(row.at) }),
          el('td', { text: row.actor }),
          el('td', { text: actionLabel(row.action) }),
          el('td', { text: row.detail || '—' }))))))
      : placeholder(t('Henüz değişiklik yok.'), '');
    return el('div', { class: 'adm-page' },
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('LIBREAD / YÖNETİM') }),
          el('h1', { text: t('Özellik ayarları') }),
          el('p', { class: 'adm-lede', text: t('Platform genelindeki okuyucu özelliklerini yönetin.') }))),
      scopeBanner(),
      el('div', { class: 'adm-tabs', role: 'tablist', 'aria-label': t('Ayar bölümleri') },
        [['features', 'Özellikler'], ['usage', 'Kullanım'], ['changes', 'Değişiklikler']].map(([key, label]) => el('button', {
          type: 'button', class: `adm-tab${key === settingsTab ? ' active' : ''}`, role: 'tab', 'aria-selected': String(key === settingsTab),
          text: t(label), onclick: () => goTo(adminUrl('/admin/settings', { tab: key === 'features' ? '' : key })),
        }))),
      settingsTab === 'features' ? el('div', { class: 'adm-tabpanel' },
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Yapay zekâ açıklama ve özet') }),
          el('span', { class: `adm-state ${ai?.active ? 'ok' : 'warn'}`, text: ai?.active ? t('Açık ve çalışıyor') : t('Kapalı') })),
        ai ? null : el('div', { class: 'adm-empty' },
          el('p', { class: 'adm-empty-title', text: t('Bu ayarlar yalnızca platform yöneticisine açık.') }),
          el('p', { class: 'adm-empty-text', text: t('Kurum yöneticisi kendi kapsamındaki kullanıcı, grup ve erişim tanımlarını yönetebilir; platform geneli özellikleri değiştiremez. Yapay zekâ sunucuda yapılandırılmamışsa bu bölüm kapalı görünür.') })),
        aiForm),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Çeviri') }),
          el('span', { class: `adm-state ${translation?.active ? 'ok' : 'warn'}`, text: translation?.active ? t('Açık ve çalışıyor') : t('Kapalı') })),
        translation ? el('div', null, translationForm, translationUsageSummary(translation)) : placeholder(t('Çeviri ayarı okunamadı.'), t('Çeviri varsayılan kapalıdır ve yalnızca platform yöneticisine açıktır.'))),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Belgelerim') })),
        localToggle || placeholder(t('Belgelerim ayarı okunamadı.'), t('Güvenli varsayılan kapalı; ayar yalnızca platform yöneticisine açık.')))) : null,
      settingsTab === 'usage' ? (ai ? el('div', { class: 'adm-tabpanel' },
      el('section', { class: 'adm-card', id: 'adminUsage' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Bugünkü kullanım') })),
        el('p', { class: 'adm-hint', id: 'adminUsageDay', text: usageDayText(today) }),
        top.length ? el('ul', { class: 'adm-list', id: 'adminTop' }, top.map((row) => el('li', null,
          el('strong', { text: String(row.used ?? 0) }), el('span', { text: usageLabel(row) }))))
          : null)
        ) : placeholder(t('Kullanım yalnızca platform yöneticisine açık.'), t('Kurum yöneticisi platform geneli yapay zekâ kullanımını göremez.'))) : null,
      settingsTab === 'changes' ? el('div', { class: 'adm-tabpanel' },
      el('section', { class: 'adm-card', id: 'adminAudit' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Son değişiklikler') })),
        auditTable)) : null);
  }

  // ---------- system ----------
  function ensureSystem() {
    if (!state.data || state.systemLoading || state.system) return;
    state.systemLoading = true;
    Promise.all([api('/api/config').catch(() => null), api('/api/health').catch(() => null),
      state.data?.scope?.platform ? api('/api/admin/ops-status').catch(() => null) : Promise.resolve(null)])
      .then(([config, health, ops]) => { state.system = { config, health, ops }; })
      .finally(() => { state.systemLoading = false; if (state.route?.name === 'admin.system') render(); });
  }

  function renderSystem() {
    ensureSystem();
    const config = state.system?.config;
    const health = state.system?.health;
    const works = state.data?.works || [];
    const assets = works.flatMap((work) => work.assets || []);
    // Three states, never mixed: still loading, read, or could not be read. A value that has not arrived
    // yet must not look like "Demo" or "no response".
    const loading = !state.system;
    const shown = (value) => (loading ? t('Yükleniyor…') : (value ?? t('Okunamadı')));
    return el('div', { class: 'adm-page' },
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('LIBREAD / YÖNETİM') }),
          el('h1', { text: t('Sistem ve yedek') }),
          el('p', { class: 'adm-lede', text: getLang() === 'en' ? 'Values read from the running process.' : 'Çalışan süreçten okunan değerler.' }))),
      scopeBanner(),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Çalışan sürüm') })),
        definition([
          ['Sürüm', shown(config?.version)], ['Kod SHA', shown(config?.buildSha)],
          ['Çalışma modu', shown(health ? (health.mode === 'db' ? t('Veritabanı') : t('Demo')) : null)],
          ['Sağlık', shown(health ? (health.ok ? t('Yanıt veriyor') : t('Yanıt yok')) : null)],
          ['Kurum kimliği', state.data?.tenant?.id],
        ])),
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Kapsam sayıları') })),
        definition([
          ['Eser', String(works.length)], ['Dosya', String(assets.length)],
          ['Koleksiyon', String(state.data?.collections?.length || 0)], ['Kullanıcı', String(state.data?.users?.length || 0)],
        ])),
      renderBackupStatus());
  }

  function renderBackupStatus() {
    const label = (tr, en) => getLang() === 'en' ? en : tr;
    const ops = state.system?.ops;
    const describe = (record, kind) => {
      if (!record || record.state !== 'recorded') return label('Doğrulanabilir kayıt yok', 'No verifiable record');
      const status = record.status === 'failed' ? label('Başarısız', 'Failed') : label('Başarılı', 'Successful');
      const scope = kind === 'backup'
        ? (record.scope === 'offsite' ? label('Sunucu dışı kopya doğrulandı', 'Offsite copy verified') : label('Yalnız yerel kopya', 'Local copy only'))
        : (record.scope === 'production' ? label('Tanımlı kontroller', 'Configured checks') : label('Sınırlı kontroller', 'Limited checks'));
      return `${status} · ${formatDate(record.completedAt)} · ${scope}${record.stale ? label(' · Eski kayıt', ' · Stale record') : ''}`;
    };
    return el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' }, el('h2', { text: t('Yedek ve geri yükleme') })),
      !state.data?.scope?.platform ? el('p', { text: label('Yedek durumunu yalnız platform yöneticisi görüntüleyebilir.', 'Only platform administrators can view backup status.') })
        : !state.system ? el('p', { role: 'status', text: t('Yükleniyor…') })
        : !ops ? el('p', { role: 'alert', text: label('Yedek durum bilgisi alınamadı.', 'Backup status could not be retrieved.') })
        : !ops.configured ? el('p', { role: 'status', text: label(
          'Yedek durum kaynağı bağlı değil. Bu, yedeğin başarısız olduğu anlamına gelmez; yalnızca bu sayfanın yedek durumunu okuyamadığını gösterir. Yedeklerin çalıştığını sunucuyu yöneten kişiden doğrulayın ve durum kaynağını sunucu ayarlarında tanımlayın.',
          'The backup status source is not connected. This does not mean the backup failed; it only means this page cannot read backup status. Ask whoever runs the server to confirm backups are running, and to configure the status source in the server settings.') })
        : el('div', null,
          definition([
            [label('Son başarılı yedek', 'Last successful backup'), describe(ops.backup, 'backup')],
            [label('Son geri yükleme testi', 'Latest restore test'), describe(ops.restore, 'restore')],
          ]),
          el('p', { class: 'adm-hint', text: ops.restoreMatchesLatestBackup
            ? label('Geri yükleme kaydı son yedekle aynı arşive ait; test sonucu yukarıda gösterilir.', 'The restore record refers to the latest backup archive; its result is shown above.')
            : label('Son yedeğe ait bir geri yükleme testi doğrulanamadı.', 'A restore test for the latest backup could not be verified.') })),
      el('p', { class: 'adm-hint', text: label(
        'Son başarı kaydı, sonraki yedek denemelerinin sonucunu göstermez. Yedek 36 saatten, geri yükleme testi 30 günden eskiyse işaretlenir. R2 kitap içeriklerinin yedeklendiği anlamına gelmez.',
        'The last success record does not show later backup attempts. Backups older than 36 hours and restore tests older than 30 days are marked stale. This does not imply that R2 book content is backed up.') }));
  }

  // ---------- audit ----------
  function auditQuery(cursor = null) {
    const filters = state.auditFilters || {};
    const params = new URLSearchParams({ limit: '25' });
    if (filters.from) params.set('from', `${filters.from}T00:00:00.000Z`);
    if (filters.to) params.set('to', `${filters.to}T23:59:59.999Z`);
    if (filters.actorId) params.set('actorId', filters.actorId);
    if (filters.action && filters.action !== 'changes') params.set('action', filters.action);
    // The server leaves reading events out itself; the client filter below stays for an older server.
    if (filters.action === 'changes') params.set('scope', 'changes');
    if (cursor) params.set('cursor', cursor);
    return `/api/admin/activity?${params.toString()}`;
  }

  function ensureAudit() {
    if (state.auditLoading || state.auditEvents) return;
    loadAudit(null, { reset: true });
  }

  // The default "administrative changes" view asks the server for scope=changes, so pages stay full. An older
  // server ignores that, so the same events are dropped here as well; a page that held only reading events
  // would look empty with a live "next" button, so such pages are skipped (up to MAX_AUDIT_SKIPS).
  const MAX_AUDIT_SKIPS = 8;
  function loadAudit(cursor = null, { reset = false, push = false } = {}) {
    if (state.auditLoading) return;
    state.auditLoading = true;
    state.auditError = null;
    if (push) state.auditCursorStack = [...(state.auditCursorStack || []), state.auditCursor || null];
    const hideReads = state.auditFilters?.action === 'changes';
    const fetchPage = async (at, skipped) => {
      const response = await api(auditQuery(at));
      const events = response.events || [];
      const shown = hideReads ? events.filter((event) => !READ_ACTIONS.has(event.action)) : events;
      if (hideReads && !shown.length && response.nextCursor && skipped < MAX_AUDIT_SKIPS) return fetchPage(response.nextCursor, skipped + 1);
      // The cursor the run STARTED from, not the last page skipped: "Önceki sayfa" must reload this run
      // (and land on the same page again), never a read-only page inside it, or it would jump forward again.
      state.auditCursor = cursor;
      state.auditHidden = events.length - shown.length;
      state.auditEvents = shown;
      state.auditNextCursor = response.nextCursor || null;
      // Gave up skipping: say so instead of pretending the log ended.
      state.auditSkipLimit = hideReads && !shown.length && Boolean(response.nextCursor);
    };
    fetchPage(cursor, 0)
      .then(() => { if (reset) state.auditCursorStack = []; })
      .catch((error) => { state.auditError = error; state.auditEvents = []; state.auditNextCursor = null; })
      .finally(() => { state.auditLoading = false; if (state.route?.name === 'admin.audit') render(); });
  }

  function renderAudit() {
    ensureAudit();
    const filters = state.auditFilters || {};
    const users = state.data?.users || [];
    const filterForm = el('form', { class: 'adm-form adm-audit-filters', id: 'adminAuditFilters' },
      el('label', null, el('span', { text: t('Başlangıç') }),
        el('input', { id: 'adminAuditFrom', type: 'date', value: filters.from || '' })),
      el('label', null, el('span', { text: t('Bitiş') }),
        el('input', { id: 'adminAuditTo', type: 'date', value: filters.to || '' })),
      el('label', null, el('span', { text: t('Kullanıcı') }),
        el('select', { id: 'adminAuditActor' },
          el('option', { value: '', text: t('Tüm kullanıcılar'), selected: !filters.actorId }),
          users.map((user) => el('option', { value: user.id, text: user.display_name || user.email, selected: user.id === filters.actorId })))),
      el('label', null, el('span', { text: t('İşlem türü') }),
        el('select', { id: 'adminAuditAction' },
          [['changes', 'Yönetim değişiklikleri'], ['', 'Tüm kayıtlar'], ['collection.', 'Koleksiyon'], ['work.', 'Eser'], ['grant.', 'Erişim tanımı'], ['book.', 'Kitap görüntüleme ve indirme'], ['translation.', 'Çeviri']]
            .map(([value, label]) => el('option', { value, text: t(label), selected: filters.action === value })))),
      el('div', { class: 'adm-form-actions' },
        el('button', { class: 'adm-btn primary', type: 'submit', text: t('Filtrele') }),
        el('button', {
          class: 'adm-btn', type: 'button', text: t('Temizle'),
          onclick: () => { state.auditFilters = { from: '', to: '', actorId: '', action: 'changes' }; state.auditEvents = null; state.auditNextCursor = null; state.auditCursorStack = []; render(); },
        })));
    filterForm.addEventListener('submit', (event) => {
      event.preventDefault();
      state.auditFilters = {
        from: document.getElementById('adminAuditFrom').value,
        to: document.getElementById('adminAuditTo').value,
        actorId: document.getElementById('adminAuditActor').value,
        action: document.getElementById('adminAuditAction').value,
      };
      state.auditEvents = null;
      state.auditNextCursor = null;
      state.auditCursorStack = [];
      loadAudit(null, { reset: true });
    });
    return el('div', { class: 'adm-page' },
      el('header', { class: 'adm-page-head' },
        el('div', null,
          el('p', { class: 'adm-eyebrow', text: t('LIBREAD / YÖNETİM') }),
          el('h1', { text: t('İşlem geçmişi') }),
          el('p', { class: 'adm-lede', text: t('Bu kurumun denetim kayıtları. Tarih, kullanıcı ve işlem türüyle filtreleyin; sayfalar (zaman, kayıt) anahtarıyla ilerler, böylece eşit zamanlı kayıtlar atlanmaz veya tekrarlanmaz.') }))),
      scopeBanner(),
      el('section', { class: 'adm-card' }, filterForm),
      el('section', { class: 'adm-card' },
        filters.action === 'changes' ? el('p', { class: 'adm-hint', id: 'adminAuditNote', text: t('Yönetim değişiklikleri gösteriliyor; kitap görüntüleme ve indirme kayıtları gizli. Hepsini görmek için işlem türünü “Tüm kayıtlar” yapın.') }) : null,
        state.auditSkipLimit ? el('p', { class: 'adm-hint', id: 'adminAuditSkipNote', text: t('Bu aralıkta yalnızca kitap görüntüleme ve indirme kayıtları var; “Sonraki sayfa” ile devam edin.') }) : null,
        state.auditError ? errorPanel(state.auditError)
          : state.auditEvents ? activityTable(state.auditEvents)
            : el('p', { class: 'adm-hint', text: t('Yükleniyor…') }),
        el('div', { class: 'adm-form-actions' },
          el('button', {
            class: 'adm-btn', type: 'button', text: t('Önceki sayfa'),
            disabled: !state.auditCursorStack?.length,
            onclick: () => {
              const stack = [...(state.auditCursorStack || [])];
              const previous = stack.pop() || null;
              state.auditCursorStack = stack;
              loadAudit(previous);
            },
          }),
          el('button', {
            class: 'adm-btn', type: 'button', text: t('Sonraki sayfa'),
            disabled: !state.auditNextCursor,
            onclick: () => loadAudit(state.auditNextCursor, { push: true }),
          }))));
  }

  // ---------- render ----------
  function render() {
    const route = state.route;
    if (!root || !route || route.area !== 'admin') return;
    setChrome(route);
    tenantLine.textContent = state.data?.tenant?.name ? `${t('Kurum')}: ${state.data.tenant.name}` : '';
    roleLine.textContent = state.data?.scope?.platform ? t('Platform yöneticisi') : t('Kurum yöneticisi');
    let body;
    if (state.error) body = errorPanel(state.error);
    else if (!state.data) body = el('p', { class: 'adm-hint', text: t('Yükleniyor…') });
    else if (route.name === 'admin.overview') body = renderOverview();
    else if (route.name === 'admin.works') body = renderWorks();
    else if (route.name === 'admin.workNew') body = renderWorkNew();
    else if (route.name === 'admin.work') body = workDetail(route);
    else if (route.name === 'admin.collections') body = renderCollections();
    else if (route.name === 'admin.collection') body = collectionDetail(route);
    else if (route.name === 'admin.files') body = renderFiles();
    else if (route.name === 'admin.users') body = renderUsers();
    else if (route.name === 'admin.user') body = renderUserDetail(route);
    else if (route.name === 'admin.settings') body = renderSettings();
    else if (route.name === 'admin.system') body = renderSystem();
    else if (route.name === 'admin.audit') body = renderAudit();
    else body = placeholder(t('Sayfa bulunamadı.'), '');
    // Typing in a search box redraws the page; keep the caret where it was instead of dropping the focus.
    const active = document.activeElement;
    const keep = active && content.contains(active) ? active.dataset?.keepFocus : null;
    const caret = keep ? [active.selectionStart, active.selectionEnd] : null;
    content.replaceChildren(body);
    if (keep) {
      const next = content.querySelector(`[data-keep-focus="${keep}"]`);
      if (next) { next.focus(); if (caret?.[0] != null) { try { next.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ } } }
    }
  }

  function show(route) {
    const samePage = state.route?.name === route.name && state.route?.params?.id === route.params.id;
    if (state.route?.name !== route.name) state.showCollectionForm = false;
    state.route = route;
    state.routeUrl = `${window.location.pathname}${window.location.search}`;
    // The format filter lives in the address, so back/forward and a reload restore it; the search text does not.
    state.format = formatForRoute(route);
    const key = `${route.name}:${route.params.id || ''}:${route.query?.get('warning') || ''}`;
    if (state.lastKey !== key) {
      state.lastKey = key;
      state.query = '';
      if (route.name === 'admin.work' || route.name === 'admin.collection') state.section = 'record';
      state.diagnosis = null;
      state.activity = null;
      state.selected = new Set();
      state.perm = null;
      userViews.forget();
    }
    document.body.classList.add('admin-mode');
    root.hidden = false;
    // A filter change inside the same list keeps the scroll position; a new page starts at the top.
    if (!samePage) window.scrollTo({ top: 0 });
    renderNav();
    render();
    if (!state.data) load().catch(() => {});
    // The lists are kept between visits, but the library can change them (a deleted book, a new
    // upload) while the panel is hidden: coming back from outside re-reads them.
    else if (state.stale) { state.stale = false; load(true).catch(() => {}); }
    if (route.name === 'admin.settings') ensureSettings();
    if (route.name === 'admin.system') ensureSystem();
    if (route.name === 'admin.audit') ensureAudit();
  }

  function hide() {
    document.body.classList.remove('admin-mode');
    root.hidden = true;
    state.stale = true;
    state.route = null;
    state.routeUrl = '';
    state.formDirty = false;
  }

  refreshButton?.addEventListener('click', () => {
    state.auditEvents = null;
    state.auditError = null;
    state.system = null;
    state.activity = null;
    state.settingsLoaded = false;
    state.settingsLoading = false;
    load(true).catch(() => {});
    if (state.route?.name === 'admin.settings') ensureSettings();
    if (state.route?.name === 'admin.system') ensureSystem();
    if (state.route?.name === 'admin.audit') ensureAudit();
  });

  return {
    show,
    hide,
    refreshLanguage: () => {
      if (!state.route) return;
      // A language change is a repaint, not a navigation: keep every unsaved field and
      // selection, and keep state.formDirty so the leave guard still applies.
      const snapshot = state.formDirty ? captureFormValues() : null;
      render();
      if (snapshot) restoreFormValues(snapshot);
    },
    get route() { return state.route; },
  };

  function captureFormValues() {
    return [...content.querySelectorAll('form')].map((form) => [...form.querySelectorAll('input, select, textarea')].map((field) => ({
      name: field.name,
      type: field.type,
      value: field.type === 'file' ? '' : field.value,
      checked: field.type === 'checkbox' || field.type === 'radio' ? field.checked : undefined,
      selected: field.tagName === 'SELECT' ? [...field.options].map((option) => option.selected) : undefined,
    })));
  }

  function restoreFormValues(snapshot) {
    const forms = [...content.querySelectorAll('form')];
    snapshot.forEach((fields, formIndex) => {
      const form = forms[formIndex];
      if (!form) return;
      const current = [...form.querySelectorAll('input, select, textarea')];
      fields.forEach((saved, fieldIndex) => {
        const field = current[fieldIndex]
          || (saved.name ? [...form.querySelectorAll(`[name="${CSS.escape(saved.name)}"]`)].find((item) => item.type === saved.type) : null);
        if (!field || field.type === 'file') return;
        if (saved.selected) {
          [...field.options].forEach((option, index) => { option.selected = saved.selected[index] === true; });
        } else if (field.type === 'checkbox' || field.type === 'radio') {
          field.checked = saved.checked === true;
        } else {
          field.value = saved.value;
        }
      });
    });
  }
}
