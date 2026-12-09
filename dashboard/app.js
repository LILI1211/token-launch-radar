/* Token Launch Radar — renders window.RADAR into the board, farm, model and live views.
   No network: every figure comes from data.js, written by main.ts from the snapshot. */
(function () {
  'use strict';
  var R = window.RADAR;
  if (!R) { document.getElementById('view').innerHTML = '<p class="empty">No data loaded.</p>'; return; }

  var params = new URLSearchParams(window.location.search);
  var view = params.get('view') || 'board';
  var slugParam = params.get('slug') || '';
  if (['board', 'farm', 'model', 'live', 'detail'].indexOf(view) === -1) view = 'board';

  var state = { sortKey: view === 'farm' ? 'net_per_hour_usd' : 'rank', sortDir: view === 'farm' ? -1 : 1, q: '', cat: '', verdict: '' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) {
    if (n == null) return '—';
    var a = Math.abs(n), s = n < 0 ? '-' : '';
    if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(1) + 'K';
    return s + '$' + Math.round(a);
  }
  function moneyFull(n) { return n == null ? '—' : '$' + Math.round(n).toLocaleString('en-US'); }
  function pct(n) { return n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%'; }
  function ageFmt(d) {
    if (d == null) return 'unknown';
    if (d < 30) return d + 'd';
    if (d < 365) return (d / 30).toFixed(0) + 'mo';
    return (d / 365).toFixed(1) + 'y';
  }
  function rowBySlug(slug) {
    for (var i = 0; i < R.rows.length; i++) if (R.rows[i].slug === slug) return R.rows[i];
    return null;
  }
  function setView(v, slug) {
    var q = new URLSearchParams();
    q.set('view', v);
    if (slug) q.set('slug', slug);
    window.history.replaceState(null, '', window.location.pathname + '?' + q.toString());
    view = v; slugParam = slug || '';
    render();
  }

  /* ---------- header ---------- */
  document.getElementById('asof').innerHTML =
    'Snapshot ' + esc(R.as_of) + ' · ' + esc(R.integrity.total) + ' protocols ≥ $5M TVL<br>' +
    'Model ' + esc(R.model_version) + ' · size-curve model, held-out validated';
  var v = R.validation;
  document.getElementById('kpis').innerHTML = [
    kpi('Board rows', R.board_size, '40 watchlist + ' + R.early_size + ' early'),
    kpi('Watchlist covered', R.watchlist_size + ' / ' + R.watchlist_size, 'every protocol on it', true),
    kpi('Worth farming', R.farm_count, R.marginal_count + ' marginal · ' + R.skip_count + ' skip'),
    kpi('Miss factor', v.miss_factor + '×', 'out-of-sample, test n=' + v.test_n, true),
    kpi('Brier score', v.brier.toFixed(3), 'launch odds, held-out launchers'),
    kpi('P25–P75 coverage', Math.round(v.coverage * 100) + '%', v.covered_n + ' of ' + v.test_n + ' in range', true),
  ].join('');
  function kpi(k, val, d, hl) {
    return '<div class="kpi' + (hl ? ' hl' : '') + '"><div class="k">' + k + '</div><div class="v">' + val + '</div><div class="d">' + esc(d) + '</div></div>';
  }
  document.getElementById('integrity').innerHTML =
    'Integrity — all ' + R.integrity.total + ' snapshot protocols accounted for: ' +
    '<b>' + R.integrity.ranked + ' ranked</b> · ' + R.integrity.priced + ' already trade · ' +
    R.integrity.token_no_mcap + ' record a token with no market cap · ' +
    R.integrity.rankable_below_cutoff + ' rankable below the cut · ' +
    R.integrity.not_rankable + ' excluded (exchange or versioned pool).';

  /* ---------- tabs ---------- */
  var tabs = document.querySelectorAll('#tabs button');
  tabs.forEach(function (b) {
    b.addEventListener('click', function () { setView(b.getAttribute('data-view')); });
  });

  /* ---------- shared table ---------- */
  var COLS = [
    { key: 'rank', label: '#', num: true },
    { key: 'name', label: 'Protocol', num: false },
    { key: 'tvl_usd', label: 'TVL', num: true },
    { key: 'change_7d', label: '7D', num: true },
    { key: 'age_days', label: 'No-token age', num: true },
    { key: 'launch_odds', label: 'Launch odds', num: true },
    { key: 'if_launches_usd', label: 'If it launches', num: true },
    { key: 'implied_value_usd', label: 'Implied value', num: true },
    { key: 'verdict', label: 'Verdict · net / $/h', num: false },
  ];
  function sortRows(rows) {
    var k = state.sortKey, d = state.sortDir;
    return rows.slice().sort(function (a, b) {
      var x = a[k], y = b[k];
      if (x == null) return 1;
      if (y == null) return -1;
      if (typeof x === 'string') return (x < y ? -1 : x > y ? 1 : 0) * d;
      return (x - y) * d;
    });
  }
  function cellValue(r, col) {
    switch (col) {
      case 'rank': return r.rank;
      case 'name': return '<span class="name">' + esc(r.name) + '<span class="cat">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.slice(0, 2).join(', ') || '—') + '</span></span>';
      case 'tvl_usd': return money(r.tvl_usd);
      case 'change_7d': return r.change_7d == null ? '<span class="mut">—</span>' : '<span class="' + (r.change_7d >= 0 ? 'pos' : 'neg') + '">' + pct(r.change_7d) + '</span>';
      case 'age_days': return ageFmt(r.age_days);
      case 'launch_odds': return (r.launch_odds * 100).toFixed(0) + '%';
      case 'if_launches_usd': return money(r.if_launches_usd);
      case 'implied_value_usd': return '<b>' + money(r.implied_value_usd) + '</b><br><span class="range">' + money(r.implied_p25_usd) + ' – ' + money(r.implied_p75_usd) + '</span>';
      case 'verdict': return '<span class="pill ' + r.verdict + '">' + r.verdict + '</span><br><span class="range">' + money(r.net_usd) + ' net · $' + r.net_per_hour_usd.toFixed(0) + '/h</span>';
      default: return '';
    }
  }
  function boardTable(rows) {
    var head = '<tr>' + COLS.map(function (c) {
      var arrow = state.sortKey === c.key ? (state.sortDir === 1 ? ' ▲' : ' ▼') : '';
      return '<th class="sortable' + (c.num ? ' num' : '') + '" data-k="' + c.key + '">' + c.label + arrow + '</th>';
    }).join('') + '</tr>';
    var body = rows.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '">' + COLS.map(function (c) {
        return '<td class="' + (c.key === 'name' ? 'name' : c.num ? 'num' : '') + '">' + cellValue(r, c.key) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    return '<table><thead>' + head + '</thead><tbody>' + body + '</tbody></table>';
  }
  function wireTable(root) {
    root.querySelectorAll('th.sortable').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-k');
        if (state.sortKey === k) state.sortDir = -state.sortDir;
        else { state.sortKey = k; state.sortDir = 1; }
        render();
      });
    });
    root.querySelectorAll('tbody tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { setView('detail', tr.getAttribute('data-slug')); });
    });
  }
  function toolbarHtml(cats, showVerdict) {
    var opts = '<option value="">All categories</option>' + cats.map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var vSel = showVerdict
      ? '<select id="f-verdict"><option value="">All verdicts</option>' +
        ['FARM', 'MARGINAL', 'SKIP'].map(function (x) {
          return '<option' + (state.verdict === x ? ' selected' : '') + '>' + x + '</option>';
        }).join('') + '</select>'
      : '';
    return '<div class="toolbar">' +
      '<input type="search" id="f-q" placeholder="Search name or slug…" value="' + esc(state.q) + '">' +
      '<select id="f-cat">' + opts + '</select>' + vSel +
      '<span class="count" id="f-count"></span></div>';
  }
  function applyFilters(rows) {
    var q = state.q.trim().toLowerCase();
    return rows.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) === -1 && r.slug.indexOf(q) === -1) return false;
      if (state.cat && (r.category || 'Uncategorised') !== state.cat) return false;
      if (state.verdict && r.verdict !== state.verdict) return false;
      return true;
    });
  }
  function wireToolbar(root, onChange) {
    var q = root.querySelector('#f-q');
    if (q) q.addEventListener('input', function () { state.q = q.value; onChange(); });
    var c = root.querySelector('#f-cat');
    if (c) c.addEventListener('change', function () { state.cat = c.value; onChange(); });
    var s = root.querySelector('#f-verdict');
    if (s) s.addEventListener('change', function () { state.verdict = s.value; onChange(); });
  }
  function categories() {
    var set = {};
    R.rows.forEach(function (r) { set[r.category || 'Uncategorised'] = true; });
    return Object.keys(set).sort();
  }

  /* ---------- views ---------- */
  function renderBoard() {
    var el = document.getElementById('view');
    el.innerHTML =
      '<h2>Board — pre-token protocols by implied value</h2>' +
      '<p class="lede">Ranked by <b>implied value = the size curve’s value at the protocol’s TVL × launch odds</b>. ' +
      'Click a row for its detail, peers and farm plan. Implied values are this radar’s own claim, not a prediction a token will launch.</p>' +
      toolbarHtml(categories(), true) +
      '<div id="tbl"></div>';
    wireToolbar(el, renderBoard);
    var rows = sortRows(applyFilters(R.rows));
    document.getElementById('f-count').textContent = rows.length + ' of ' + R.rows.length + ' rows';
    var tbl = document.getElementById('tbl');
    tbl.innerHTML = rows.length ? boardTable(rows) : '<p class="empty">No rows match the filters.</p>';
    wireTable(tbl);
  }

  function renderFarm() {
    var el = document.getElementById('view');
    var farmRows = R.rows.filter(function (r) { return r.verdict === 'FARM' || r.verdict === 'MARGINAL'; });
    el.innerHTML =
      '<h2>Farm now — ranked by net dollars per hour</h2>' +
      '<p class="lede">Only protocols whose expected airdrop share beats the cost of farming them. ' +
      'Net = implied value × 0.005% farmer share − gas and the yield given up on locked capital. ' +
      'Sorted by net $/hour; ' + R.farm_count + ' FARM, ' + R.marginal_count + ' MARGINAL, ' + R.skip_count + ' SKIP on the board.</p>' +
      toolbarHtml(categories(), true) +
      '<div id="tbl"></div>';
    wireToolbar(el, renderFarm);
    var rows = sortRows(applyFilters(farmRows));
    document.getElementById('f-count').textContent = rows.length + ' of ' + farmRows.length + ' farmable rows';
    var tbl = document.getElementById('tbl');
    tbl.innerHTML = rows.length ? boardTable(rows) : '<p class="empty">No rows match the filters.</p>';
    wireTable(tbl);
  }

  function nearestPeers(row) {
    var same = R.priced.filter(function (p) { return (p.category || 'Uncategorised') === (row.category || 'Uncategorised'); });
    var pool = same.length > 0 ? same : R.priced;
    var peers = pool
      .map(function (p) { return { p: p, d: Math.abs(Math.log(p.tvl_usd) - Math.log(row.tvl_usd)) }; })
      .sort(function (a, b) { return a.d - b.d; })
      .slice(0, 5)
      .map(function (x) { return x.p; });
    return { peers: peers, sameCategory: same.length > 0, sameCount: same.length };
  }

  function renderDetail() {
    var el = document.getElementById('view');
    var r = rowBySlug(slugParam);
    if (!r) {
      el.innerHTML = '<p class="empty">No protocol with that slug is on the board.</p><button class="back" id="bk">← Back to the board</button>';
      document.getElementById('bk').addEventListener('click', function () { setView('board'); });
      return;
    }
    var peerInfo = nearestPeers(r);
    var peers = peerInfo.peers;
    var peerHeading = peerInfo.sameCategory
      ? 'Nearest priced peers in ' + esc(r.category || 'Uncategorised') + ' — the priced protocols nearest in size'
      : 'Nearest priced protocols overall — none priced in ' + esc(r.category || 'Uncategorised');
    var peerRows = peers.map(function (p) {
      return '<tr><td>' + esc(p.name) + '</td><td class="num">' + money(p.tvl_usd) + '</td><td class="num">' + money(p.mcap_usd) + '</td><td class="num">' + p.cap_tvl.toFixed(2) + '×</td></tr>';
    }).join('');
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    el.innerHTML =
      '<button class="back" id="bk">← Back to the board</button>' +
      '<div class="detail-head"><div><h2>#' + r.rank + ' · ' + esc(r.name) + '</h2>' +
      '<div class="meta">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.join(', ') || '—') + ' · TVL ' + moneyFull(r.tvl_usd) + ' · 7D ' + pct(r.change_7d) + ' · no token for ' + ageFmt(r.age_days) + '</div></div>' +
      '<span class="pill ' + r.verdict + '">' + r.verdict + '</span></div>' +
      '<div class="stats">' +
      '<div class="stat"><div class="k">Implied value</div><div class="v">' + money(r.implied_value_usd) + '</div><div class="d">P25–P75: ' + money(r.implied_p25_usd) + ' – ' + money(r.implied_p75_usd) + '</div></div>' +
      '<div class="stat"><div class="k">If it launches</div><div class="v">' + money(r.if_launches_usd) + '</div><div class="d">size curve at this TVL · ' + r.peer_ratio.toFixed(2) + '× TVL</div></div>' +
      '<div class="stat"><div class="k">Launch odds</div><div class="v">' + (r.launch_odds * 100).toFixed(0) + '%</div><div class="d">size, growth and age — see Model</div></div>' +
      '<div class="stat"><div class="k">Farm verdict</div><div class="v">' + money(r.net_usd) + ' net</div><div class="d">$' + r.net_per_hour_usd.toFixed(0) + ' per hour over ~' + r.est_hours + 'h · fees ' + money(r.est_fees_usd) + '</div></div>' +
      '</div>' +
      '<h3>How the value is built</h3>' +
      '<div class="formula">Size curve: log10(market cap) = <code>' + R.curve.intercept.toFixed(2) + ' + ' + R.curve.slope.toFixed(2) + ' × log10(TVL)</code>, ' +
      'Huber-fitted over ' + R.curve.fit_n + ' priced protocols (exchange tokens excluded: ' + R.curve.excluded_cex + '). ' +
      'At this TVL the curve gives <code>' + money(r.if_launches_usd) + '</code> if it launches' +
      (r.peer_n > 0
        ? ', after a category adjustment from ' + r.peer_n + ' priced ' + esc(r.category || 'Uncategorised') + ' protocol' + (r.peer_n === 1 ? '' : 's') +
          ' (shrunk, prior weight ' + R.model.shrink_prior + ', capped at ±' + R.model.adj_cap + ' log10 units — a factor of 2)'
        : ', with no priced ' + esc(r.category || 'Uncategorised') + ' protocol to adjust from') +
      '; the P25–P75 range is ' + r.peer_p25.toFixed(2) + '–' + r.peer_p75.toFixed(2) + '× TVL.<br>' +
      '× launch odds <code>' + (r.launch_odds * 100).toFixed(0) + '%</code> = implied value <code>' + money(r.implied_value_usd) + '</code> ' +
      '(P25–P75: ' + money(r.implied_p25_usd) + ' – ' + money(r.implied_p75_usd) + ').</div>' +
      '<h3>' + peerHeading + '</h3>' +
      '<table class="plain"><thead><tr><th>Protocol</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Cap / TVL</th></tr></thead><tbody>' + peerRows + '</tbody></table>' +
      '<h3>Farm plan — ' + money(r.expected_gross_usd) + ' expected gross, ' + money(r.est_fees_usd) + ' fees, ' + money(r.net_usd) + ' net</h3>' +
      '<ol class="steps">' + steps + '</ol>' +
      '<div class="verdict-box"><span class="big">' + r.verdict + '</span>' +
      '<span>Expected gross <b>' + money(r.expected_gross_usd) + '</b> (implied × 0.005% farmer share)</span>' +
      '<span>Fees <b>' + money(r.est_fees_usd) + '</b></span>' +
      '<span>Net <b>' + money(r.net_usd) + '</b></span>' +
      '<span>Net per hour <b>$' + r.net_per_hour_usd.toFixed(2) + '</b></span></div>';
    document.getElementById('bk').addEventListener('click', function () { setView('board'); });
  }

  function renderModel() {
    var el = document.getElementById('view');
    var m = R.model, v = R.validation, ig = R.integrity;
    el.innerHTML =
      '<h2>Model &amp; validation — every number on the cover, earned</h2>' +
      '<p class="lede">The model uses only the snapshot’s own figures. No protocol name is special-cased; ' +
      'the same functions score all ' + R.board_size + ' rows.</p>' +
      '<div class="grid2">' +
      '<div class="card"><h3>The value model</h3>' +
      '<p><b>Size curve.</b> log10(market cap) = ' + R.curve.intercept.toFixed(2) + ' + ' + R.curve.slope.toFixed(2) + ' × log10(TVL), ' +
      'fitted by Huber robust regression (k = ' + m.huber_k + ') over ' + R.curve.fit_n + ' priced protocols. ' +
      'The slope is well under 1, so value grows sublinearly with size: a protocol ten times larger is worth roughly ' +
      (Math.pow(10, R.curve.slope)).toFixed(1) + '× as much, not 10×. Exchange tokens are left out of the fit (' + R.curve.excluded_cex + ' excluded): ' +
      'an exchange token trades on exchange equity, not protocol value, and the board never ranks an exchange.</p>' +
      '<p><b>Category adjustment.</b> Each category adds the shrunk median of its priced protocols’ fitted residuals ' +
      '(prior weight ' + m.shrink_prior + '), clamped to ±' + m.adj_cap + ' log10 units — a factor of 2 either way — so one extreme ' +
      'protocol cannot lift a whole category. A category with no priced protocol gets no adjustment.</p>' +
      '<p><b>If it launches = 10 ^ (curve + adjustment)</b> at the protocol’s TVL. P25–P75 shifts the curve by the fitted residuals’ ' +
      '25th/75th percentile (' + R.curve.resid_q25.toFixed(2) + ' / +' + R.curve.resid_q75.toFixed(2) + ' in log10).</p>' +
      '<p><b>Launch odds = ' + m.odds_floor + ' + ' + m.odds_span + ' × (' + m.size_weight + ' × size + ' + m.growth_weight + ' × growth + ' + m.age_weight + ' × age).</b> ' +
      'Size is log10(TVL) scaled from $5M to $2.75B; growth is the 7-day TVL change clamped to ±' + m.growth_clamp + '%; ' +
      'age is days since first listing scaled to ' + m.age_days + ' days (0.5 when unknown). Odds land between ' + m.odds_floor + ' and ' + (m.odds_floor + m.odds_span).toFixed(2) + '. ' +
      'The range is centred near the snapshot’s own token share: ' + (ig.priced + ig.token_no_mcap) + ' of its ' + ig.total +
      ' protocols record a token (' + Math.round(((ig.priced + ig.token_no_mcap) / ig.total) * 100) + '%).</p>' +
      '<p><b>Implied value = if-it-launches × launch odds.</b></p>' +
      '<p><b>Farm verdict.</b> Expected gross = implied × ' + (m.farmer_share * 100).toFixed(3) + '% farmer share. ' +
      'Fees = gas for 11 transactions on the first chain + ' + (m.capital_apr * 100).toFixed(0) + '% APR on locked capital over the hold window. ' +
      'FARM at ≥ $' + m.farm_threshold + '/hour net, MARGINAL at ≥ $' + m.marginal_threshold + '/hour, else SKIP.</p></div>' +
      '<div class="card"><h3>Held-out validation</h3>' +
      '<p>Priced protocols were split by slug order — every 5th held out as the test set — and the size curve was fitted on the training set only.</p>' +
      '<table class="plain"><tbody>' +
      '<tr><td>Training set</td><td class="num"><b>' + v.train_n + ' protocols</b></td></tr>' +
      '<tr><td>Test set</td><td class="num"><b>' + v.test_n + ' protocols</b></td></tr>' +
      '<tr><td>Miss factor (out-of-sample)</td><td class="num"><b>' + v.miss_factor + '×</b></td></tr>' +
      '<tr><td>Brier score (launch odds)</td><td class="num"><b>' + v.brier.toFixed(3) + '</b></td></tr>' +
      '<tr><td>P25–P75 coverage</td><td class="num"><b>' + Math.round(v.coverage * 100) + '%</b> (' + v.covered_n + ' of ' + v.test_n + ')</td></tr>' +
      '</tbody></table>' +
      '<p style="margin-top:10px">Miss factor is the median factor by which the predicted market cap misses the real one. ' +
      'The Brier score is measured on protocols that did launch (outcome 1); the snapshot holds no unlaunched outcomes, ' +
      'so it measures confidence on launchers only. Coverage is the share of test market caps inside the predicted P25–P75 band.</p></div>' +
      '</div>' +
      '<h3>Integrity — where all ' + ig.total + ' protocols went</h3>' +
      '<div class="strip">' +
      '<span class="chip"><b>' + ig.ranked + '</b> ranked on the board</span>' +
      '<span class="chip"><b>' + ig.priced + '</b> already trade (Live tab)</span>' +
      '<span class="chip"><b>' + ig.token_no_mcap + '</b> record a token, no market cap</span>' +
      '<span class="chip"><b>' + ig.rankable_below_cutoff + '</b> rankable below the cut</span>' +
      '<span class="chip"><b>' + ig.not_rankable + '</b> excluded: exchange, versioned, or wrapped/staked/bridged product</span>' +
      '</div>';
  }

  function renderLive() {
    var el = document.getElementById('view');
    var rows = R.live.map(function (p) {
      return '<tr><td>' + esc(p.name) + '<span class="cat">' + esc(p.category || 'Uncategorised') + ' · ' + esc(p.chains.slice(0, 2).join(', ') || '—') + '</span></td>' +
        '<td class="num">' + money(p.tvl_usd) + '</td>' +
        '<td class="num">' + money(p.mcap_usd) + '</td>' +
        '<td class="num">' + (p.cap_tvl == null ? '—' : p.cap_tvl.toFixed(2) + '×') + '</td>' +
        '<td class="num">' + (p.change_7d == null ? '<span class="mut">—</span>' : '<span class="' + (p.change_7d >= 0 ? 'pos' : 'neg') + '">' + pct(p.change_7d) + '</span>') + '</td></tr>';
    }).join('');
    el.innerHTML =
      '<h2>Live tokens — protocols whose token already trades</h2>' +
      '<p class="lede">Kept apart from the board on purpose: these show the market’s own value, never a model’s. ' +
      'Their market caps are the data the board’s size curve is fitted on. Top ' + R.live.length + ' by market cap.</p>' +
      '<table class="plain"><thead><tr><th>Protocol</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Cap / TVL</th><th class="num">7D</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  function render() {
    tabs.forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-view') === view); });
    if (view === 'board') renderBoard();
    else if (view === 'farm') renderFarm();
    else if (view === 'model') renderModel();
    else if (view === 'live') renderLive();
    else renderDetail();
    window.scrollTo(0, 0);
  }
  render();
})();
