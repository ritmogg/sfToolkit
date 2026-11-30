import { h, formatDate } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { searchInput, segmented, errorBox, loading, button, pill, toggle, downloadText, emptyState, stat } from '../ui/components.js';
import { dataTable } from '../ui/table.js';
import { toDelimited } from '../lib/records.js';
import { fold } from '../content/panelData.js';
import { t, tk, locale } from '../i18n/index.js';
import {
  cronQuery, sortCron, describeCron, cronJobTypeLabel, cronStateInfo, CRON_CSV_COLUMNS, cronCsvRows,
  JOB_RANGES, ASYNC_LIMIT, asyncQuery, asyncTypeLabel, asyncStatusInfo, ASYNC_STATUS, jobProblem, className, jobDuration, formatDuration,
  relativeTime, filterJobs, jobStats, JOB_CSV_COLUMNS, jobCsvRows, localizedCsv,
} from '../lib/jobs.js';

const SETUP = {
  scheduled: '/lightning/setup/ScheduledJobs/home',
  apexJobs: '/lightning/setup/AsyncApexJobs/home',
};
const n = (x) => Number(x ?? 0).toLocaleString(locale());
const csvText = (columns, rows) => { const c = localizedCsv(columns, rows); return toDelimited(c.columns, c.rows); };
const stamp = () => new Date().toISOString().slice(0, 10);

