import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { envBadge, loading, errorBox } from '../ui/components.js';

export default {
  id: 'home',
  title: 'Başlangıç',
  icon: 'home',
  async mount(el, ctx) {
    const info = h('div', { class: 'card card-pad home-org' }, loading('Org bilgisi alınıyor…'));
    const grid = h('div', { class: 'module-grid' }, ctx.modules.map((m) =>
      h('a', { class: 'module-card card', href: `#/${m.id}` },
        h('span', { class: 'module-icon' }, icon(m.icon, 22)),
        h('strong', {}, m.title),
        h('span', { class: 'muted' }, m.description))));
    el.append(h('div', { class: 'stack' }, info, grid,
      h('p', { class: 'muted home-hint' }, icon('lock', 14),
        'Bu araç yalnızca okuma yapar; org\'unuzda hiçbir veriyi değiştirmez. Salesforce sayfalarında sağ kenardaki sekmeden de açabilirsiniz.')));

    try {
      const [org, user] = await Promise.all([ctx.client.orgInfo(), ctx.client.currentUser()]);
      const fact = (label, value, mono) => h('div', { class: 'fact' }, h('span', { class: 'muted' }, label), h('span', { class: mono ? 'mono' : '' }, value ?? '—'));
      info.replaceChildren(
        h('div', { class: 'row' }, envBadge(org), h('h2', { class: 'home-title' }, org.Name)),
        h('div', { class: 'facts' },
          fact('Org tipi', org.OrganizationType),
          fact('Instance', org.InstanceName),
          fact('Org Id', org.Id, true),
          fact('Domain', ctx.session.apiHost, true),
          fact('Kullanıcı', user ? `${user.name} (${user.preferred_username})` : null),
          fact('Oturum', `Bu tarayıcıda ${ctx.orgs.length} org açık`)),
      );
    } catch (err) {
      info.replaceChildren(errorBox(err));
    }
  },
};

