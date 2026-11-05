// Tiny DOM helper. Always sets text via textContent — flow content is untrusted.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const STATUS_LABELS = { Active: 'Aktif', Obsolete: 'Pasif', Draft: 'Taslak', InvalidDraft: 'Geçersiz Taslak' };

export function statusLabel(status) {
  return STATUS_LABELS[status] ?? status;
}

export function formatDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
}
