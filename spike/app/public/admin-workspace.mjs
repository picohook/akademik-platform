// Read-only first admin workspace for collections, work formats and access diagnosis.
// Mutations are intentionally disabled until the catalogue role grants and write APIs
// are designed; this panel does not bypass the existing auth/tenant rules.
const REASONS = {
  OK: ['Açılabilir', 'Openable'],
  NO_ACTIVE_GRANT: ['Aktif grant yok', 'No active grant'],
  NO_MATCHING_GRANT: ['Bu eser için eşleşen grant yok', 'No grant matches this work'],
  GRANT_NOT_ACTIVE: ['Eşleşen grant aktif değil', 'Matching grant is not active'],
  NEVER_SIGNED_IN: ['Kullanıcı bu kurumda hiç oturum açmamış', 'User has never signed in to this tenant'],
  ACCOUNT_DISABLED: ['Hesap devre dışı', 'Account disabled'],
  MEMBERSHIP_REVOKED: ['Üyelik iptal edilmiş', 'Membership revoked'],
  TENANT_INACTIVE: ['Kurum aktif değil', 'Tenant inactive'],
  WORK_NOT_FOUND: ['Eser bulunamadı', 'Work not found'],
};

export function createAdminWorkspace({ t, openModal, closeModal, toast }) {
  const modal = document.getElementById('adminWorkspaceModal');
  const status = document.getElementById('awStatus');
  const collectionsEl = document.getElementById('awCollections');
  const worksEl = document.getElementById('awWorks');
  const accessEl = document.getElementById('awAccess');
  const userSelect = document.getElementById('awUser');
  const workSelect = document.getElementById('awWork');
  const resultEl = document.getElementById('awDiagnosis');
  let data = null;
  let loading = false;

  const reason = (code) => REASONS[code]?.[document.documentElement.lang === 'en' ? 1 : 0] || code;
  const text = (value) => String(value ?? '');

  function setTab(name) {
    for (const button of modal.querySelectorAll('[data-aw-tab]')) {
      const active = button.dataset.awTab === name;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    }
    for (const panel of [collectionsEl, worksEl, accessEl]) panel.hidden = panel.id !== `aw${name[0].toUpperCase()}${name.slice(1)}`;
  }

  function renderCollections() {
    collectionsEl.replaceChildren();
    const note = document.createElement('p');
    note.className = 'login-hint';
    note.textContent = t('Salt okunur: koleksiyon oluşturma ve eser ekleme/çıkarma API’si henüz yok.');
    collectionsEl.appendChild(note);
    if (!data.collections.length) {
      collectionsEl.appendChild(Object.assign(document.createElement('p'), { textContent: t('Koleksiyon yok.') }));
      return;
    }
    for (const collection of data.collections) {
      const row = document.createElement('div');
      row.className = 'grant-row';
      const label = document.createElement('span');
      label.textContent = `${collection.title} · ${collection.visibility || 'tenant'} · ${collection.item_count} ${t('eser')}`;
      const add = document.createElement('button');
      add.className = 'mini-btn'; add.type = 'button'; add.disabled = true;
      add.textContent = t('Eser ekle'); add.title = t('Yazma API’si yok');
      const remove = document.createElement('button');
      remove.className = 'mini-btn'; remove.type = 'button'; remove.disabled = true;
      remove.textContent = t('Eser çıkar'); remove.title = t('Yazma API’si yok');
      row.append(label, add, remove);
      collectionsEl.appendChild(row);
    }
  }

  function renderWorks() {
    worksEl.replaceChildren();
    const table = document.createElement('div');
    table.className = 'admin-table';
    for (const work of data.works) {
      const row = document.createElement('div');
      row.className = 'admin-table-row';
      const title = document.createElement('strong');
      title.textContent = work.title;
      const formats = document.createElement('span');
      formats.className = 'format-tags';
      const present = new Set((work.assets || []).map((asset) => String(asset.format).toLowerCase()));
      for (const format of ['pdf', 'epub']) {
        const badge = document.createElement('span');
        badge.className = `format-tag ${present.has(format) ? 'ok' : 'missing'}`;
        badge.textContent = present.has(format) ? format.toUpperCase() : `${format.toUpperCase()} ${t('eksik')}`;
        formats.appendChild(badge);
      }
      const collections = document.createElement('span');
      const names = new Map(data.collections.map((collection) => [String(collection.id), collection.title]));
      collections.textContent = (work.collection_ids || []).map((id) => names.get(String(id)) || String(id)).join(', ') || t('Koleksiyonsuz');
      const actions = document.createElement('span');
      const add = document.createElement('button');
      add.className = 'mini-btn'; add.type = 'button'; add.disabled = true;
      add.textContent = t('Koleksiyona ekle'); add.title = t('Yazma API’si yok');
      const remove = document.createElement('button');
      remove.className = 'mini-btn'; remove.type = 'button'; remove.disabled = true;
      remove.textContent = t('Koleksiyondan çıkar'); remove.title = t('Yazma API’si yok');
      actions.append(add, remove);
      row.append(title, formats, collections, actions);
      table.appendChild(row);
    }
    worksEl.appendChild(table);
  }

  function fillSelect(select, rows, label) {
    const previous = select.value;
    select.replaceChildren();
    for (const row of rows) {
      const option = new Option(label(row), String(row.id));
      select.appendChild(option);
    }
    if (previous && [...select.options].some((option) => option.value === previous)) select.value = previous;
  }

  function renderAccess() {
    fillSelect(userSelect, data.users, (user) => `${user.display_name || user.email} · ${user.role}`);
    fillSelect(workSelect, data.works, (work) => `${work.title}${work.language ? ` · ${work.language}` : ''}`);
    resultEl.replaceChildren();
  }

  async function load() {
    if (loading) return;
    loading = true;
    status.textContent = t('Yükleniyor…');
    try {
      const response = await fetch('/api/admin/workspace', { cache: 'no-store' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Yönetim verisi yüklenemedi');
      data = body;
      renderCollections();
      renderWorks();
      renderAccess();
      status.textContent = t('Salt okunur görünüm. Kurum sınırı: yalnız bu kurum ve global eserler.');
    } catch (error) {
      status.textContent = error.message;
      toast(t('Yönetim verisi yüklenemedi.'));
    } finally { loading = false; }
  }

  async function diagnose() {
    if (!userSelect.value || !workSelect.value) return;
    resultEl.textContent = t('Hesaplanıyor…');
    try {
      const params = new URLSearchParams({ userId: userSelect.value, workId: workSelect.value });
      const response = await fetch(`/api/admin/access-diagnosis?${params}`, { cache: 'no-store' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Teşhis alınamadı');
      renderDiagnosis(body);
    } catch (error) { resultEl.textContent = error.message; }
  }

  function renderDiagnosis(body) {
    resultEl.replaceChildren();
    const verdict = document.createElement('div');
    verdict.className = `admin-verdict ${body.decision?.can_open ? 'ok' : 'blocked'}`;
    const strong = document.createElement('strong');
    strong.textContent = reason(body.decision?.reason);
    const detail = document.createElement('span');
    detail.textContent = `${body.user.display_name || body.user.email} · ${body.work.title}`;
    verdict.append(strong, detail);
    resultEl.appendChild(verdict);
    if (body.decision?.hints?.length) {
      const hints = document.createElement('p');
      hints.className = 'login-hint';
      hints.textContent = `${t('İpuçları')}: ${body.decision.hints.map(reason).join(' · ')}`;
      resultEl.appendChild(hints);
    }
    for (const grant of body.grants || []) {
      const row = document.createElement('div');
      row.className = 'admin-table-row';
      const state = document.createElement('span');
      state.textContent = grant.state;
      const scope = document.createElement('span');
      scope.textContent = `${grant.subject_type} · ${grant.scope_type}${grant.scope ? `: ${grant.scope}` : ''}`;
      const covers = document.createElement('span');
      covers.textContent = grant.covers_work === null ? '—' : (grant.covers_work ? t('kapsıyor') : t('kapsamıyor'));
      row.append(state, scope, covers);
      resultEl.appendChild(row);
    }
  }

  for (const button of modal.querySelectorAll('[data-aw-tab]')) {
    button.addEventListener('click', () => setTab(button.dataset.awTab));
  }
  document.getElementById('awDiagnose').addEventListener('click', diagnose);
  document.getElementById('closeAdminWorkspace').addEventListener('click', () => closeModal(modal));
  document.getElementById('adminWorkspaceClose').addEventListener('click', () => closeModal(modal));
  document.getElementById('awRefresh').addEventListener('click', load);
  setTab('collections');

  return {
    open: async () => { openModal(modal, document.getElementById('closeAdminWorkspace')); await load(); },
  };
}
