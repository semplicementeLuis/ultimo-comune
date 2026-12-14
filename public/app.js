'use strict';
(async function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const nf = new Intl.NumberFormat('it-IT');

  let S = null;            // stato dal server
  let clockOffset = 0;     // server - client
  let selected = null;     // id della provincia aperta nella card
  const byId = new Map();  // id -> {id, n, p, r, f(feature), el, key}
  let gone = new Set();

  // ---------- API ----------
  async function api(path, body) {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' } : { credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Errore di rete');
    return j;
  }

  // ---------- mappa ----------
  const svg = d3.select('#map');
  const g = svg.append('g');
  const hint = $('hint');

  const [topo, state] = await Promise.all([
    fetch((document.querySelector('link[rel=preload][as=fetch]') || {}).href || '/province.json').then(r => r.json()),
    api('/api/state'),
  ]);
  const fc = topojson.feature(topo, topo.objects.province);
  for (const f of fc.features) {
    const p = f.properties;
    byId.set(f.id, { id: f.id, n: p.n, p: p.p, r: p.r, f, key: norm(p.n) });
  }

  const regions = [];
  for (const c of byId.values()) {
    let r = regions.find(x => x.full === c.r);
    if (!r) regions.push(r = { full: c.r, name: c.r.split('/')[0], ids: [] });
    r.ids.push(c.id);
  }
  $('regs').innerHTML = regions.map((r, i) => `<li><button class="rn" data-r="${i}">${esc(r.name)}</button><span class="sq">${
    r.ids.map(id => `<button class="pv" data-id="${id}" title="${esc(byId.get(id).n)}" aria-label="${esc(byId.get(id).n)}"></button>`).join('')
  }</span><em class="rc" data-c="${i}"></em></li>`).join('');
  $('regs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.r) return zoomToIds(regions[+b.dataset.r].ids);
    zoomTo(b.dataset.id);
    if (!gone.has(b.dataset.id)) openCard(b.dataset.id);
  });

  const box = $('map').getBoundingClientRect();
  let W = box.width, H = box.height;
  const projection = d3.geoConicConformal().rotate([-12.5, 0]).parallels([38, 46]);
  projection.fitExtent([[16, 72], [W - 16, H - 16]], fc);
  // viewBox fisso: se la finestra cambia (rotazione, barra del browser) la mappa si riscala senza uscire dai bordi
  svg.attr('viewBox', `0 0 ${W} ${H}`).attr('preserveAspectRatio', 'xMidYMid meet');
  const path = d3.geoPath(projection);

  const paths = g.selectAll('path').data(fc.features, d => d.id).join('path')
    .attr('d', path)
    .attr('data-id', d => d.id);
  paths.each(function (d) { byId.get(d.id).el = this; });

  const zoom = d3.zoom().scaleExtent([1, 24]).on('zoom', e => g.attr('transform', e.transform));
  svg.call(zoom).on('dblclick.zoom', null);
  $('zin').onclick = () => svg.transition().duration(300).call(zoom.scaleBy, 1.8);
  $('zout').onclick = () => svg.transition().duration(300).call(zoom.scaleBy, 1 / 1.8);
  $('zreset').onclick = () => svg.transition().duration(600).call(zoom.transform, d3.zoomIdentity);

  function zoomTo(id) { zoomToIds([id]); }
  function zoomToIds(ids) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of ids) {
      const [[a, b], [c, d]] = path.bounds(byId.get(id).f);
      x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d);
    }
    const k = Math.min(8, 0.55 / Math.max((x1 - x0) / W, (y1 - y0) / H));
    const t = d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    svg.transition().duration(900).call(zoom.transform, t);
  }

  // hover / tooltip (delegato sul gruppo: 7.900 path)
  const tip = $('tip');
  let hov = null;
  g.on('pointermove', e => {
    const id = e.target.getAttribute && e.target.getAttribute('data-id');
    const c = id && !gone.has(id) ? byId.get(id) : null;
    if (hov && hov !== c) hov.el.classList.remove('hov');
    hov = c;
    if (!c) { tip.style.opacity = 0; return; }
    c.el.classList.add('hov');
    const r = $('map').getBoundingClientRect();
    tip.innerHTML = `${esc(c.n)} <small>${esc(c.p)}</small>`;
    tip.style.left = (e.clientX - r.left) + 'px';
    tip.style.top = (e.clientY - r.top) + 'px';
    tip.style.opacity = 1;
  }).on('pointerleave', () => { if (hov) hov.el.classList.remove('hov'); hov = null; tip.style.opacity = 0; });

  g.on('click', e => {
    const id = e.target.getAttribute && e.target.getAttribute('data-id');
    if (id && !gone.has(id)) openCard(id);
  });

  // ---------- card ----------
  function openCard(id) {
    if (selected) byId.get(selected).el.classList.remove('sel');
    selected = id;
    const c = byId.get(id);
    c.el.classList.add('sel');
    c.el.parentNode.appendChild(c.el); // porta in primo piano il bordo
    $('cName').textContent = c.n;
    $('cInfo').textContent = `${c.p} · ${c.r}`;
    renderCard();
    $('card').classList.add('on');
    tip.style.opacity = 0;
  }
  function closeCard() {
    if (selected) byId.get(selected).el.classList.remove('sel');
    selected = null;
    $('card').classList.remove('on');
  }
  $('cClose').onclick = closeCard;
  function renderCard() {
    if (!selected) return;
    const b = $('cVote');
    const mine = S.me && S.me.c === selected;
    b.className = 'act' + (mine ? ' done' : '');
    b.disabled = !!S.ended || gone.has(selected);
    b.textContent = S.ended ? 'Il gioco è finito'
      : gone.has(selected) ? 'Già finita in mare'
      : mine ? '✓ Hai votato per eliminarla'
      : S.me ? 'Cambia voto: elimina questa provincia' : 'Vota per eliminarla stanotte';
  }
  $('cVote').onclick = () => { if (selected && !(S.me && S.me.c === selected)) vote({ c: selected }); };

  // ---------- ricerca ----------
  const all = [...byId.values()].sort((a, b) => a.n.localeCompare(b.n, 'it'));
  function search(input, list, onPick) {
    let res = [], on = 0;
    function draw() {
      const q = norm(input.value);
      if (!q) { list.hidden = true; input.setAttribute('aria-expanded', 'false'); return; }
      const starts = [], has = [];
      for (const c of all) { if (c.key.startsWith(q)) starts.push(c); else if (c.key.includes(q)) has.push(c); if (starts.length >= 10) break; }
      res = starts.concat(has).slice(0, 10);
      on = 0;
      list.innerHTML = res.length
        ? res.map((c, i) => `<button type="button" role="option" class="${gone.has(c.id) ? 'out' : ''}${i === on ? ' on' : ''}" data-i="${i}"><span>${esc(c.n)}</span><small>${esc(c.p)} · ${esc(c.r)}${gone.has(c.id) ? ' · in mare' : ''}</small></button>`).join('')
        : '<p>Nessuna provincia trovata.</p>';
      list.hidden = false; input.setAttribute('aria-expanded', 'true');
    }
    function hi() { [...list.querySelectorAll('button')].forEach((b, i) => b.classList.toggle('on', i === on)); }
    input.addEventListener('input', draw);
    input.addEventListener('keydown', e => {
      if (list.hidden || !res.length) return;
      if (e.key === 'ArrowDown') { on = (on + 1) % res.length; hi(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { on = (on - 1 + res.length) % res.length; hi(); e.preventDefault(); }
      else if (e.key === 'Enter') { pick(res[on]); e.preventDefault(); }
      else if (e.key === 'Escape') { list.hidden = true; }
    });
    list.addEventListener('click', e => { const b = e.target.closest('button'); if (b) pick(res[+b.dataset.i]); });
    document.addEventListener('pointerdown', e => { if (!list.contains(e.target) && e.target !== input) list.hidden = true; });
    function pick(c) { list.hidden = true; input.value = ''; input.blur(); onPick(c); }
  }
  search($('mq'), $('mres'), c => {
    zoomTo(c.id);
    if (!gone.has(c.id)) openCard(c.id);
    else note(`${c.n} è già finita in mare (giorno ${S.elim.find(e => e.id === c.id).day}).`);
  });

  // ---------- voto ----------
  async function vote(body) {
    try {
      const prev = S.me;
      apply(await api('/api/vote', body));
      note(body.s ? 'Hai votato per fermarvi qui.' : `Hai votato per eliminare ${byId.get(body.c).n}.` + (prev ? ' (voto cambiato)' : ''));
    } catch (e) { note(e.message); }
  }
  $('optStop').onclick = () => { if (!(S.me && S.me.s)) vote({ s: true }); };
  $('optGo').onclick = () => {
    if (S.me && S.me.c) { zoomTo(S.me.c); openCard(S.me.c); return; }
    $('mq').focus();
    note('Tocca una provincia sulla mappa o cercala per votarla.');
  };

  // riga sotto i pulsanti: un messaggio per qualche secondo, poi il testo di base
  let noteT, noteBase = '';
  function note(t) { $('note').textContent = t; clearTimeout(noteT); noteT = setTimeout(() => $('note').textContent = noteBase, 6000); }
  function setNoteBase(t) { if (noteBase !== t) { noteBase = t; if (!noteT || $('note').textContent === '') $('note').textContent = t; } }

  // ---------- render stato ----------
  function label(id) { const c = byId.get(id); return c ? `${c.n} (${c.p})` : id; }

  function apply(st, first) {
    const prevGone = gone;
    S = st;
    clockOffset = st.now - Date.now();
    gone = new Set(st.elim.map(e => e.id));

    // mappa
    for (const id of gone) {
      const el = byId.get(id)?.el; if (!el) continue;
      if (!prevGone.has(id) && !first) { el.classList.add('sinking'); setTimeout(() => el.classList.add('gone'), 2400); }
      else el.classList.add('gone');
    }
    for (const c of byId.values()) c.el.classList.toggle('myv', !!(S.me && S.me.c === c.id));
    if (S.ended && S.ended.winner) byId.get(S.ended.winner)?.el.classList.add('win');
    if (selected && gone.has(selected)) closeCard();

    // header
    $('sDay').textContent = nf.format(S.ended ? S.ended.day : S.day);
    $('sLeft').textContent = nf.format(S.left);
    $('sVotes').textContent = nf.format(S.votesToday);

    // il tuo voto
    const votedGo = !!(S.me && S.me.c), votedStop = !!(S.me && S.me.s);
    $('optGoS').textContent = votedGo ? '✓ ' + label(S.me.c) : 'Tocca una provincia sulla mappa';
    $('optStopS').textContent = votedStop ? '✓ Hai votato per fermarci' : 'Basta così: chi resta, vince';
    setNoteBase(S.ended ? 'Il gioco è finito.' : S.me ? 'Puoi cambiare idea fino a mezzanotte.' : 'Puoi cambiare idea fino a mezzanotte. I voti restano segreti.');
    $('optGo').classList.toggle('on', !!(S.me && S.me.c));
    $('optStop').classList.toggle('on', !!(S.me && S.me.s));
    $('optGo').disabled = $('optStop').disabled = !!S.ended;

    // stanotte
    $('tonight').hidden = !!S.ended;

    // regioni
    $('regN').textContent = `${nf.format(S.left)} di ${nf.format(S.total)} a galla`;
    for (const b of $('regs').querySelectorAll('.pv')) {
      const id = b.dataset.id;
      b.className = 'pv' + (gone.has(id) ? ' out' : '') + (S.me && S.me.c === id ? ' me' : '') + (S.ended && S.ended.winner === id ? ' win' : '');
      b.title = byId.get(id).n + (gone.has(id) ? ' · in mare' : '');
    }
    regions.forEach((r, i) => {
      const left = r.ids.filter(id => !gone.has(id)).length;
      const el = $('regs').querySelector(`[data-c="${i}"]`);
      el.textContent = left; el.parentNode.classList.toggle('dead', left === 0);
    });

    // ultima rivelazione
    $('revBox').hidden = !S.last;
    if (S.last) $('rev').innerHTML = revHTML(S.last);

    // cimitero
    $('graveBox').hidden = !S.elim.length;
    $('graveN').textContent = S.elim.length ? `(${nf.format(S.elim.length)})` : '';
    const list = S.elim.slice(-300).reverse();
    $('grave').innerHTML = list.length
      ? list.map(e => `<li><button data-id="${esc(e.id)}">${S.elim.length > 0 ? `<span>${e.day}.</span> ` : ''}<s>${esc(label(e.id))}</s></button></li>`).join('')
      : '';

    hint.textContent = S.ended ? '' : (S.me ? '' : 'Tocca una provincia per votarla');
    renderCard();
    tickClock();
  }
  $('grave').addEventListener('click', e => { const b = e.target.closest('button'); if (b) zoomTo(b.dataset.id); });

  function revHTML(r) {
    if (!r) return '<p class="empty">La prima rivelazione arriva a mezzanotte.</p>';
    const tot = r.go + r.stop;
    const split = tot ? `<div class="split"><i class="g" style="width:${(r.go / tot) * 100}%"></i><i class="s" style="width:${(r.stop / tot) * 100}%"></i></div>
      <div class="splitl"><span>Avanti <b>${nf.format(r.go)}</b></span><span>Fermiamoci <b>${nf.format(r.stop)}</b></span></div>` : '';
    let head;
    if (r.outcome === 'out') head = `<h3><s>${esc(label(r.out))}</s></h3><p class="sub">Giorno ${r.day} · finita in mare con ${nf.format(r.top[0].n)} ${r.top[0].n === 1 ? 'voto' : 'voti'} su ${nf.format(r.go)}</p>`;
    else if (r.outcome === 'stop') head = `<h3>L'Italia ha detto basta</h3><p class="sub">Giorno ${r.day} · la maggioranza ha votato per fermarsi</p>`;
    else head = `<h3>Nessuno è affondato</h3><p class="sub">Giorno ${r.day} · nessun voto</p>`;
    const max = r.top.length ? r.top[0].n : 1;
    const bars = r.top.map((t, i) => `<div class="bar"><span class="n">${i + 1}</span><span>${esc(label(t.id))}</span><em>${nf.format(t.n)}</em><i style="width:${(t.n / max) * 100}%"></i></div>`).join('');
    return head + split + bars;
  }

  // ---------- overlay rivelazione ----------
  function showOverlay() {
    const r = S.last;
    const key = S.ended ? 'end-' + S.ended.day : r ? 'rev-' + r.day : null;
    if (!key || localStorage.getItem('uc-seen') === key) return;
    localStorage.setItem('uc-seen', key);
    const h = $('ovName'), fall = d3.select('#fall');
    fall.selectAll('*').remove();
    h.className = '';
    let shapeId = null, win = false;
    if (S.ended && S.ended.reason === 'last') {
      $('ovK').textContent = `Giorno ${S.ended.day} · fine del gioco`;
      h.textContent = label(S.ended.winner); h.className = 'win';
      shapeId = S.ended.winner; win = true;
      $('ovRev').innerHTML = '<p class="empty" style="text-align:center">È l\'ultima provincia rimasta in Italia.</p>';
    } else if (S.ended && S.ended.reason === 'stop') {
      $('ovK').textContent = `Giorno ${S.ended.day} · fine del gioco`;
      h.textContent = `Basta così: ${nf.format(S.ended.left)} province salve`; h.className = 'stopped';
      $('ovRev').innerHTML = revHTML(r);
    } else if (r.outcome === 'out') {
      $('ovK').textContent = `Giorno ${r.day} · stanotte il mare si è preso`;
      h.textContent = label(r.out);
      shapeId = r.out;
      $('ovRev').innerHTML = revHTML(r);
    } else {
      $('ovK').textContent = `Giorno ${r.day}`;
      h.textContent = 'Nessuno è affondato';
      $('ovRev').innerHTML = revHTML(r);
    }
    if (shapeId && byId.get(shapeId)) {
      const fw = $('fall').getBoundingClientRect().width || 400;
      const p2 = d3.geoPath(d3.geoConicConformal().rotate([-12.5, 0]).parallels([38, 46]).fitExtent([[fw / 2 - 70, 10], [fw / 2 + 70, 130]], byId.get(shapeId).f));
      if (!win) fall.append('path').attr('class', 'wave').attr('d', `M0 150 Q ${fw / 8} 138 ${fw / 4} 150 T ${fw / 2} 150 T ${fw * 3 / 4} 150 T ${fw} 150`);
      fall.append('path').attr('class', 'piece' + (win ? ' win' : '')).attr('d', p2(byId.get(shapeId).f));
    } else $('fall').style.height = '0';
    $('ov').classList.add('on');
    $('ovGo').focus();
  }
  $('ovGo').onclick = () => {
    $('ov').classList.remove('on'); $('fall').style.height = '';
    if (S.ended && S.ended.winner) zoomTo(S.ended.winner);
    else if (S.last && S.last.out) zoomTo(S.last.out);
  };

  // ---------- countdown ----------
  let refreshing = false;
  function tickClock() {
    if (!S) return;
    if (S.ended) { $('sClock').textContent = 'FINE'; $('sClockL').textContent = S.ended.reason === 'last' ? 'resta una provincia' : 'l\'Italia si è fermata'; return; }
    const ms = S.nextReveal - (Date.now() + clockOffset);
    if (ms <= 0) {
      $('sClock').textContent = '00:00:00';
      if (!refreshing) { refreshing = true; setTimeout(async () => { try { apply(await api('/api/state')); showOverlay(); } finally { refreshing = false; } }, 3000); }
      return;
    }
    const s = Math.floor(ms / 1000);
    $('sClock').textContent = [s / 3600, (s % 3600) / 60, s % 60].map(v => String(Math.floor(v)).padStart(2, '0')).join(':');
  }
  setInterval(tickClock, 1000);
  setInterval(async () => { if (!document.hidden && !refreshing) try { apply(await api('/api/state')); showOverlay(); } catch {} }, 60000);

  // contatore live: il server avvisa a ogni nuovo votante (solo il numero, i voti restano segreti)
  function bump(n) {
    if (!S || n === S.votesToday) return;
    S.votesToday = n;
    const el = $('sVotes');
    el.textContent = nf.format(n);
    el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
  }
  if ('EventSource' in window) {
    const es = new EventSource('/api/live');
    es.onmessage = async e => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (S && m.d !== S.day && !refreshing) { // è passata la mezzanotte: ricarico tutto
        try { apply(await api('/api/state')); showOverlay(); } catch {}
      } else bump(m.v);
    };
  }

  // invito: condivisione nativa sul telefono, altrimenti copia il link
  $('share').onclick = async () => {
    const data = { title: 'Ultima provincia rimasta', text: 'Ogni notte l\'Italia fa sparire una provincia in mare. Vota anche tu:', url: location.origin + '/' };
    try {
      if (navigator.share) await navigator.share(data);
      else { await navigator.clipboard.writeText(data.text + ' ' + data.url); note('Link copiato: incollalo dove vuoi.'); }
    } catch (e) { if (e.name !== 'AbortError') note('Copia questo link: ' + data.url); }
  };

  addEventListener('keydown', e => { if (e.key === 'Escape') { if ($('ov').classList.contains('on')) $('ovGo').click(); else closeCard(); } });

  apply(state, true);
  showOverlay();
})().catch(e => {
  console.error(e);
  document.getElementById('hint').textContent = 'Errore nel caricamento: ' + e.message;
});
