// Institution user management inside the admin panel: the list, adding and importing
// accounts, and the account actions on a user's page. The server decides who may do
// what (user-admin.mjs); this only shows the controls it says are allowed.
//
// No imports on purpose: the panel passes its helpers in, and the CSV helpers below
// can be tested in Node.

const ADD_ROLES = ['reader', 'librarian', 'publisher', 'admin'];

// A spreadsheet runs a cell that starts with = + - @ as a formula; names come from
// whoever filled in the import file.
export function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

// ";" and a BOM so Turkish Excel opens it in columns with the right letters. The column
// order matches the import file, with the password last.
export function passwordsCsv(rows, header) {
  const lines = [header, ...rows.map((row) => [row.email, row.name || '', row.role || '', row.password])];
  return `﻿${lines.map((line) => line.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

// Excel on Turkish Windows saves "CSV" as windows-1254 unless told otherwise.
export function decodeCsvBytes(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1254').decode(buffer);
  }
}

export function createUserViews({ el, t, api, toast, roleLabel, groupName, userGrantCount, rerender, reload, clearDirty }) {
  let list = { q: '', offset: 0, data: null, error: null, request: 0 };
  // Temporary passwords exist only here, until the administrator closes the card.
  let result = null;

  const send = (path, method, body) => api(path, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
  });

  const download = (name, text) => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const link = el('a', { href: url, download: name });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  // After a change: the list, and the workspace other screens read their users from.
  async function changed() {
    list.data = null;
    clearDirty();
    await reload();
  }

  // Runs an action once; the button stays disabled until the server answers.
  async function run(button, action) {
    if (button.disabled) return;
    button.disabled = true;
    try { await action(); } catch (error) { toast(t(error.message)); } finally { button.disabled = false; }
  }

  function resultCard() {
    if (!result) return null;
    const { created, skipped } = result;
    return el('section', { class: 'adm-card', role: 'status', dataset: { userResult: '1' } },
      el('div', { class: 'adm-card-head' }, el('h2', { text: t('Geçici parolalar') }),
        el('span', { class: 'adm-hint', text: `${created.length}` })),
      created.length ? el('p', { class: 'adm-hint', text: t('Bu parolalar yalnız şimdi gösteriliyor. İndirin veya not edin, kullanıcılara iletin. Kullanıcı girişten sonra parolasını değiştirebilir.') }) : null,
      created.length ? el('div', { class: 'adm-table-wrap' }, el('table', { class: 'adm-table' },
        el('thead', null, el('tr', null, el('th', { text: t('E-posta') }), el('th', { text: t('Geçici parola') }))),
        el('tbody', null, created.map((row) => el('tr', null,
          el('td', { text: row.email }), el('td', null, el('code', { text: row.password }))))))) : null,
      skipped.length ? el('p', { class: 'adm-hint', text: `${t('Aktarılmayan satırlar')}: ${skipped.length}` }) : null,
      skipped.length ? el('ul', { class: 'adm-list' }, skipped.map((row) => el('li', {
        text: `${t('Satır')} ${row.line} · ${row.email || '—'} · ${t(row.reason)}`,
      }))) : null,
      el('div', { class: 'adm-inline-form' },
        created.length ? el('button', {
          class: 'adm-btn primary', type: 'button', text: t('Parolaları CSV indir'),
          onclick: () => download('kullanici-parolalari.csv',
            passwordsCsv(created, [t('E-posta'), t('Ad'), t('Rol'), t('Geçici parola')])),
        }) : null,
        el('button', {
          class: 'adm-btn', type: 'button', text: t('Kapat'),
          onclick: () => {
            if (result.created.length && !window.confirm(t('Parolalar bir daha gösterilmeyecek. Kapatılsın mı?'))) return;
            result = null;
            rerender();
          },
        })));
  }

  const roleSelect = (selected, label) => el('select', { name: 'role', 'aria-label': label },
    ADD_ROLES.map((role) => el('option', { value: role, text: roleLabel(role), selected: role === selected })));

  function addForm() {
    const button = el('button', { class: 'adm-btn primary', type: 'submit', text: t('Kullanıcı ekle') });
    const form = el('form', { class: 'adm-inline-form' },
      el('label', { class: 'adm-field grow' }, el('span', { text: t('E-posta') }),
        el('input', { name: 'email', type: 'email', required: true, maxlength: '254', autocomplete: 'off' })),
      el('label', { class: 'adm-field grow' }, el('span', { text: t('Ad soyad') }),
        el('input', { name: 'name', maxlength: '120', autocomplete: 'off' })),
      el('label', { class: 'adm-field' }, el('span', { text: t('Rol') }), roleSelect('reader', t('Rol'))),
      button);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const data = new FormData(form);
      run(button, async () => {
        const user = await send('/api/admin/users', 'POST', {
          email: data.get('email'), name: data.get('name'), role: data.get('role'),
        });
        // Passwords not yet taken down are kept next to the new one.
        result = { created: [...(result?.created || []), user], skipped: [] };
        toast(t('Kullanıcı eklendi.'));
        await changed();
      });
    });
    return el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' }, el('h2', { text: t('Kullanıcı ekle') })), form);
  }

  function importForm() {
    const file = el('input', { type: 'file', name: 'file', accept: '.csv,.txt,text/csv', 'aria-label': t('CSV dosyası') });
    const text = el('textarea', { name: 'csv', rows: '5', class: 'adm-textarea', 'aria-label': t('Satırları yapıştırın'), placeholder: 'ayse@universite.edu.tr;Ayşe Yılmaz;okuyucu' });
    const button = el('button', { class: 'adm-btn primary', type: 'submit', text: t('Listeyi aktar') });
    const form = el('form', { class: 'adm-import' },
      el('p', { class: 'adm-hint', text: t('Her satır: e-posta; ad soyad; rol (okuyucu, kütüphaneci veya yayıncı; boşsa okuyucu). Bir seferde en fazla 500 kişi. Excel’de “Farklı kaydet → CSV” seçin. Yönetici hesabı listeden açılamaz.') }),
      file, text,
      el('div', { class: 'adm-inline-form' }, button,
        el('button', {
          class: 'adm-btn', type: 'button', text: t('Örnek dosya indir'),
          onclick: () => download('ornek-kullanici-listesi.csv',
            '﻿e-posta;ad soyad;rol\r\nayse@universite.edu.tr;Ayşe Yılmaz;okuyucu\r\n'),
        })));
    file.addEventListener('change', async () => {
      const chosen = file.files?.[0];
      if (!chosen) return;
      if (chosen.size > 150_000) { toast(t('Dosya çok büyük.')); file.value = ''; return; }
      text.value = decodeCsvBytes(await chosen.arrayBuffer());
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!text.value.trim()) { toast(t('Aktarılacak satır bulunamadı.')); return; }
      button.textContent = t('Aktarılıyor…');
      run(button, async () => {
        const body = await send('/api/admin/users/import', 'POST', { csv: text.value });
        result = { created: [...(result?.created || []), ...body.created], skipped: body.skipped };
        toast(`${t('Eklenen kullanıcı')}: ${body.created.length}`);
        await changed();
      }).finally(() => { button.textContent = t('Listeyi aktar'); });
    });
    return el('section', { class: 'adm-card' },
      el('div', { class: 'adm-card-head' }, el('h2', { text: t('Listeden toplu ekle') })), form);
  }

  function usersTab() {
    const forms = el('div', { class: 'adm-stack' });
    const rows = el('tbody');
    const count = el('span', { class: 'adm-hint' });
    const pager = el('div', { class: 'adm-inline-form' });
    const search = el('input', { type: 'search', placeholder: t('Ad veya e-posta ara'), value: list.q });
    let timer = null;

    const paint = () => {
      const data = list.data;
      if (list.error) {
        count.textContent = '';
        rows.replaceChildren(el('tr', null, el('td', { colspan: '5', text: t(list.error) })));
        pager.replaceChildren();
        return;
      }
      if (!data) {
        rows.replaceChildren(el('tr', null, el('td', { colspan: '5', text: t('Yükleniyor…') })));
        return;
      }
      // Built once per render, so typed values survive searching and paging.
      if (!forms.childElementCount) {
        if (data.canManage) forms.append(addForm(), importForm());
        else if (data.managed === 'libedge') forms.append(el('p', { class: 'adm-hint', text: t("Bu kurumun kullanıcıları LibEdge'den yönetilir.") }));
        else if (data.managed === 'off') forms.append(el('p', { class: 'adm-hint', text: t('Bu kurulumda kullanıcı yönetimi kapalı.') }));
      }
      count.textContent = `${data.total}`;
      rows.replaceChildren(...(data.users.length ? data.users.map((user) => el('tr', null,
        el('td', null, el('a', { class: 'adm-row-title', href: `/admin/users/${user.id}`, 'data-link': true, text: user.display_name || user.email }),
          el('span', { class: 'adm-row-meta', text: user.email })),
        el('td', null, el('span', { class: `adm-role adm-role-${user.role}`, text: roleLabel(user.role) }),
          // LibEdge accounts have no local password by design; only local ones can be "closed".
          data.managed === 'local' && !user.can_sign_in ? el('span', { class: 'adm-row-meta', text: t('Giriş kapalı') }) : null),
        el('td', { text: (user.group_ids || []).map(groupName).filter(Boolean).join(', ') || '—' }),
        el('td', { text: String(userGrantCount(user)) }),
        el('td', null, el('a', { class: 'adm-row-link', href: `/admin/users/${user.id}`, 'data-link': true, text: t('Ayrıntı') }))))
        : [el('tr', null, el('td', { colspan: '5', text: t('Eşleşen kullanıcı yok.') }))]));
      const from = data.total ? data.offset + 1 : 0;
      const to = data.offset + data.users.length;
      const page = (offset) => { list.offset = offset; fetchList(); };
      pager.replaceChildren(...(data.total > data.pageSize ? [
        el('button', { class: 'adm-btn', type: 'button', text: t('Önceki'), disabled: data.offset === 0, onclick: () => page(Math.max(0, data.offset - data.pageSize)) }),
        el('span', { class: 'adm-hint', text: `${from}–${to} / ${data.total}` }),
        el('button', { class: 'adm-btn', type: 'button', text: t('Sonraki'), disabled: to >= data.total, onclick: () => page(data.offset + data.pageSize) }),
      ] : []));
    };

    // A slow answer to an older search must not replace a newer one.
    async function fetchList() {
      const request = ++list.request;
      const query = new URLSearchParams({ q: list.q, offset: String(list.offset) });
      try {
        const data = await api(`/api/admin/users?${query}`);
        if (request !== list.request) return;
        list.data = data;
        list.error = null;
      } catch (error) {
        if (request !== list.request) return;
        list.data = null;
        list.error = error.status === 501 ? 'Kullanıcı yönetimi veritabanı gerektirir.' : error.message;
      }
      paint();
    }

    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { list.q = search.value.trim(); list.offset = 0; fetchList(); }, 250);
    });

    paint();
    // Cached rows show at once; they are still re-read so another administrator's
    // changes appear.
    fetchList();

    return el('div', { class: 'adm-stack' }, resultCard(), forms,
      el('section', { class: 'adm-card' },
        el('div', { class: 'adm-toolbar' },
          el('label', { class: 'adm-search' }, el('span', { class: 'sr-only', text: t('Kullanıcı ara') }), search),
          count),
        el('div', { class: 'adm-table-wrap' },
          el('table', { class: 'adm-table' },
            el('thead', null, el('tr', null,
              el('th', { text: t('Kullanıcı') }), el('th', { text: t('Rol') }), el('th', { text: t('Gruplar') }), el('th', { text: t('Erişim tanımı') }), el('th', { text: '' }))),
            rows)),
        pager));
  }

  // Account actions on one user's page. Nothing is shown to those who may not act.
  function accountCard(userId) {
    const holder = el('div', { class: 'adm-stack' }, resultCard());
    api(`/api/admin/users/${encodeURIComponent(userId)}`).then(({ user, canManage, self, managed }) => {
      if (!canManage) {
        if (managed === 'libedge') holder.append(el('p', { class: 'adm-hint', text: t("Bu kurumun kullanıcıları LibEdge'den yönetilir.") }));
        else if (managed === 'off') holder.append(el('p', { class: 'adm-hint', text: t('Bu kurulumda kullanıcı yönetimi kapalı.') }));
        return;
      }
      const path = `/api/admin/users/${encodeURIComponent(user.id)}`;
      const save = el('button', { class: 'adm-btn primary', type: 'submit', text: t('Kaydet') });
      const form = el('form', { class: 'adm-inline-form' },
        el('label', { class: 'adm-field grow' }, el('span', { text: t('Ad soyad') }),
          el('input', { name: 'name', required: true, maxlength: '120', value: user.display_name })),
        self ? null : el('label', { class: 'adm-field' }, el('span', { text: t('Rol') }), roleSelect(user.role, t('Rol'))),
        save);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const data = new FormData(form);
        const role = data.get('role') || user.role;
        if (role !== user.role && !window.confirm(t('Rol değişince kullanıcının açık oturumları kapanır. Devam edilsin mi?'))) return;
        run(save, async () => {
          await send(path, 'PATCH', { name: data.get('name'), role });
          toast(t('Kaydedildi.'));
          await changed();
        });
      });
      const reset = el('button', {
        class: 'adm-btn', type: 'button', text: user.can_sign_in ? t('Yeni geçici parola ver') : t('Girişi aç (geçici parola ver)'),
        onclick: () => {
          if (!window.confirm(t('Eski parola geçersiz olur ve açık oturumlar kapanır. Devam edilsin mi?'))) return;
          run(reset, async () => {
            const body = await send(`${path}/password`, 'POST');
            result = { created: [...(result?.created || []), { email: body.email, name: user.display_name, role: user.role, password: body.password }], skipped: [] };
            await changed();
          });
        },
      });
      const disable = el('button', {
        class: 'adm-btn', type: 'button', text: t('Girişi kapat'),
        onclick: () => {
          if (!window.confirm(t('Bu kullanıcı giriş yapamayacak. Notları ve geçmişi silinmez. Devam edilsin mi?'))) return;
          run(disable, async () => {
            await send(`${path}/disable`, 'POST');
            toast(t('Giriş kapatıldı.'));
            await changed();
          });
        },
      });
      holder.append(el('section', { class: 'adm-card' },
        el('div', { class: 'adm-card-head' }, el('h2', { text: t('Hesap işlemleri') }),
          el('span', { class: 'adm-hint', text: user.can_sign_in ? t('Giriş açık') : t('Giriş kapalı') })),
        form,
        self ? el('p', { class: 'adm-hint', text: t('Kendi rolünüzü değiştiremez ve hesabınızı kapatamazsınız.') })
          : el('div', { class: 'adm-inline-form' }, reset, user.can_sign_in ? disable : null)));
    }).catch((error) => {
      // Demo mode has no accounts to manage.
      if (error.status !== 501) holder.append(el('p', { class: 'adm-hint', text: t(error.message) }));
    });
    return holder;
  }

  return {
    usersTab,
    accountCard,
    // An account beyond the workspace's first 200 is looked up on its own.
    find: (userId) => api(`/api/admin/users/${encodeURIComponent(userId)}`).then((body) => body.user),
    hasPasswords: () => Boolean(result?.created.length),
    forget: () => { list = { q: '', offset: 0, data: null, error: null, request: list.request + 1 }; },
  };
}
