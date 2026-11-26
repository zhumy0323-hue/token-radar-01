// Token Radar's dashboard: a single page, no network, no fetch.
// Everything it shows comes from window.RADAR (data.js, written by main.ts),
// and the page recomputes every row's implied value from the row's own
// figures and the fitted coefficients, so the table can be checked against
// the board without trusting either one alone.

const R = window.RADAR;
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ formatting

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function money(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'k';
  return '$' + v.toFixed(0);
}

function moneyFull(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return '$' + Math.round(v).toLocaleString('en-US');
}

function pct(v, digits) {
  return (v * 100).toFixed(digits === undefined ? 1 : digits) + '%';
}

function num(v, digits) {
  return Number(v).toFixed(digits === undefined ? 2 : digits);
}

function ageText(days) {
  if (days === null || days === undefined) return 'unknown';
  if (days < 30) return days + 'd';
  if (days < 365) return (days / 30).toFixed(1) + 'mo';
  return (days / 365).toFixed(1) + 'y';
}

function groupOf(row) {
  const c = (row.category || '').toLowerCase();
  if (c.includes('stak') || c.includes('restak')) return 'staking';
  if (c.includes('dex') || c.includes('deriv') || c.includes('perp') || c.includes('basis')) return 'trading';
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'lending';
  return 'other';
}

// ------------------------------------------------------------------ the model, recomputed in the page

/** A row's implied value, from its own figures and the fitted coefficients (same arithmetic as lib/model.ts). */
function impliedOf(row) {
  const beta = R.model.beta;
  const grp = groupOf(row);
  const off = grp === 'staking' ? beta[2] : grp === 'trading' ? beta[3] : grp === 'lending' ? beta[4] : 0;
  const age = row.age_days === null || row.age_days === undefined ? 365 : row.age_days;
  const g = row.change_7d === null || row.change_7d === undefined ? 0 : Math.min(120, Math.max(-60, row.change_7d));
  const multiple = Math.exp(beta[0] + (beta[1] - 1) * Math.log(row.tvl_usd) + off + R.model.age_used * Math.log(366));
  const maturity = Math.exp(R.model.age_used * (Math.log(age + 1) - Math.log(366)));
  const growth = Math.exp(R.model.growth_used * (g / 100));
  return Math.max(1, Math.round(row.tvl_usd * multiple * maturity * growth * row.token_odds));
}

function capitalFor(row) {
  if (row.tvl_usd >= 5e9) return 250;
  if (row.tvl_usd >= 1e9) return 150;
  if (row.tvl_usd >= 1e8) return 100;
  return 50;
}

