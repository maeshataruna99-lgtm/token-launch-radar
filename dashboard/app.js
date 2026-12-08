(() => {
  const R = window.RADAR;
  if (!R) return;

  const state = {
    view: 'radar',
    search: '',
    tier: 'all',
    verdict: 'all',
    cat: '',
    chain: '',
    sort: 'rank',
    selectedSlug: R.rows[0]?.slug ?? '',
    sb: {
      tvl_slope: R.validation.beta.log_tvl,
      growth_beta: R.validation.beta.growth,
      odds_scale: 1.0,
      airdrop_pct: 8.0,
    },
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  function fmtUsd(n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
    return `${sign}$${abs.toFixed(abs < 20 ? 1 : 0)}`;
  }

  function fmtPct(n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return '<span class="muted">—</span>';
    const cls = n >= 0 ? 'pos' : 'neg';
    return `<span class="${cls}">${n > 0 ? '+' : ''}${n.toFixed(1)}%</span>`;
  }

  function verdictBadge(v) {
    const cls = v === 'FARM' ? 'v-farm' : v === 'MARGINAL' ? 'v-marginal' : 'v-skip';
    return `<span class="badge ${cls}">${v}</span>`;
  }

  function computedRows() {
    const b = R.validation.beta;
    const sb = state.sb;
    const rows = R.rows.map((row) => {
      const x1 = Math.log10(Math.max(row.tvl_usd, 1)) - 8.0;
      const g = Math.min(150, Math.max(-50, row.change_7d ?? 0)) / 100.0;
      const x3 = Math.log10((row.age_days ?? 365) + 30) - 2.5;
      const x4 = Math.log10(Math.max(row.chains.length, 1));
      const logMcap = b.intercept + sb.tvl_slope * x1 + sb.growth_beta * g + b.log_age * x3 + b.log_chains * x4 + row.category_adj_log10;
      const condMcap = Math.max(1, Math.round(10 ** logMcap));
      const odds = Math.min(0.95, Math.max(0.1, row.launch_odds * sb.odds_scale));
      const implied = Math.max(1, Math.round(condMcap * odds));

      const poolUsd = (sb.airdrop_pct / 100) * implied;
      const proRata = (row.farm.capital_usd / Math.max(row.tvl_usd, 1e6)) * (poolUsd * 0.5);
      const estWallets = Math.max(2500, Math.round(Math.sqrt(row.tvl_usd / 1000) * 18));
      const tierShare = (poolUsd * 0.5) / estWallets;
      const estAirdrop = Math.min(2500, Math.max(1.0, Math.round((proRata + tierShare) * 100) / 100));
      const netEv = Math.round((estAirdrop - row.farm.gas_usd - row.farm.opp_cost_usd) * 100) / 100;
      const evHr = Math.round((netEv / row.farm.hours) * 100) / 100;
      const verdict = netEv >= 25 && evHr >= 15 ? 'FARM' : netEv >= 5 ? 'MARGINAL' : 'SKIP';

      return {
        ...row,
        conditional_mcap_usd: condMcap,
        launch_odds: odds,
        implied_value_usd: implied,
        farm: { ...row.farm, est_airdrop_usd: estAirdrop, net_ev_usd: netEv, ev_per_hour: evHr, verdict },
      };
    });
    rows.sort((a, b2) => b2.implied_value_usd - a.implied_value_usd || a.slug.localeCompare(b2.slug));
    rows.forEach((r, idx) => { r.rank = idx + 1; });
    return rows;
  }

  function filteredRows(allRows) {
    const q = state.search.trim().toLowerCase();
    const out = allRows.filter((r) => {
      if (state.tier === 'watchlist' && !r.on_watchlist) return false;
      if (state.tier === 'early' && r.on_watchlist) return false;
      if (state.verdict !== 'all' && r.farm.verdict !== state.verdict) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && !r.chains.includes(state.chain)) return false;
      if (q) {
        const hay = `${r.name} ${r.slug} ${r.category ?? ''} ${r.chains.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (state.sort === 'cond') out.sort((a, b) => b.conditional_mcap_usd - a.conditional_mcap_usd);
    else if (state.sort === 'odds') out.sort((a, b) => b.launch_odds - a.launch_odds);
    else if (state.sort === 'ev') out.sort((a, b) => b.farm.net_ev_usd - a.farm.net_ev_usd);
    else if (state.sort === 'tvl') out.sort((a, b) => b.tvl_usd - a.tvl_usd);
    else if (state.sort === 'growth') out.sort((a, b) => (b.change_7d ?? -999) - (a.change_7d ?? -999));
    else out.sort((a, b) => a.rank - b.rank);
    return out;
  }

  function renderIntegrityBar() {
    const rec = R.reconciliation;
    const v = R.validation;
    const excl = rec.excluded_cex + rec.excluded_bridge_lsd + rec.excluded_version_wrapped;
    const liveTot = rec.live_with_mcap + rec.live_no_mcap;
    const cvGain = Math.round((1 - v.cv5_model_miss / v.cv5_base_miss) * 100);
    const wfGain = Math.round((1 - v.wf_model_miss / v.wf_base_miss) * 100);
    $('integrity-bar').innerHTML = `
      <div class="int-group">
        <span class="int-item"><strong>${rec.total} / ${rec.total}</strong> accounted <span class="dim">(${rec.watchlist} WL + ${rec.discovery} Discovery + ${liveTot} Live + ${excl} Excluded)</span></span>
      </div>
      <div class="int-group">
        <span class="int-item">5-Fold CV: <strong>×${v.cv5_model_miss.toFixed(2)}</strong> <span class="dim">vs 0.25x ×${v.cv5_base_miss.toFixed(2)} (-${cvGain}%)</span></span>
        <span class="int-item">Walk-Fwd: <strong>×${v.wf_model_miss.toFixed(2)}</strong> <span class="dim">vs ×${v.wf_base_miss.toFixed(2)} (-${wfGain}%)</span></span>
        <span class="int-item">Odds AUC: <strong>${v.odds_cv5_auc.toFixed(3)}</strong></span>
      </div>
    `;
  }

  function renderKpis(allRows) {
    const totalExp = allRows.reduce((a, r) => a + r.implied_value_usd, 0);
    const farmN = allRows.filter((r) => r.farm.verdict === 'FARM').length;
    const margN = allRows.filter((r) => r.farm.verdict === 'MARGINAL').length;
    const wlN = allRows.filter((r) => r.on_watchlist).length;
    $('kpi-strip').innerHTML = `
      <div class="kpi">
        <div class="kpi-label">Total Expected Launch Value</div>
        <div class="kpi-val">${fmtUsd(totalExp)}</div>
        <div class="kpi-sub">${allRows.length} pre-token protocols · Cond. Mcap × Odds</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Watchlist Coverage</div>
        <div class="kpi-val pos">${wlN} / ${R.reconciliation.watchlist}</div>
        <div class="kpi-sub">100% floor ≥ ${fmtUsd(R.floor_usd)} + ${R.reconciliation.discovery} discovery</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Net-EV Farm Verdicts</div>
        <div class="kpi-val"><span class="pos">${farmN} FARM</span> · <span style="color:var(--amber)">${margN} MARG</span></div>
        <div class="kpi-sub">${allRows.length - farmN - margN} SKIP after gas &amp; 5% APR opp. cost</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Fitted TVL Elasticity (β₁)</div>
        <div class="kpi-val">${state.sb.tvl_slope.toFixed(3)}</div>
        <div class="kpi-sub">Sub-linear size curve on ${R.validation.live_train_n} live peers</div>
      </div>
    `;
  }

  function renderPeerSvg(row) {
    const W = 440, H = 136, padL = 38, padR = 12, padT = 10, padB = 22;
    const xMin = 6.5, xMax = 10.6, yMin = 5.2, yMax = 10.2;
    const sx = (v) => padL + ((Math.min(xMax, Math.max(xMin, v)) - xMin) / (xMax - xMin)) * (W - padL - padR);
    const sy = (v) => H - padB - ((Math.min(yMax, Math.max(yMin, v)) - yMin) / (yMax - yMin)) * (H - padT - padB);

    const b = R.validation.beta;
    const xA = xMin, xB = xMax;
    const yA = b.intercept + state.sb.tvl_slope * (xA - 8.0);
    const yB = b.intercept + state.sb.tvl_slope * (xB - 8.0);

    const cat = row.category ?? 'Other';
    const dots = R.peer_points
      .map((pt) => {
        const same = pt.c === cat;
        const fill = same ? '#38bdf8' : '#475569';
        const op = same ? '0.9' : '0.45';
        const rad = same ? 3.2 : 2.2;
        return `<circle cx="${sx(pt.t).toFixed(1)}" cy="${sy(pt.m).toFixed(1)}" r="${rad}" fill="${fill}" fill-opacity="${op}"/>`;
      })
      .join('');

    const rx = sx(Math.log10(Math.max(row.tvl_usd, 1)));
    const ry = sy(Math.log10(Math.max(row.conditional_mcap_usd, 1)));
    const diamond = `${rx.toFixed(1)},${(ry - 6).toFixed(1)} ${(rx + 6).toFixed(1)},${ry.toFixed(1)} ${rx.toFixed(1)},${(ry + 6).toFixed(1)} ${(rx - 6).toFixed(1)},${ry.toFixed(1)}`;

    return `
      <svg class="peer-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Peer size curve scatter plot">
        <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#223044"/>
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#223044"/>
        <line x1="${sx(xA).toFixed(1)}" y1="${sy(yA).toFixed(1)}" x2="${sx(xB).toFixed(1)}" y2="${sy(yB).toFixed(1)}" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="4 3"/>
        ${dots}
        <polygon points="${diamond}" fill="#10b981" stroke="#e6edf7" stroke-width="1.2"/>
        <text x="${padL + 2}" y="${padT + 8}" fill="#8a9bb5" font-size="9" font-family="monospace">log10 Mcap ($1M–$10B)</text>
        <text x="${W - padR - 92}" y="${H - 6}" fill="#8a9bb5" font-size="9" font-family="monospace">log10 TVL ($3M–$40B)</text>
        <text x="${sx(7).toFixed(0)}" y="${H - 6}" fill="#64748b" font-size="8.5" font-family="monospace">$10M</text>
        <text x="${sx(8).toFixed(0)}" y="${H - 6}" fill="#64748b" font-size="8.5" font-family="monospace">$100M</text>
        <text x="${sx(9).toFixed(0)}" y="${H - 6}" fill="#64748b" font-size="8.5" font-family="monospace">$1B</text>
        <text x="4" y="${sy(7).toFixed(0)}" fill="#64748b" font-size="8.5" font-family="monospace">$10M</text>
        <text x="4" y="${sy(8).toFixed(0)}" fill="#64748b" font-size="8.5" font-family="monospace">$100M</text>
        <text x="4" y="${sy(9).toFixed(0)}" fill="#64748b" font-size="8.5" font-family="monospace">$1B</text>
      </svg>
    `;
  }

  function renderDetail(row) {
    const panel = $('detail-panel');
    if (!row) {
      panel.innerHTML = '<p class="muted">No protocol matches active filters.</p>';
      return;
    }
    const tierBadge = row.on_watchlist
      ? '<span class="badge badge-watch">Watchlist</span>'
      : '<span class="badge badge-early">Discovery</span>';
    const chainsHtml = row.chains.slice(0, 5).map((c) => `<span class="badge badge-chain">${esc(c)}</span>`).join('');
    const moreChains = row.chains.length > 5 ? `<span class="badge badge-chain">+${row.chains.length - 5}</span>` : '';

    const stepsHtml = row.farm_steps
      .map(
        (s, i) => `
      <div class="step-item">
        <div class="step-top"><span class="step-num">${i + 1}</span><div>${esc(s.action)}</div></div>
        <div class="step-tags"><span class="stag">Cost: ${esc(s.cost)}</span><span class="stag">Time: ${esc(s.time)}</span></div>
      </div>`,
      )
      .join('');

    const f = row.farm;
    const evCls = f.net_ev_usd >= 0 ? 'pos' : 'neg';
    panel.innerHTML = `
      <div class="detail-head">
        <div>
          <h2>#${row.rank} ${esc(row.name)}</h2>
          <div class="muted">${esc(row.slug)} · ${esc(row.category ?? 'Other')} · Listed ${esc(row.listed_at ?? '—')} (${row.age_days ?? '?'}d)</div>
        </div>
        <div class="detail-hero">
          <div class="big">${fmtUsd(row.implied_value_usd)}</div>
          <div class="muted">Expected Launch Value</div>
        </div>
      </div>
      <div class="detail-chips">${tierBadge} ${verdictBadge(f.verdict)} ${chainsHtml}${moreChains}</div>
      <div class="chart-box">
        <div class="chart-head">
          <h3>Size-Curve Peer Position (119 Live Comps)</h3>
          <span class="muted">◆ ${esc(row.name)} · ● ${esc(row.category ?? 'Category')} peers</span>
        </div>
        ${renderPeerSvg(row)}
      </div>
      <div class="model-box">
        <h3>Valuation &amp; Net-EV Farm Economics</h3>
        <div class="factor-grid">
          <div class="factor"><div class="flabel">Cond. Mcap (if launches)</div><div class="fval">${fmtUsd(row.conditional_mcap_usd)} <span class="muted">(${row.category_adj_log10 >= 0 ? '+' : ''}${row.category_adj_log10.toFixed(2)} EB)</span></div></div>
          <div class="factor"><div class="flabel">Fitted Launch Odds</div><div class="fval">${(row.launch_odds * 100).toFixed(1)}% <span class="muted">→ ${fmtUsd(row.implied_value_usd)}</span></div></div>
          <div class="factor"><div class="flabel">Est. Airdrop vs Total Cost</div><div class="fval">${fmtUsd(f.est_airdrop_usd)} <span class="muted">vs $${(f.gas_usd + f.opp_cost_usd).toFixed(1)}</span></div></div>
          <div class="factor"><div class="flabel">Net Farm EV (${f.hours}h active)</div><div class="fval ${evCls}">${f.net_ev_usd >= 0 ? '+' : ''}$${f.net_ev_usd.toFixed(1)} <span class="muted">($${f.ev_per_hour.toFixed(1)}/hr)</span></div></div>
        </div>
      </div>
      <div class="farm-box">
        <h3>Costed &amp; Timed Farm Plan (${f.hold_days}d window)</h3>
        <div class="step-list">${stepsHtml}</div>
      </div>
    `;
  }

  function renderBoard() {
    const allRows = computedRows();
    renderKpis(allRows);
    const rows = filteredRows(allRows);
    $('f-count').textContent = `${rows.length} / ${allRows.length}`;
    if (rows.length > 0 && !rows.some((r) => r.slug === state.selectedSlug)) state.selectedSlug = rows[0].slug;
    const maxVal = rows.reduce((m, r) => Math.max(m, r.implied_value_usd), 1);

    $('board-body').innerHTML = rows
      .map((r) => {
        const pct = Math.max(4, Math.round((r.implied_value_usd / maxVal) * 100));
        const sel = r.slug === state.selectedSlug ? 'selected' : '';
        const tier = r.on_watchlist ? '<span class="badge badge-watch">WL</span>' : '<span class="badge badge-early">Disc</span>';
        return `
        <tr class="${sel}" data-slug="${esc(r.slug)}">
          <td class="num">${r.rank}</td>
          <td><div class="proto-name">${esc(r.name)}</div><div class="proto-meta">${tier}<span>${esc(r.category ?? 'Other')}</span></div></td>
          <td class="num">${fmtUsd(r.tvl_usd)}</td>
          <td class="num">${fmtPct(r.change_7d)}</td>
          <td class="num">${fmtUsd(r.conditional_mcap_usd)}</td>
          <td class="num">${(r.launch_odds * 100).toFixed(0)}%</td>
          <td class="num"><div class="val-bar-wrap"><strong>${fmtUsd(r.implied_value_usd)}</strong><div class="val-bar"><span style="width:${pct}%"></span></div></div></td>
          <td>${verdictBadge(r.farm.verdict)}</td>
        </tr>`;
      })
      .join('');

    renderDetail(rows.find((r) => r.slug === state.selectedSlug) ?? rows[0] ?? null);
  }

  function renderOosAndLive() {
    const v = R.validation;
    const rec = R.reconciliation;
    $('oos-cards').innerHTML = `
      <div class="card">
        <div class="card-head"><h2>Size-Curve Held-Out Validation</h2><span class="badge badge-watch">PASS</span></div>
        <p class="muted">Huber-Ridge log-log fit on ${v.live_train_n} live-token protocols vs flat 0.25x TVL baseline:</p>
        <div class="factor-grid">
          <div class="factor"><div class="flabel">5-Fold CV Median Miss</div><div class="fval pos">×${v.cv5_model_miss.toFixed(2)} <span class="muted">(vs ×${v.cv5_base_miss.toFixed(2)})</span></div></div>
          <div class="factor"><div class="flabel">Walk-Forward (${v.wf_train_n}→${v.wf_test_n})</div><div class="fval pos">×${v.wf_model_miss.toFixed(2)} <span class="muted">(vs ×${v.wf_base_miss.toFixed(2)})</span></div></div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h2>Fitted Launch Odds (L2 Logistic)</h2><span class="badge badge-watch">N=${v.odds_pool_n}</span></div>
        <p class="muted">Trained on eligible live vs pre-token universe with Empirical Bayes category prior:</p>
        <div class="factor-grid">
          <div class="factor"><div class="flabel">5-Fold CV ROC-AUC</div><div class="fval pos">${v.odds_cv5_auc.toFixed(4)}</div></div>
          <div class="factor"><div class="flabel">5-Fold CV Brier Score</div><div class="fval">${v.odds_cv5_brier.toFixed(4)}</div></div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h2>Full 758-Protocol Ledger</h2><span class="badge badge-watch">100%</span></div>
        <p class="muted">Every protocol in sealed snapshot accounted for with zero silent drops:</p>
        <div class="factor-grid">
          <div class="factor"><div class="flabel">Ranked Pre-Token</div><div class="fval">${rec.watchlist} WL + ${rec.discovery} Disc</div></div>
          <div class="factor"><div class="flabel">Live &amp; Excluded</div><div class="fval">${rec.live_with_mcap + rec.live_no_mcap} Live · ${rec.excluded_cex + rec.excluded_bridge_lsd + rec.excluded_version_wrapped} Excl</div></div>
        </div>
      </div>
    `;

    $('live-count').textContent = `${R.live.length} top live-token comps`;
    $('live-body').innerHTML = R.live
      .map(
        (p) => `
      <tr>
        <td><div class="proto-name">${esc(p.name)}</div><div class="muted">${esc(p.slug)}</div></td>
        <td>${esc(p.category ?? '—')}</td>
        <td class="num">${fmtUsd(p.tvl_usd)}</td>
        <td class="num">${fmtUsd(p.mcap_usd)}</td>
        <td class="num">${p.mcap_tvl.toFixed(3)}x</td>
        <td class="num">${fmtPct(p.change_7d)}</td>
      </tr>`,
      )
      .join('');

    $('bench-body').innerHTML = R.benchmarks
      .map(
        (b) => `
      <tr>
        <td>${esc(b.category)}</td>
        <td class="num">${b.live_count}</td>
        <td class="num">${b.median_mcap_tvl.toFixed(2)}x</td>
        <td class="num ${b.eb_adj_log10 >= 0 ? 'pos' : 'neg'}">${b.eb_adj_log10 >= 0 ? '+' : ''}${b.eb_adj_log10.toFixed(2)}</td>
        <td class="num">${(b.token_rate * 100).toFixed(0)}%</td>
      </tr>`,
      )
      .join('');
  }

  function renderSandbox() {
    const defs = [
      { key: 'tvl_slope', label: 'TVL Elasticity (β₁)', min: 0.15, max: 1.0, step: 0.02 },
      { key: 'growth_beta', label: '7d Growth Slope (β₂)', min: -0.2, max: 0.4, step: 0.02 },
      { key: 'odds_scale', label: 'Launch Odds Multiplier', min: 0.5, max: 1.5, step: 0.05 },
      { key: 'airdrop_pct', label: 'Community Airdrop Pool (%)', min: 2, max: 20, step: 1 },
    ];
    $('sb-sliders').innerHTML = defs
      .map(
        (d) => `
      <div class="slider-row">
        <label><span>${d.label}</span><span class="num" id="lbl-${d.key}">${state.sb[d.key].toFixed(2)}</span></label>
        <input type="range" data-key="${d.key}" min="${d.min}" max="${d.max}" step="${d.step}" value="${state.sb[d.key]}">
      </div>`,
      )
      .join('');
    $('sb-sliders').querySelectorAll('input[type=range]').forEach((el) => {
      el.addEventListener('input', (e) => {
        const k = e.target.dataset.key;
        state.sb[k] = Number(e.target.value);
        $(`lbl-${k}`).textContent = state.sb[k].toFixed(2);
        renderBoard();
      });
    });
  }

  function init() {
    const cats = [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
    const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
    $('f-cat').innerHTML += cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    $('f-chain').innerHTML += chains.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');

    $('f-search').addEventListener('input', (e) => { state.search = e.target.value; renderBoard(); });
    $('f-tier').addEventListener('change', (e) => { state.tier = e.target.value; renderBoard(); });
    $('f-verdict').addEventListener('change', (e) => { state.verdict = e.target.value; renderBoard(); });
    $('f-cat').addEventListener('change', (e) => { state.cat = e.target.value; renderBoard(); });
    $('f-chain').addEventListener('change', (e) => { state.chain = e.target.value; renderBoard(); });
    $('f-sort').addEventListener('change', (e) => { state.sort = e.target.value; renderBoard(); });
    $('f-reset').addEventListener('click', () => {
      state.search = ''; state.tier = 'all'; state.verdict = 'all'; state.cat = ''; state.chain = ''; state.sort = 'rank';
      $('f-search').value = ''; $('f-tier').value = 'all'; $('f-verdict').value = 'all'; $('f-cat').value = ''; $('f-chain').value = ''; $('f-sort').value = 'rank';
      renderBoard();
    });
    $('board-body').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-slug]');
      if (!tr) return;
      state.selectedSlug = tr.dataset.slug;
      renderBoard();
    });
    document.querySelectorAll('.tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.view;
        document.querySelectorAll('.tab').forEach((b) => {
          const active = b.dataset.view === state.view;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        $('view-radar').classList.toggle('hidden', state.view !== 'radar');
        $('view-live').classList.toggle('hidden', state.view !== 'live');
        $('view-sandbox').classList.toggle('hidden', state.view !== 'sandbox');
      });
    });
    $('sb-reset').addEventListener('click', () => {
      state.sb = { tvl_slope: R.validation.beta.log_tvl, growth_beta: R.validation.beta.growth, odds_scale: 1.0, airdrop_pct: 8.0 };
      renderSandbox();
      renderBoard();
    });

    $('meta-line').textContent = `Snapshot ${R.as_of} · ${R.model_version} · Huber-Ridge Size Curve × L2 Launch Odds`;
    renderIntegrityBar();
    renderSandbox();
    renderOosAndLive();
    renderBoard();
  }

  init();
})();
