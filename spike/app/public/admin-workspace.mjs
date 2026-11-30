// Admin workspace: collections, work formats and access diagnosis.
// All reads/writes go through the existing authenticated admin routes; access
// diagnosis uses the same diagnoseAccess() result the reader enforces.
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

  async function api(path, options = {}) {
    const response = await fetch(path, { cache: 'no-store', ...options });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || t('İşlem tamamlanamadı'));
    return body;
  }

  function errorText(error) {
    const message = String(error?.message || '');
    if (message === 'title required') return t('Koleksiyon adı gerekli.');
    if (/not found/i.test(message)) return t('Koleksiyon veya eser bulunamadı.');
    return message;
  }

  function setTab(name) {
    for (const button of modal.querySelectorAll('[data-aw-tab]')) {
      const active = button.dataset.awTab === name;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    }
    for (const panel of [collectionsEl, worksEl, accessEl]) {
      panel.hidden = panel.id !== `aw${name[0].toUpperCase()}${name.slice(1)}`;
    }
  }

  function collectionName(id) {
    return (data.collections || []).find((collection) => String(collection.id) === String(id))?.title || String(id);
  }

  function renderCollections() {
    collectionsEl.replaceChildren();
    const note = document.createElement('p');
    note.className = 'login-hint';
    note.textContent = t('Koleksiyon düzenleme: oluşturma, yeniden adlandırma ve eser ekleme/çıkarma açık. Grant’ler otomatik değişmez.');
    collectionsEl.appendChild(note);

    const create = document.createElement('form');
    create.className = 'form-row';
    create.innerHTML = '<label>Yeni koleksiyon<input data-aw-new-title maxlength="160" placeholder="Örn. Tıp Fakültesi" /></label>';
    const createButton = document.createElement('button');
    createButton.className = 'primary'; createButton.type = 'submit'; createButton.textContent = t('Koleksiyon oluştur');
    create.appendChild(createButton);
    create.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = create.querySelector('[data-aw-new-title]');
      try {
        await api('/api/admin/collections', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: input.value.trim() }),
        });
        toast(t('Koleksiyon oluşturuldu.'));
        await load();
      } catch (error) { toast(errorText(error)); }
    });
    collectionsEl.appendChild(create);

    if (!data.collections.length) {
      collectionsEl.appendChild(Object.assign(document.createElement('p'), { textContent: t('Koleksiyon yok.') }));
      return;
    }
    for (const collection of data.collections) {
      const row = document.createElement('div');
      row.className = 'grant-row';
      const input = document.createElement('input');
      input.value = collection.title; input.setAttribute('aria-label', t('Koleksiyon adı'));
      const save = document.createElement('button');
      save.className = 'mini-btn'; save.type = 'button'; save.textContent = t('Adı kaydet');
      save.addEventListener('click', async () => {
        try {
          await api(`/api/admin/collections/${encodeURIComponent(collection.id)}`, {
            method: 'PATCH', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title: input.value.trim() }),
          });
          toast(t('Koleksiyon güncellendi.'));
          await load();
        } catch (error) { toast(errorText(error)); }
      });
      const count = document.createElement('span');
      count.textContent = `${collection.item_count} ${t('eser')} · ${collection.visibility || 'tenant'}`;
      row.append(input, save, count);
      collectionsEl.appendChild(row);
    }
  }

  function assetState(work, format) {
    const asset = (work.assets || []).find((item) => String(item.format).toLowerCase() === format);
    if (!asset) return { present: false, label: `${format.toUpperCase()} ${t('yok')}`, cls: 'missing' };
    if (!asset.storage_key) {
      return { present: true, label: `${format.toUpperCase()} ${t('var · dosya bağlı değil')}`, cls: 'limited' };
    }
    return {
      present: true,
      label: `${format.toUpperCase()} ${t('var · dosya bağlı')}`,
      cls: 'ok',
      access: asset.access_status === 'open' ? t('içerik erişimi açık') : t('içerik erişimi kısıtlı'),
    };
  }

  function renderWorks() {
    worksEl.replaceChildren();
    const note = document.createElement('p');
    note.className = 'login-hint';
    note.textContent = t('Format etiketi yalnız gerçek asset kaydını gösterir; her eser için iki format zorunlu değildir. Kullanıcı erişimi ayrı teşhis sekmesinde gösterilir.');
    worksEl.appendChild(note);
    const table = document.createElement('div');
    table.className = 'admin-table';
    for (const work of data.works) {
      const row = document.createElement('div');
      row.className = 'admin-table-row';
      const title = document.createElement('strong');
      title.textContent = work.title;
      const formats = document.createElement('span');
      formats.className = 'format-tags';
      for (const format of ['pdf', 'epub']) {
        const state = assetState(work, format);
        const badge = document.createElement('span');
        badge.className = `format-tag ${state.cls}`;
        badge.textContent = state.label;
        formats.appendChild(badge);
      }
      const accessValues = ['pdf', 'epub'].map((format) => assetState(work, format).access).filter(Boolean);
      if (accessValues.length) {
        const access = document.createElement('span');
        access.className = 'format-access';
        access.textContent = accessValues.join(' · ');
        formats.appendChild(access);
      }
      const collections = document.createElement('span');
      collections.textContent = (work.collection_ids || []).map(collectionName).join(', ') || t('Koleksiyonsuz');
      const actions = document.createElement('span');
      const select = document.createElement('select');
      select.setAttribute('aria-label', t('Koleksiyon seç'));
      for (const collection of data.collections) select.appendChild(new Option(collection.title, String(collection.id)));
      const add = document.createElement('button');
      add.className = 'mini-btn'; add.type = 'button'; add.textContent = t('Koleksiyona ekle');
      add.addEventListener('click', async () => {
        try {
          await api(`/api/admin/collections/${encodeURIComponent(select.value)}/items`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ workId: work.id }),
          });
          toast(t('Eser koleksiyona eklendi.'));
          await load();
        } catch (error) { toast(errorText(error)); }
      });
      const remove = document.createElement('button');
      remove.className = 'mini-btn'; remove.type = 'button'; remove.textContent = t('Koleksiyondan çıkar');
      remove.addEventListener('click', async () => {
        try {
          await api(`/api/admin/collections/${encodeURIComponent(select.value)}/items/${encodeURIComponent(work.id)}`, { method: 'DELETE' });
          toast(t('Eser koleksiyondan çıkarıldı; eser silinmedi.'));
          await load();
        } catch (error) { toast(errorText(error)); }
      });
      actions.append(select, add, remove);
      row.append(title, formats, collections, actions);
      table.appendChild(row);
    }
    worksEl.appendChild(table);
    const warning = document.createElement('p');
    warning.className = 'login-hint';
    warning.textContent = t('Koleksiyondan çıkarmak eseri veya dosyayı silmez. Koleksiyon kapsamlı grant’ler bu değişiklikten etkilenebilir; grant kaydı otomatik değişmez.');
    worksEl.appendChild(warning);
  }

  function fillSelect(select, rows, label) {
    const previous = select.value;
    select.replaceChildren();
    for (const row of rows) select.appendChild(new Option(label(row), String(row.id)));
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
      data = await api('/api/admin/workspace');
      renderCollections();
      renderWorks();
      renderAccess();
      status.textContent = t('Kurum sınırı: yalnız bu kurum ve global eserler. Global katalog sahipliği değiştirilemez.');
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
      renderDiagnosis(await api(`/api/admin/access-diagnosis?${params}`));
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

  return { open: async () => { openModal(modal, document.getElementById('closeAdminWorkspace')); await load(); } };
}