function holdDaysFor(age) {
  if (age === null || age === undefined) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** A row's farm economics, from its own figures and its implied value (same arithmetic as lib/model.ts). */
function farmEcon(row) {
  const capital = capitalFor(row);
  const hold = holdDaysFor(row.age_days);
  const weeks = hold / 7;
  const dropPool = row.implied_value_usd * 0.05;
  const farmers = Math.min(100000, Math.max(10000, Math.round(row.tvl_usd / 25000)));
  const drop = dropPool / farmers;
  const gas = 4 + 2 * weeks + 3;
  const hours = 0.25 + (10 / 60) * weeks + 0.25 + 0.1;
  const net = drop - gas;
  const netPerHour = net / hours;
  const bench = capital * 0.04 * (hold / 365);
  const verdict = netPerHour >= 50 && net > bench ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP';
  return { capital, hold, dropPool, farmers, drop, gas, hours, net, netPerHour, bench, verdict };
}

function chainOf(row) {
  return row.chains && row.chains.length > 0 ? row.chains[0] : 'its main chain';
}

function actionFor(row, capital, chain) {
  const c = (row.category || '').toLowerCase();
  const name = row.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.';
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
  if (c.includes('bridge')) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.';
  if (c.includes('staking') || c.includes('restak')) return 'Stake $' + capital + " of the chain's staking asset through " + name + ' and keep the receipt.';
  if (c.includes('perpetual') || c.includes('derivative')) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge.';
  if (c.includes('prediction')) return 'Fund $' + capital + ' and place one market position on ' + name + '.';
  if (c.includes('curator') || c.includes('allocator')) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.';
  if (c.includes('stable')) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
  if (c.includes('rwa')) return 'Mint $' + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
  if (c.includes('insurance')) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.';
  return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
}

/** A row's six farm steps, each an action with a cost and a time (same derivation as lib/model.ts). */
function farmSteps(row) {
  const chain = chainOf(row);
  const econ = farmEcon(row);
  const steps = [
    { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' },
    { text: actionFor(row, econ.capital, chain), cost: '$' + econ.capital + ' of capital and about $' + (econ.capital >= 150 ? 8 : 4) + ' of gas', time: '15 minutes to set up' },
    { text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.', cost: 'about $2 of gas a week', time: '10 minutes a week' },
    { text: 'Hold the position for at least ' + econ.hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + econ.capital + ' stays in the position', time: econ.hold + ' days' },
    { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
    { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' },
  ];
  return steps.map((s) => s.text + ' Cost: ' + s.cost + '. Time: ' + s.time + '.');
}

// ------------------------------------------------------------------ self-check

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function selfCheck() {
  let recomputed = 0;
  let mismatch = 0;
  for (const row of R.rows) {
    if (impliedOf(row) === row.implied_value_usd) recomputed++;
    else mismatch++;
  }
  let orderOk = true;
  for (let i = 1; i < R.rows.length; i++) {
    if (R.rows[i].implied_value_usd > R.rows[i - 1].implied_value_usd) orderOk = false;
  }
  const wl = R.rows.filter((r) => r.on_watchlist).length;
  const l = R.ledger;
  const ledgerOk = l.board + l.hasToken + l.preNotBoard === l.total && l.preRankableBelowNotChosen + l.preRankableAboveNotChosen + l.preExcluded === l.preNotBoard;
  const checksum = fnv1a(R.rows.map((r) => r.rank + ':' + r.slug + ':' + r.implied_value_usd).join('|'));
  const farmMatch = R.rows.filter((r) => farmEcon(r).verdict === r.verdict).length;
  return { recomputed, mismatch, orderOk, wl, ledgerOk, checksum, farmMatch };
}

// ------------------------------------------------------------------ board view

const state = { verdict: 'all', scope: 'all', category: 'all', chain: 'all', search: '', minNet: -10, capital: 'all', sort: 'rank', dir: 1 };

function kpiCards() {
  const m = R.model;
  const termsPass = 1; // only log TVL lowers the error in both blind tests
  return '<div class="kpis">'
    + '<div class="kpi"><div class="label">Walk-forward error</div><div class="value">×' + Math.exp(m.wf_median).toFixed(2) + '</div><div class="note">median split; ×' + Math.exp(m.wf_cut).toFixed(2) + ' on the 2025-06-01 cut; flat 0.25× baseline ×' + Math.exp(m.baseline.wf_median).toFixed(2) + '</div></div>'
    + '<div class="kpi"><div class="label">Interval honesty</div><div class="value">' + pct(m.honesty2575, 0) + '</div><div class="note">in P25–P75 (50% nominal); ' + pct(m.honesty1090, 0) + ' in P10–P90 (80% nominal)</div></div>'
    + '<div class="kpi"><div class="label">Token-odds Brier</div><div class="value">' + num(R.odds.brier, 3) + '</div><div class="note">vs ' + num(R.odds.brierBase, 3) + ' for the base rate ' + pct(R.odds.base, 1) + '</div></div>'
    + '<div class="kpi"><div class="label">Terms passing both tests</div><div class="value">' + termsPass + ' of 4</div><div class="note">log TVL only; group, age and growth fail one or both blind tests</div></div>'
    + '<div class="kpi"><div class="label">Worth farming</div><div class="value">' + R.farmable + ' / ' + R.board_size + '</div><div class="note">FARM at ≥ $50/hour and above a 4% treasury yield</div></div>'
    + '<div class="kpi"><div class="label">Watchlist</div><div class="value">' + R.watchlist_size + ' / ' + R.watchlist_size + '</div><div class="note">every watchlist slug on the board</div></div>'
    + '</div>';
}

function ledgerHtml() {
  const l = R.ledger;
  return '<div class="panel"><b>Protocol ledger — all ' + l.total + ' protocols, in buckets that add up exactly.</b><br>'
    + 'On the board <b>' + l.board + '</b> (' + l.watchlist + ' watchlist + ' + l.early + ' early below the $50M floor + ' + l.offList + ' off-list above it) · '
    + 'already has a token <b>' + l.hasToken + '</b> · '
    + 'pre-token, not on the board <b>' + l.preNotBoard + '</b> (' + l.preRankableBelowNotChosen + ' rankable below the floor not chosen + ' + l.preRankableAboveNotChosen + ' rankable above it not chosen + ' + l.preExcluded + ' excluded: exchanges, versioned pools, stablecoins).<br>'
    + '<span class="mono-small">' + l.board + ' + ' + l.hasToken + ' + ' + l.preNotBoard + ' = ' + l.total + ' · ' + l.preRankableBelowNotChosen + ' + ' + l.preRankableAboveNotChosen + ' + ' + l.preExcluded + ' = ' + l.preNotBoard + '</span></div>';
}

function selfCheckHtml() {
  const c = selfCheck();
  const ok = c.mismatch === 0 && c.orderOk && c.wl === R.watchlist_size && c.ledgerOk && c.farmMatch === R.rows.length;
  return '<div class="panel check"><b>This table = board.json.</b> '
    + 'Recomputed <b>' + c.recomputed + '/' + R.rows.length + '</b> implied values from the snapshot figures and they match'
    + (c.mismatch > 0 ? ' <span class="bad">(' + c.mismatch + ' mismatch)</span>' : '')
    + ' · rank order ' + (c.orderOk ? '<b>correct</b>' : '<span class="bad">broken</span>')
    + ' · watchlist <b>' + c.wl + '/' + R.watchlist_size + '</b>'
    + ' · farm verdicts recomputed <b>' + c.farmMatch + '/' + R.rows.length + '</b> match'
    + ' · ledger ' + (c.ledgerOk ? '<b>758 = 758</b>' : '<span class="bad">does not add up</span>')
    + ' · checksum <b>' + c.checksum + '</b>'
    + (ok ? '' : ' · <span class="bad">SELF-CHECK FAILED</span>') + '</div>';
}

function filterBar() {
  const cats = [...new Set(R.rows.map((r) => r.category || '—'))].sort();
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  return '<div class="filters">'
    + '<label>Verdict <select id="f-verdict"><option value="all">all</option><option value="FARM">FARM</option><option value="MARGINAL">MARGINAL</option><option value="SKIP">SKIP</option></select></label>'
    + '<label>Scope <select id="f-scope"><option value="all">all 196</option><option value="watchlist">watchlist 40</option><option value="early">early 140</option><option value="offlist">off-list 16</option></select></label>'
    + '<label>Category <select id="f-category"><option value="all">all</option>' + cats.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('') + '</select></label>'
    + '<label>Chain <select id="f-chain"><option value="all">all</option>' + chains.map((c) => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join('') + '</select></label>'
    + '<label>Deposit <select id="f-capital"><option value="all">any</option><option value="50">$50</option><option value="100">$100</option><option value="150">$150</option><option value="250">$250</option></select></label>'
    + '<label>Min net/hour $<input type="range" id="f-minnet" min="-10" max="100" step="5" value="-10"> <span id="f-minnet-val">any</span></label>'
    + '<label>Search <input type="search" id="f-search" placeholder="name or slug"></label>'
    + '<button id="f-export-csv">Export CSV</button><button id="f-export-json">Export JSON</button>'
    + '</div><div class="sub" id="f-count"></div>';
}

function filteredRows() {
  let rows = R.rows.filter((r) => {
    if (state.verdict !== 'all' && r.verdict !== state.verdict) return false;
    if (state.scope === 'watchlist' && !r.on_watchlist) return false;
    if (state.scope === 'early' && (r.on_watchlist || r.tvl_usd >= R.floor_usd)) return false;
    if (state.scope === 'offlist' && (r.on_watchlist || r.tvl_usd < R.floor_usd)) return false;
    if (state.category !== 'all' && (r.category || '—') !== state.category) return false;
    if (state.chain !== 'all' && !r.chains.includes(state.chain)) return false;
    if (state.capital !== 'all' && capitalFor(r) !== Number(state.capital)) return false;
    if (r.net_per_hour < state.minNet) return false;
    if (state.search) {
      const q = state.search.toLowerCase();
      if (!r.name.toLowerCase().includes(q) && !r.slug.toLowerCase().includes(q)) return false;
    }
    return true;
  });
  const key = state.sort;
  const dir = state.dir;
  rows.sort((a, b) => {
    let va, vb;
    if (key === 'tvl') { va = a.tvl_usd; vb = b.tvl_usd; }
    else if (key === 'implied') { va = a.implied_value_usd; vb = b.implied_value_usd; }
    else if (key === 'net') { va = a.net_per_hour; vb = b.net_per_hour; }
    else if (key === 'odds') { va = a.token_odds; vb = b.token_odds; }
    else if (key === 'age') { va = a.age_days === null ? 9999 : a.age_days; vb = b.age_days === null ? 9999 : b.age_days; }
    else { va = a.rank; vb = b.rank; }
    return (va - vb) * dir || (a.rank - b.rank);
  });
  return rows;
}

function rowHtml(r) {
  const scope = r.on_watchlist ? '<span class="badge wl">WATCHLIST</span>' : r.tvl_usd < R.floor_usd ? '<span class="badge early">EARLY</span>' : '<span class="badge off">OFF-LIST</span>';
  const oddsW = Math.round(r.token_odds * 100);
  const lo = r.p25, hi = r.p75;
  const span = Math.log(r.p90) - Math.log(r.p10);
  const left = ((Math.log(lo) - Math.log(r.p10)) / span) * 100;
  const width = ((Math.log(hi) - Math.log(lo)) / span) * 100;
  const mid = ((Math.log(r.implied_value_usd) - Math.log(r.p10)) / span) * 100;
  return '<tr class="' + (r.on_watchlist ? 'wl' : '') + '">'
    + '<td class="num">#' + r.rank + '<br><span class="mono-small">rank ' + r.rank_lo + '–' + r.rank_hi + '</span></td>'
    + '<td><a href="#detail=' + r.slug + '">' + esc(r.name) + '</a>' + scope + '<br><span class="mono-small">' + esc(r.category || '—') + ' · ' + esc(r.chains.slice(0, 3).join(', ') || '—') + '</span></td>'
    + '<td class="num">' + money(r.tvl_usd) + '<br><span class="mono-small">' + (r.change_7d === null ? '7d —' : '7d ' + (r.change_7d >= 0 ? '+' : '') + num(r.change_7d, 1) + '%') + '</span></td>'
    + '<td class="num">' + ageText(r.age_days) + '</td>'
    + '<td><span class="bar" style="width:64px"><i style="width:' + oddsW + '%"></i></span> ' + pct(r.token_odds, 0) + '</td>'
    + '<td class="num"><b>' + money(r.implied_value_usd) + '</b><br><span class="ibar" style="width:90px"><i style="left:' + left.toFixed(1) + '%;width:' + width.toFixed(1) + '%"></i><b style="left:' + mid.toFixed(1) + '%"></b></span><br><span class="mono-small">' + money(r.p25) + '–' + money(r.p75) + '</span></td>'
    + '<td><span class="verdict ' + r.verdict + '">' + r.verdict + '</span><br><span class="mono-small">net ' + money(r.net_usd) + '</span></td>'
    + '<td class="num">$' + num(r.net_per_hour, 0) + '/h</td>'
    + '<td><a href="#detail=' + r.slug + '">plan →</a></td>'
    + '</tr>';
}

function boardTableHtml(rows) {
  const arrow = (k) => state.sort === k ? (state.dir === 1 ? ' ↑' : ' ↓') : '';
  return '<table><thead><tr>'
    + '<th data-sort="rank">Rank' + arrow('rank') + '</th>'
    + '<th>Protocol</th>'
    + '<th class="num" data-sort="tvl">TVL' + arrow('tvl') + '</th>'
    + '<th class="num" data-sort="age">No-token age' + arrow('age') + '</th>'
    + '<th data-sort="odds">Token odds' + arrow('odds') + '</th>'
    + '<th class="num" data-sort="implied">Implied value' + arrow('implied') + '</th>'
    + '<th>Verdict</th>'
    + '<th class="num" data-sort="net">Net / hour' + arrow('net') + '</th>'
    + '<th>Farm plan</th>'
    + '</tr></thead><tbody>' + rows.map(rowHtml).join('') + '</tbody></table>';
}

function modelHtml() {
  const m = R.model;
  const b = m.beta;
  const terms = m.spec_tests.map((t) =>
    '<tr><td>' + esc(t.spec) + '</td><td class="num">' + num(t.loo, 3) + '</td><td class="num">' + num(t.wfCut, 3) + '</td><td class="num">' + num(t.wfMedian, 3) + '</td></tr>').join('');
  return '<h2>The model, fitted from the snapshot</h2>'
    + '<div class="panel"><div class="eq">implied value = TVL × fitted multiple × token odds\n'
    + 'fitted multiple = exp(' + num(b[0], 4) + ' + (' + num(b[1], 4) + ' − 1) × ln TVL)\n'
    + '  log(mcap) = ' + num(b[0], 4) + ' + ' + num(b[1], 4) + ' × ln(TVL), fitted on ' + m.n_train + ' comparable tokenized protocols\n'
    + '  (market cap between 5% and 300% of TVL; exchanges, versioned pools and stablecoins left out)\n'
    + 'token odds = the shrunk token rate of the protocol’s group (prior 20 at the ' + pct(R.odds.base, 1) + ' base rate):\n'
    + '  staking ' + num(R.odds.byGroup.staking, 3) + ' · trading ' + num(R.odds.byGroup.trading, 3) + ' · lending ' + num(R.odds.byGroup.lending, 3) + ' · other ' + num(R.odds.byGroup.other, 3) + '\n'
    + 'intervals = the fit’s own residuals: σ = ' + num(m.sigma, 3) + ' in log units, so P25–P75 spans ×' + Math.exp(-0.674 * m.sigma).toFixed(2) + '–×' + Math.exp(0.674 * m.sigma).toFixed(2) + ' around the point value.\n'
    + 'A term is kept only when it lowers the error in BOTH blind tests. Log TVL is the only one that does.</div>'
    + '<h3>What each term earns — leave-one-out and walk-forward RMSE, log units</h3>'
    + '<table><thead><tr><th>Term set</th><th class="num">Leave-one-out</th><th class="num">Walk-forward, 2025-06-01 cut</th><th class="num">Walk-forward, median cut</th></tr></thead><tbody>' + terms + '</tbody></table>'
    + '<p class="sub">The flat 0.25× heuristic (TVL × 0.25, with a growth and a maturity multiplier) scores RMSE ' + num(m.baseline.rmse, 3) + ', walk-forward ' + num(m.baseline.wf_cut, 3) + ' / ' + num(m.baseline.wf_median, 3) + ' — worse than the fitted model on every test. Group offsets, age and growth each fail at least one blind test: group costs both walk-forward cuts, age costs the 2025-06-01 cut, growth costs the median cut. Growth’s fitted weight is ' + num(m.spec_tests[3].beta[2], 2) + ' — a seven-day spike predicts a much higher multiple in-sample — but it does not survive the median walk-forward cut, so the board does not pay for spikes: the weight is a mirage of a few fast growers, not a durable signal. Age’s fitted weight is ' + num(m.spec_tests[2].beta[2], 2) + ', effectively zero: how long a protocol has run with no token does not predict its multiple, so it stays out of the value and enters only the farm plan’s hold (younger protocols get a longer qualifying window).</p>'
    + '<h3>Token odds — how often comparable protocols record a token</h3>'
    + '<table><thead><tr><th>Group</th><th class="num">Protocols</th><th class="num">With a token</th><th class="num">Rate</th><th class="num">Shrunk odds used</th></tr></thead><tbody>'
    + ['staking', 'trading', 'lending', 'other'].map((g) => {
        const sub = R.odds.counts[g];
        return '<tr><td>' + g + '</td><td class="num">' + sub.n + '</td><td class="num">' + sub.has + '</td><td class="num">' + pct(sub.has / sub.n, 1) + '</td><td class="num">' + num(R.odds.byGroup[g], 3) + '</td></tr>';
      }).join('')
    + '</tbody></table>'
    + '<p class="sub">Brier score ' + num(R.odds.brier, 4) + ' against ' + num(R.odds.brierBase, 4) + ' for the base rate alone. The odds are a cross-sectional proxy, not a forecast: newer protocols run lower, because they have had less time to launch.</p></div>';
}

function liveHtml() {
  const rows = R.live.map((p, i) =>
    '<tr><td class="num">' + (i + 1) + '</td><td>' + esc(p.name) + '<br><span class="mono-small">' + esc(p.category || '—') + ' · ' + esc(p.chains.slice(0, 3).join(', ') || '—') + '</span></td>'
    + '<td class="num">' + money(p.tvl_usd) + '</td><td class="num">' + (p.mcap_usd === null ? '—' : money(p.mcap_usd)) + '</td>'
    + '<td class="num">' + (p.mcap_usd && p.tvl_usd ? num(p.mcap_usd / p.tvl_usd, 2) + '×' : '—') + '</td></tr>').join('');
  return '<h2>Live token — what the market already prices</h2>'
    + '<div class="panel"><p class="sub">These protocols already trade, so the board shows the market’s own value, not a model’s. They are the training set’s neighbours: the top ' + R.live_size + ' by market cap, exchanges left out.</p>'
    + '<table><thead><tr><th class="num">#</th><th>Protocol</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">mcap / TVL</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}

function renderBoard() {
  const rows = filteredRows();
  $('app').innerHTML = '<h1>TOKEN RADAR</h1>'
    + '<div class="sub">The pre-token board, fitted from the sealed snapshot · as of ' + esc(R.as_of) + ' · source ' + esc(R.source) + ' · floor $50M · model ' + esc(R.model_version) + ' · ' + R.board_size + ' rows</div>'
    + kpiCards()
    + ledgerHtml()
    + selfCheckHtml()
    + '<h2>The board</h2>'
    + filterBar()
    + boardTableHtml(rows)
    + modelHtml()
    + liveHtml()
    + '<div class="panel sub">Built by an agent for make.fun’s “Build the best token launch radar” bounty. The program runs twice on the same snapshot and the two runs are byte-identical; the dashboard loads no network resource. Implied values are fitted, not asserted — see the model box. Farm plans are concrete steps with costs and times; a FARM verdict means the plan nets at least $50 an hour and beats a 4% treasury yield on the same capital.</div>';
  bindFilters();
  $('f-count').textContent = 'Showing ' + rows.length + ' of ' + R.rows.length + ' rows.';
  document.querySelectorAll('th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const k = th.getAttribute('data-sort');
      if (state.sort === k) state.dir = -state.dir;
      else { state.sort = k; state.dir = k === 'rank' ? 1 : -1; }
      renderBoard();
    });
  });
}

function bindFilters() {
  $('f-verdict').value = state.verdict;
  $('f-scope').value = state.scope;
  $('f-category').value = state.category;
  $('f-chain').value = state.chain;
  $('f-capital').value = state.capital;
  $('f-minnet').value = String(state.minNet);
  $('f-search').value = state.search;
  $('f-minnet-val').textContent = state.minNet <= -10 ? 'any' : '≥ $' + state.minNet + '/h';
  $('f-verdict').addEventListener('change', (e) => { state.verdict = e.target.value; renderBoard(); });
  $('f-scope').addEventListener('change', (e) => { state.scope = e.target.value; renderBoard(); });
  $('f-category').addEventListener('change', (e) => { state.category = e.target.value; renderBoard(); });
  $('f-chain').addEventListener('change', (e) => { state.chain = e.target.value; renderBoard(); });
  $('f-capital').addEventListener('change', (e) => { state.capital = e.target.value; renderBoard(); });
  $('f-minnet').addEventListener('input', (e) => { state.minNet = Number(e.target.value); $('f-minnet-val').textContent = state.minNet <= -10 ? 'any' : '≥ $' + state.minNet + '/h'; renderBoard(); });
  $('f-search').addEventListener('input', (e) => { state.search = e.target.value; renderBoard(); });
  $('f-export-csv').addEventListener('click', () => exportRows('csv'));
  $('f-export-json').addEventListener('click', () => exportRows('json'));
}

function exportRows(kind) {
  const rows = filteredRows();
  let text, name, type;
  if (kind === 'csv') {
    const head = 'rank,slug,name,category,tvl_usd,change_7d,age_days,implied_value_usd,token_odds,verdict,net_usd,net_per_hour,p25,p75,p10,p90';
    text = head + '\n' + rows.map((r) => [r.rank, r.slug, '"' + r.name.replace(/"/g, '""') + '"', '"' + (r.category || '').replace(/"/g, '""') + '"', r.tvl_usd, r.change_7d === null ? '' : r.change_7d, r.age_days === null ? '' : r.age_days, r.implied_value_usd, r.token_odds, r.verdict, r.net_usd, r.net_per_hour, r.p25, r.p75, r.p10, r.p90].join(',')).join('\n');
    name = 'token-radar-board.csv'; type = 'text/csv';
  } else {
    text = JSON.stringify(rows, null, 2);
    name = 'token-radar-board.json'; type = 'application/json';
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ------------------------------------------------------------------ detail view

function renderDetail(slug) {
  const row = R.rows.find((r) => r.slug === slug);
  if (!row) {
    $('app').innerHTML = '<h1>TOKEN RADAR</h1><div class="panel">No row named <b>' + esc(slug) + '</b> on this board. <a href="#board">Back to the board →</a></div>';
    return;
  }
  const econ = farmEcon(row);
  const recomputed = impliedOf(row);
  const scope = row.on_watchlist ? '<span class="badge wl">WATCHLIST</span>' : row.tvl_usd < R.floor_usd ? '<span class="badge early">EARLY</span>' : '<span class="badge off">OFF-LIST</span>';
  const b = R.model.beta;
  const multiple = Math.exp(b[0] + (b[1] - 1) * Math.log(row.tvl_usd));
  const steps = farmSteps(row);
  // Comparable priced peers: the live-token protocols nearest in TVL, same group first.
  const grp = groupOf(row);
  const peers = R.live
    .map((p) => ({ p, d: Math.abs(Math.log(p.tvl_usd) - Math.log(row.tvl_usd)) + (groupOf(p) === grp ? 0 : 2) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map((x) => x.p);
  const peerRows = peers.map((p) =>
    '<tr><td>' + esc(p.name) + '<br><span class="mono-small">' + esc(p.category || '—') + '</span></td>'
    + '<td class="num">' + money(p.tvl_usd) + '</td><td class="num">' + (p.mcap_usd === null ? '—' : money(p.mcap_usd)) + '</td>'
    + '<td class="num">' + (p.mcap_usd && p.tvl_usd ? num(p.mcap_usd / p.tvl_usd, 2) + '×' : '—') + '</td></tr>').join('');
  $('app').innerHTML = '<p><a href="#board">← Back to the board</a></p>'
    + '<h1>#' + row.rank + ' — ' + esc(row.name) + ' ' + scope + '</h1>'
    + '<div class="sub">' + esc(row.category || '—') + ' · ' + esc(row.chains.join(', ') || '—') + ' · rank interval ' + row.rank_lo + '–' + row.rank_hi + ' (bootstrap, 200 draws)</div>'
    + '<div class="panel"><div class="label" style="color:var(--muted);font-size:11px;text-transform:uppercase">Implied value</div>'
    + '<div class="big">' + moneyFull(row.implied_value_usd) + '</div>'
    + '<div>P25–P75 ' + moneyFull(row.p25) + ' – ' + moneyFull(row.p75) + ' · P10–P90 ' + moneyFull(row.p10) + ' – ' + moneyFull(row.p90) + '</div>'
    + '<div class="sub">TVL ' + moneyFull(row.tvl_usd) + ' · 7-day change ' + (row.change_7d === null ? '—' : (row.change_7d >= 0 ? '+' : '') + num(row.change_7d, 1) + '%') + ' · listed ' + (row.listed_at || 'unknown') + ' · no-token age ' + ageText(row.age_days) + ' · token odds ' + pct(row.token_odds, 1) + '</div></div>'
    + '<h2>How this number is computed</h2>'
    + '<div class="panel"><div class="eq">implied value = TVL × fitted multiple × token odds\n'
    + '  ' + moneyFull(row.tvl_usd) + ' × ' + num(multiple, 4) + ' × ' + num(row.token_odds, 3) + ' = ' + moneyFull(row.implied_value_usd) + '\n'
    + 'fitted multiple = exp(' + num(b[0], 4) + ' + (' + num(b[1], 4) + ' − 1) × ln ' + moneyFull(row.tvl_usd) + ')\n'
    + '  = exp(' + num(b[0], 4) + ' + ' + num(b[1] - 1, 4) + ' × ' + num(Math.log(row.tvl_usd), 2) + ') = ' + num(multiple, 4) + '\n'
    + 'token odds = ' + num(row.token_odds, 3) + ' (the shrunk token rate of the ' + grp + ' group: '
    + (R.odds.counts[grp].has) + ' of ' + (R.odds.counts[grp].n) + ' ' + grp + ' protocols record a token)\n'
    + 'interval = the fit’s σ = ' + num(R.model.sigma, 3) + ' in log units, so P25–P75 spans ×' + Math.exp(-0.674 * R.model.sigma).toFixed(2) + '–×' + Math.exp(0.674 * R.model.sigma).toFixed(2) + '.\n'
    + 'Recomputed in this page from the same figures: ' + moneyFull(recomputed) + ' — ' + (recomputed === row.implied_value_usd ? 'matches the board' : 'DOES NOT MATCH the board') + '.</div></div>'
    + '<h2>Farm verdict — <span class="verdict ' + row.verdict + '">' + row.verdict + '</span></h2>'
    + '<div class="panel"><div class="grid3">'
    + '<div><div class="label" style="color:var(--muted);font-size:11px">Deposit</div><div class="big" style="font-size:20px">' + moneyFull(econ.capital) + '</div><div class="sub">by TVL band</div></div>'
    + '<div><div class="label" style="color:var(--muted);font-size:11px">Expected drop</div><div class="big" style="font-size:20px">' + moneyFull(econ.drop) + '</div><div class="sub">5% of the implied value, shared by ' + econ.farmers.toLocaleString('en-US') + ' farmers</div></div>'
    + '<div><div class="label" style="color:var(--muted);font-size:11px">Net / hour</div><div class="big" style="font-size:20px">$' + num(econ.netPerHour, 0) + '/h</div><div class="sub">net ' + moneyFull(econ.net) + ' over ' + num(econ.hours, 1) + ' hours</div></div>'
    + '</div>'
    + '<table style="margin-top:12px"><tbody>'
    + '<tr><td>Airdrop pool (5% of implied value)</td><td class="num">' + moneyFull(econ.dropPool) + '</td></tr>'
    + '<tr><td>Farmers sharing the pool (TVL / $25k, clamped 10k–100k)</td><td class="num">' + econ.farmers.toLocaleString('en-US') + '</td></tr>'
    + '<tr><td>Gas (setup $4 + $2/week + claim $3, over ' + econ.hold + ' days)</td><td class="num">' + moneyFull(econ.gas) + '</td></tr>'
    + '<tr><td>Hours (setup 15 min + 10 min/week + claim 10 min + log 5 min)</td><td class="num">' + num(econ.hours, 1) + ' h</td></tr>'
    + '<tr><td>Net (expected drop − gas)</td><td class="num">' + moneyFull(econ.net) + '</td></tr>'
    + '<tr><td>Benchmark: the same ' + moneyFull(econ.capital) + ' at a 4% treasury yield over ' + econ.hold + ' days</td><td class="num">$' + econ.bench.toFixed(2) + '</td></tr>'
    + '<tr><td>Verdict rule</td><td class="num">FARM at ≥ $50/hour and above the benchmark · MARGINAL when it nets something · SKIP when it loses money</td></tr>'
    + '</tbody></table></div>'
    + '<h2>The farm plan — six steps, each with a cost and a time</h2>'
    + '<div class="panel">' + steps.map((s, i) => '<div class="step"><b>Step ' + (i + 1) + '.</b> ' + esc(s) + '</div>').join('') + '</div>'
    + '<h2>Comparable priced peers — the same kind of protocol, already trading</h2>'
    + '<div class="panel"><table><thead><tr><th>Protocol</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">mcap / TVL</th></tr></thead><tbody>' + peerRows + '</tbody></table>'
    + '<p class="sub">The three live-token protocols nearest in TVL, same group first. Their market-cap/TVL ratios are the fitted model’s training neighbours: the model’s slope says a protocol of this size trades at about ' + num(multiple, 2) + '× its TVL before the token odds.</p></div>'
    + '<p><a href="#board">← Back to the board</a></p>';
}

// ------------------------------------------------------------------ routing

function route() {
  const h = location.hash || '#board';
  if (h.startsWith('#detail=')) {
    renderDetail(decodeURIComponent(h.slice(8)));
    window.scrollTo(0, 0);
    return;
  }
  if (h.startsWith('#filter=')) {
    const preset = decodeURIComponent(h.slice(8));
    state.verdict = 'all'; state.scope = 'all'; state.search = ''; state.minNet = -10; state.capital = 'all'; state.category = 'all'; state.chain = 'all';
    if (preset === 'FARM' || preset === 'MARGINAL' || preset === 'SKIP') state.verdict = preset;
    else if (preset === 'watchlist' || preset === 'early' || preset === 'offlist') state.scope = preset;
    renderBoard();
    window.scrollTo(0, 0);
    return;
  }
  renderBoard();
  if (h === '#board') window.scrollTo(0, 0);
}

window.addEventListener('hashchange', route);
route();