export default {
  id: 'jobs',
  title: tk('Zamanlanmış İşler'),
  icon: 'calendar',
  description: tk('Zamanlanmış (cron) işler, batch ve async Apex çalışmaları, hata verenler.'),
  mount(el, ctx) {
    const client = ctx.client;
    const p = ctx.params;
    const state = {
      range: JOB_RANGES.some((r) => r.value === p.get('range')) ? p.get('range') : '1d',
      type: p.get('type') ?? '', status: p.get('status') ?? '', q: p.get('q') ?? '', problemsOnly: p.get('problems') === '1',
      workers: p.get('workers') === '1', tests: p.get('tests') === '1',
      cq: '', ctype: '', cron: [], jobs: [],
    };
    let cronSeq = 0;
    let jobSeq = 0;

    const saveParams = () => ctx.setParams({
      range: state.range === '1d' ? '' : state.range, type: state.type, status: state.status, q: state.q,
      problems: state.problemsOnly ? '1' : '', workers: state.workers ? '1' : '', tests: state.tests ? '1' : '',
    });
    const setupLink = (path, label) => h('a', { class: 'btn2 secondary', href: client.orgUrl(path), target: '_blank', rel: 'noopener', title: t('Salesforce Setup\'ta aç') }, icon('external', 16), h('span', {}, label));

    // --- Scheduled jobs ------------------------------------------------------------------------
    const cronStats = h('div', { class: 'jb-summary' });
    const cronTable = h('div', {}, loading(t('Zamanlanmış işler alınıyor…')));
    const cronType = h('select', { class: 'select', 'aria-label': t('İş türü'), onchange: (e) => { state.ctype = e.target.value; renderCron(); } });
    const cronCsv = button('CSV', { iconName: 'download', title: t('Görünen işleri CSV indir'), onClick: () => {
      const rows = visibleCron();
      if (rows.length) downloadText(`zamanlanmis-isler-${stamp()}.csv`, csvText(CRON_CSV_COLUMNS, cronCsvRows(rows)));
    } });

    // --- Async Apex ---------------------------------------------------------------------------------
    const jobStatsHost = h('div', { class: 'jb-summary' });
    const jobNotice = h('div', {});
    const jobTable = h('div', {}, loading(t('Apex işleri alınıyor…')));
    const typeSelect = h('select', { class: 'select', 'aria-label': t('Tür'), onchange: (e) => { state.type = e.target.value; renderJobs(); } });
    const statusSelect = h('select', { class: 'select', 'aria-label': t('Durum'), onchange: (e) => { state.status = e.target.value; renderJobs(); } });
    const problemsToggle = toggle(t('Yalnızca sorunlu'), state.problemsOnly, (v) => { state.problemsOnly = v; renderJobs(); });
    const jobCsv = button('CSV', { iconName: 'download', title: t('Görünen işleri CSV indir'), onClick: () => {
      const rows = visibleJobs();
      if (rows.length) downloadText(`apex-isleri-${stamp()}.csv`, csvText(JOB_CSV_COLUMNS, jobCsvRows(rows)));
    } });

    el.append(h('div', { class: 'stack jb-page' },
      h('div', { class: 'row-between jb-top' },
        h('p', { class: 'muted small' }, t('Salt-okunur görünüm: işler burada durdurulamaz veya silinmez; bunun için Setup sayfalarını kullanın.')),
        h('div', { class: 'row' },
          setupLink(SETUP.scheduled, 'Scheduled Jobs'),
          setupLink(SETUP.apexJobs, 'Apex Jobs'),
          h('a', { class: 'btn2 secondary', href: '#/logs', title: t('Toolkit\'in debug log modülü') }, icon('bug', 16), h('span', {}, t('Debug loglar'))))),
      h('section', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', { class: 'row nowrap' }, icon('calendar', 16), t('Zamanlanmış işler')),
          h('div', { class: 'row nowrap' }, searchInput(t('İş adı, cron, oluşturan…'), (v) => { state.cq = v; renderCron(); }), cronType, cronCsv,
            button('', { iconName: 'history', title: t('Yenile'), onClick: () => loadCron() }))),
        cronStats,
        cronTable),
      h('section', { class: 'card' },
        h('div', { class: 'card-head' },
          h('h3', { class: 'row nowrap' }, icon('code', 16), t('Async Apex işleri')),
          h('div', { class: 'row' },
            segmented(JOB_RANGES.map((r) => ({ value: r.value, label: t(r.label) })), state.range, (v) => { state.range = v; loadJobs(); }),
            toggle(t('Batch parçaları'), state.workers, (v) => { state.workers = v; loadJobs(); }),
            toggle(t('Test çalıştırmaları'), state.tests, (v) => { state.tests = v; loadJobs(); }),
            button('', { iconName: 'history', title: t('Yenile'), onClick: () => loadJobs() }))),
        h('div', { class: 'card-head jb-filters' },
          h('div', { class: 'row' },
            searchInput(t('Sınıf, metot, hata, kullanıcı…'), (v) => { state.q = v; renderJobs(); }, { value: state.q }),
            typeSelect, statusSelect, problemsToggle),
          jobCsv),
        jobStatsHost,
        jobNotice,
        jobTable)));

    // --- Cron data/render ------------------------------------------------------------------------------
    async function loadCron() {
      const mine = ++cronSeq;
      cronTable.replaceChildren(loading(t('Zamanlanmış işler alınıyor…')));
      cronStats.replaceChildren();
      cronCsv.disabled = true;
      try {
        const rows = sortCron(await client.query(cronQuery()));
        if (mine !== cronSeq) return;
        state.cron = rows;
        const types = [...new Set(rows.map((r) => r.CronJobDetail?.JobType ?? ''))];
        cronType.replaceChildren(h('option', { value: '' }, t('Tüm türler')),
          ...types.map((type) => h('option', { value: type, selected: type === state.ctype }, `${cronJobTypeLabel(type)} (${rows.filter((r) => (r.CronJobDetail?.JobType ?? '') === type).length})`)));
        renderCron();
      } catch (err) {
        if (mine === cronSeq) cronTable.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, loadCron)));
      }
    }

    const visibleCron = () => {
      const f = fold(state.cq);
      return state.cron.filter((r) => (!state.ctype || (r.CronJobDetail?.JobType ?? '') === state.ctype)
        && (!f || fold(`${r.CronJobDetail?.Name ?? ''} ${r.CronExpression ?? ''} ${describeCron(r.CronExpression) ?? ''} ${r.CreatedBy?.Name ?? ''} ${cronJobTypeLabel(r.CronJobDetail?.JobType)}`).includes(f)));
    };

    function renderCron() {
      const all = state.cron;
      const rows = visibleCron();
      cronCsv.disabled = !rows.length;
      const next = all.find((r) => r.NextFireTime);
      const bad = all.filter((r) => ['ERROR', 'BLOCKED', 'PAUSED_BLOCKED'].includes(r.State)).length;
      const paused = all.filter((r) => r.State === 'PAUSED').length;
      cronStats.replaceChildren(h('div', { class: 'stats jb-stats' },
        stat(n(all.length), t('Zamanlanmış iş')),
        stat(n(all.filter((r) => r.State === 'WAITING').length), t('Bekliyor'), { tone: 'ok' }),
        stat(n(bad), t('Hata / engelli'), { tone: bad ? 'danger' : '' }),
        stat(n(paused), t('Duraklatıldı'), { tone: paused ? 'warn' : '' }),
        stat(next ? relativeTime(next.NextFireTime) : '—', next ? t('Sıradaki: {name}', { name: next.CronJobDetail?.Name ?? '' }) : t('Sıradaki çalışma yok'))));
      if (!rows.length) {
        cronTable.replaceChildren(emptyState('calendar', all.length ? t('Filtreye uyan iş yok') : t('Zamanlanmış iş yok'),
          all.length ? t('Aramayı veya tür filtresini değiştirin.') : t('Bu org\'da CronTrigger kaydı bulunmuyor.')));
        return;
      }
      cronTable.replaceChildren(dataTable({
        rows, pageSize: 200,
        rowClass: (r) => (cronStateInfo(r.State).tone === 'danger' ? 'jb-bad' : ''),
        columns: [
          { key: 'name', label: t('İş'), value: (r) => r.CronJobDetail?.Name ?? '', render: (r) => h('div', { class: 'cell-2 jb-name' },
            h('span', {}, r.CronJobDetail?.Name ?? '—'), h('small', { class: 'muted' }, cronJobTypeLabel(r.CronJobDetail?.JobType))) },
          { key: 'cron', label: t('Zamanlama'), value: (r) => r.CronExpression, render: (r) => {
            const d = describeCron(r.CronExpression);
            return h('div', { class: 'cell-2' }, h('span', {}, d ?? r.CronExpression ?? ''),
              h('small', { class: 'mono muted', title: t('Cron ifadesi, işi zamanlayan kullanıcının saat diliminde') }, [d ? r.CronExpression : '', r.TimeZoneSidKey ? t('saat dilimi: {tz}', { tz: r.TimeZoneSidKey }) : ''].filter(Boolean).join(' · ')));
          } },
          { key: 'State', label: t('Durum'), render: (r) => pill(cronStateInfo(r.State).label, cronStateInfo(r.State).tone) },
          { key: 'NextFireTime', label: t('Sonraki çalışma'), class: 'nowrap', render: (r) => (r.NextFireTime
            ? h('div', { class: 'cell-2' }, h('span', {}, formatDate(r.NextFireTime)), h('small', { class: 'muted' }, relativeTime(r.NextFireTime))) : h('span', { class: 'muted' }, '—')) },
          { key: 'PreviousFireTime', label: t('Önceki çalışma'), class: 'nowrap', render: (r) => (r.PreviousFireTime
            ? h('div', { class: 'cell-2' }, h('span', {}, formatDate(r.PreviousFireTime)), h('small', { class: 'muted' }, relativeTime(r.PreviousFireTime))) : '') },
          { key: 'TimesTriggered', label: t('Çalışma'), num: true, render: (r) => n(r.TimesTriggered) },
          { key: 'window', label: t('Başlangıç / bitiş'), value: (r) => r.StartTime, render: (r) => h('div', { class: 'cell-2 nowrap' },
            h('span', {}, formatDate(r.StartTime)), h('small', { class: 'muted' }, r.EndTime ? t('bitiş {date}', { date: formatDate(r.EndTime) }) : t('bitiş yok'))) },
          { key: 'owner', label: t('Oluşturan'), value: (r) => r.CreatedBy?.Name ?? '', render: (r) => r.CreatedBy?.Name ?? '' },
        ],
      }));
    }

    // --- Async Apex data/render ----------------------------------------------------------------------
    async function loadJobs() {
      const mine = ++jobSeq;
      saveParams();
      jobTable.replaceChildren(loading(t('Apex işleri alınıyor…')));
      jobStatsHost.replaceChildren();
      jobNotice.replaceChildren();
      jobCsv.disabled = true;
      try {
        const rows = await client.query(asyncQuery({ range: state.range, includeWorkers: state.workers, includeTests: state.tests }));
        if (mine !== jobSeq) return;
        state.jobs = rows;
        renderJobs();
      } catch (err) {
        if (mine === jobSeq) jobTable.replaceChildren(h('div', { class: 'card-pad' }, errorBox(err, loadJobs)));
      }
    }

    const visibleJobs = () => filterJobs(state.jobs, state);

    function fillSelect(select, items, value, allLabel) {
      if (value && !items.some((i) => i.key === value)) items = [...items, { key: value, label: value, count: 0 }];
      select.replaceChildren(h('option', { value: '' }, allLabel), ...items.map((i) => h('option', { value: i.key, selected: i.key === value }, `${i.label} (${i.count})`)));
    }

    function renderJobs() {
      saveParams();
      const all = jobStats(state.jobs);
      fillSelect(typeSelect, all.byType, state.type, t('Tüm türler'));
      fillSelect(statusSelect, Object.keys(ASYNC_STATUS).map((k) => all.byStatus.find((s) => s.key === k)).filter(Boolean), state.status, t('Tüm durumlar'));
      const rows = visibleJobs();
      jobCsv.disabled = !rows.length;
      renderJobStats(rows);
      jobNotice.replaceChildren(state.jobs.length >= ASYNC_LIMIT
        ? h('div', { class: 'card-pad' }, h('div', { class: 'callout warn' }, icon('alert', 16), h('div', {}, t('En yeni {n} iş gösteriliyor; daha eskiler için aralığı daraltın.', { n: n(ASYNC_LIMIT) })))) : '');
      if (!rows.length) {
        jobTable.replaceChildren(emptyState('code', state.jobs.length ? t('Filtreye uyan iş yok') : t('Bu aralıkta async Apex işi yok'),
          state.jobs.length ? t('Tür, durum veya arama filtresini değiştirin.') : t('Future, Queueable, Batch ve zamanlanmış Apex çalışmaları burada listelenir.')));
        return;
      }
      jobTable.replaceChildren(dataTable({
        rows, pageSize: 200,
        rowClass: (r) => (jobProblem(r) ? `jb-${jobProblem(r)}` : ''),
        columns: [
          { key: 'CreatedDate', label: t('Başlangıç'), class: 'nowrap', render: (r) => h('span', { title: r.CreatedDate }, formatDate(r.CreatedDate)) },
          { key: 'JobType', label: t('Tür'), value: (r) => asyncTypeLabel(r.JobType), render: (r) => asyncTypeLabel(r.JobType) },
          { key: 'class', label: t('Sınıf / metot'), value: className, render: (r) => h('div', { class: 'cell-2' },
            className(r) ? h('button', { class: 'linkish jb-link mono', type: 'button', title: t('Bu sınıfa göre filtrele'), onclick: () => setQuery(className(r)) }, className(r)) : h('span', { class: 'muted' }, '—'),
            r.MethodName ? h('small', { class: 'mono muted' }, r.MethodName) : '') },
          { key: 'Status', label: t('Durum'), value: (r) => asyncStatusInfo(r.Status).label, render: (r) => pill(asyncStatusInfo(r.Status).label, asyncStatusInfo(r.Status).tone) },
          { key: 'detail', label: t('Hata / ayrıntı'), value: (r) => r.ExtendedStatus ?? '', render: (r) => (r.ExtendedStatus || r.NumberOfErrors
            ? h('div', { class: 'cell-2 jb-detail' }, r.ExtendedStatus ? h('span', {}, r.ExtendedStatus) : '', r.NumberOfErrors ? h('small', { class: 'muted' }, t('{n} hatalı öğe', { n: n(r.NumberOfErrors), count: r.NumberOfErrors })) : '') : '') },
          { key: 'progress', label: t('İşlenen'), num: true, value: (r) => r.JobItemsProcessed ?? 0, render: (r) => (r.TotalJobItems ? `${n(r.JobItemsProcessed)} / ${n(r.TotalJobItems)}` : '') },
          { key: 'duration', label: t('Süre'), num: true, value: (r) => jobDuration(r), render: (r) => formatDuration(jobDuration(r)) },
          { key: 'user', label: t('Başlatan'), value: (r) => r.CreatedBy?.Name ?? '', render: (r) => r.CreatedBy?.Name ?? '' },
          { key: 'logs', label: '', render: (r) => (jobProblem(r) ? h('a', { class: 'icon-btn', href: '#/logs', title: t('Debug loglarına git (hata ayıklamak için trace flag açıp işi tekrar çalıştırın)') }, icon('bug', 15)) : '') },
        ],
      }));
    }

    function setQuery(v) {
      state.q = v;
      const input = el.querySelector('.jb-filters .search input');
      if (input) input.value = v;
      renderJobs();
    }

    function renderJobStats(rows) {
      const s = jobStats(rows);
      const bars = (title, items, activeKey, onPick, allLabel, toneOf) => {
        const max = Math.max(1, ...items.map((i) => i.count));
        return h('div', { class: 'jb-bars' },
          h('div', { class: 'jb-bars-head' }, h('strong', {}, title),
            activeKey ? h('button', { class: 'linkish small', type: 'button', onclick: () => onPick('') }, allLabel) : ''),
          items.length ? items.map((i) => h('button', {
            class: `jb-bar${i.key === activeKey ? ' active' : ''}`, type: 'button', title: i.problems ? t('{label}: {n} ({problems} sorunlu)', { label: i.label, n: i.count, problems: i.problems }) : `${i.label}: ${i.count}`,
            onclick: () => onPick(i.key === activeKey ? '' : i.key),
          }, h('span', { class: 'jb-bar-label' }, i.label),
          h('span', { class: 'jb-bar-track' }, h('i', { class: toneOf(i), style: `width:${(i.count / max) * 100}%` })),
          h('span', { class: 'jb-bar-count' }, i.problems ? h('b', { class: 'jb-bad-count' }, `${n(i.problems)}!`) : '', ` ${n(i.count)}`))) : h('p', { class: 'muted small' }, '—'));
      };
      jobStatsHost.replaceChildren(
        h('div', { class: 'stats jb-stats' },
          stat(n(s.total), rows.length !== state.jobs.length ? t('İş · {n} işten', { n: n(state.jobs.length) }) : t('İş')),
          stat(n(s.problems), t('Sorunlu (başarısız, iptal, hatalı öğe)'), { tone: s.problems ? 'danger' : 'ok', active: state.problemsOnly, onClick: () => {
            state.problemsOnly = !state.problemsOnly;
            problemsToggle.querySelector('input').checked = state.problemsOnly;
            renderJobs();
          } }),
          stat(n(s.failed), t('Başarısız'), { tone: s.failed ? 'danger' : '', active: state.status === 'Failed', onClick: () => { state.status = state.status === 'Failed' ? '' : 'Failed'; renderJobs(); } }),
          stat(n(s.running), t('Kuyrukta / çalışıyor'), { tone: s.running ? 'info' : '' }),
          stat(n(s.itemErrors), t('Hatalı öğe (toplam)'), { tone: s.itemErrors ? 'warn' : '' })),
        h('div', { class: 'jb-bars-grid' },
          bars(t('Duruma göre'), s.byStatus, state.status, (k) => { state.status = k; renderJobs(); }, t('Tüm durumlar'), (i) => asyncStatusInfo(i.key).tone),
          bars(t('Sınıfa göre (sorunlular önce)'), s.byClass, '', (k) => setQuery(k.startsWith('(') ? '' : k), '', (i) => (i.problems ? 'danger' : ''))));
    }

    cronType.append(h('option', { value: '' }, t('Tüm türler')));
    typeSelect.append(h('option', { value: state.type }, state.type ? asyncTypeLabel(state.type) : t('Tüm türler')));
    statusSelect.append(h('option', { value: state.status }, state.status ? asyncStatusInfo(state.status).label : t('Tüm durumlar')));
    loadCron();
    loadJobs();
    return () => { cronSeq++; jobSeq++; };
  },
};
