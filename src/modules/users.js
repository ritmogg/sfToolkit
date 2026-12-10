import { h } from '../ui/dom.js';
import { searchInput, errorBox, loading, button, iconButton, segmented, pill, drawer, toast, envOf, envBadge } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { userQuery, canLoginAs, profileSetupUrl, roleSetupUrl } from '../lib/users.js';
import { openLoginAs } from '../lib/loginAs.js';
import { t, tk, locale } from '../i18n/index.js';

// Login-as is the toolkit's one deliberate exception to read-only: it changes no data,
// but Salesforce records it in Setup Audit Trail, so every use is confirmed explicitly.
function confirmLoginAs(ctx, user) {
  const org = ctx.session.org;
  const isProd = envOf(org) === 'prod';
  const go = async (incognito) => {
    try {
      const orgId = org?.Id ?? ctx.session.orgId;
      await openLoginAs({ ...ctx.session, orgId }, user.Id, { incognito });
      panel.close();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const panel = drawer(t('Kullanıcı olarak giriş'), user.Username, h('div', { class: 'stack' },
    h('div', { class: 'card card-pad login-as-card' },
      h('dl', { class: 'kv' },
        h('dt', {}, 'Org'), h('dd', {}, org?.Name ?? ctx.session.apiHost, ' ', envBadge(org)),
        h('dt', {}, t('Kullanıcı')), h('dd', {}, h('strong', {}, user.Name)),
        h('dt', {}, t('Profil')), h('dd', {}, user.Profile?.Name ?? '-'),
        h('dt', {}, t('Rol')), h('dd', {}, user.UserRole?.Name ?? '-'))),
    isProd ? h('div', { class: 'callout danger' }, h('strong', {}, t('Production org.')), ' ',
      t('Bu oturumda yapacağın her değişiklik gerçek veriyi etkiler ve bu kullanıcının adıyla kaydedilir.')) : null,
    h('p', { class: 'muted small' },
      t('Giriş Setup Audit Trail\'e kaydedilir. Gizli pencerede açılınca kendi oturumun normal pencerede açık kalır.'), ' ',
      t('Org ayarlarında "Administrators Can Log in as Any User" kapalıysa Salesforce giriş izni ister.')),
    h('div', { class: 'row' },
      button(t('Gizli pencerede giriş yap'), { kind: isProd ? 'danger' : 'primary', iconName: 'login', onClick: () => go(true) }),
      button(t('Yeni sekmede'), { onClick: () => go(false), title: t('Normal pencerede açar; kendi oturumun bu kullanıcıyla değişir') }))));
}

// Profile / role names open their Setup page in a new tab.
function setupLink(ctx, name, id, toUrl, title) {
  if (!name) return '';
  if (!id) return name;
  return h('a', { class: 'setup-link', href: ctx.client.orgUrl(toUrl(id)), target: '_blank', rel: 'noopener',
    title, onclick: (e) => e.stopPropagation() }, name);
}

export default {
  id: 'users',
  title: tk('Kullanıcılar'),
  icon: 'user',
  description: tk('Kullanıcı ara, gizli pencerede onun olarak giriş yap.'),
  async mount(el, ctx) {
    let term = ctx.params.get('q') ?? '';
    let status = 'active';
    const tableHost = h('div', {}, loading(t('Kullanıcılar alınıyor…')));
    let seq = 0;

    const load = async () => {
      const mine = ++seq;
      tableHost.replaceChildren(loading(t('Kullanıcılar alınıyor…')));
      try {
        const [rows, me] = await Promise.all([ctx.client.query(userQuery(term, status)), ctx.client.currentUser().catch(() => null)]);
        if (mine !== seq) return;
        tableHost.replaceChildren(dataTable({
          rows,
          pageSize: 50,
          columns: [
            { key: 'Name', label: t('Ad'), render: (u) => h('div', { class: 'user-cell' }, h('strong', {}, u.Name), h('span', { class: 'muted small mono' }, u.Username)) },
            { key: 'Profile', label: t('Profil'), render: (u) => setupLink(ctx, u.Profile?.Name, u.ProfileId, profileSetupUrl, t('Profili Setup\'ta aç')) },
            { key: 'UserRole', label: t('Rol'), render: (u) => setupLink(ctx, u.UserRole?.Name, u.UserRoleId, roleSetupUrl, t('Rolü Setup\'ta aç')) },
            { key: 'IsActive', label: t('Durum'), render: (u) => (u.IsActive ? pill(t('Aktif'), 'ok') : pill(t('Pasif'))) },
            { key: 'LastLoginDate', label: t('Son giriş'), render: (u) => (u.LastLoginDate ? new Date(u.LastLoginDate).toLocaleString(locale()) : '-') },
            { key: 'action', label: '', render: (u) => h('div', { class: 'row nowrap' },
              button(t('Yetkiler'), { iconName: 'key', title: t('Permission set atamalarını yönet'), onClick: (e) => { e.stopPropagation(); ctx.navigate('permAssign', { user: u.Id }); } }),
              iconButton('alert', t('Pasifleştirme etkisi: bu kullanıcı pasif yapılırsa nelerin bozulabileceğini göster'), (e) => { e.stopPropagation(); ctx.navigate('userImpact', { user: u.Id }); }),
              me?.user_id === u.Id ? pill(t('Sen'))
                : canLoginAs(u, me?.user_id) ? button(t('Giriş yap'), { iconName: 'login', onClick: (e) => { e.stopPropagation(); confirmLoginAs(ctx, u); } }) : '') },
          ],
        }));
      } catch (err) {
        if (mine === seq) tableHost.replaceChildren(errorBox(err, load));
      }
    };

    el.append(h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        searchInput(t('Ad, kullanıcı adı, e-posta veya profil…'), (v) => { term = v.trim(); ctx.setParams?.({ q: term }); load(); }, { delay: 300, value: term }),
        segmented([{ value: 'active', label: t('Aktif') }, { value: 'inactive', label: t('Pasif') }, { value: 'all', label: t('Tümü') }], status, (v) => { status = v; load(); })),
      tableHost));
    load();
  },
};
