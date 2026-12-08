(() => {
  const R = window.RADAR;
  if (!R) return;

  const state = {
    view: 'radar',
    search: '',
    tier: 'all',
    cat: '',
    chain: '',
    sort: 'rank',
    selectedSlug: R.rows[0]?.slug ?? '',
    weights: {
      growth_weight: R.model.growth_weight,
      maturity_range: R.model.maturity_range,
      chain_step: R.model.chain_step,
      multiple_cap: R.model.multiple_cap,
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
    if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
    return `$${Math.round(n)}`;
  }

  function fmtPct(n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return '<span class="muted">—</span>';
    const cls = n >= 0 ? 'pos' : 'neg';
    const sign = n > 0 ? '+' : '';
    return `<span class="${cls}">${sign}${n.toFixed(1)}%</span>`;
  }

  function computedRows() {
    const w = state.weights;
    const rows = R.rows.map((row) => {
      const baseMult = Math.min(w.multiple_cap, row.base_multiple);
      const rawG = row.change_7d ?? 0;
      const gPct = Math.min(R.model.growth_cap, Math.max(R.model.growth_floor, rawG));
      const gMult = 1 + (gPct / 100) * w.growth_weight;
      const age = row.age_days ?? R.model.unknown_age_days;
      const mMult = R.model.maturity_floor + (Math.min(Math.max(age, 0), R.model.maturity_days) / R.model.maturity_days) * w.maturity_range;
      const extraChains = Math.min(Math.max(row.chains.length - 1, 0), R.model.chain_max_extra);
      const cMult = 1 + extraChains * w.chain_step;
      const implied = Math.max(1, Math.round(row.tvl_usd * baseMult * gMult * mMult * cMult));
      return {
        ...row,
        base_multiple: baseMult,
        growth_multiplier: gMult,
        maturity_multiplier: mMult,
        chain_multiplier: cMult,
        implied_value_usd: implied,
      };
    });
    rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || a.slug.localeCompare(b.slug));
    rows.forEach((r, idx) => { r.rank = idx + 1; });
    return rows;
  }

  function filteredRows(allRows) {
    const q = state.search.trim().toLowerCase();
    const out = allRows.filter((r) => {
      if (state.tier === 'watchlist' && !r.on_watchlist) return false;
      if (state.tier === 'early' && r.on_watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && !r.chains.includes(state.chain)) return false;
      if (q) {
        const hay = `${r.name} ${r.slug} ${r.category ?? ''} ${r.chains.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (state.sort === 'tvl') out.sort((a, b) => b.tvl_usd - a.tvl_usd);
    else if (state.sort === 'growth') out.sort((a, b) => (b.change_7d ?? -999) - (a.change_7d ?? -999));
    else if (state.sort === 'age') out.sort((a, b) => (b.age_days ?? -1) - (a.age_days ?? -1));
    else out.sort((a, b) => a.rank - b.rank);
    return out;
  }

  function renderKpis(allRows) {
    const totalImplied = allRows.reduce((acc, r) => acc + r.implied_value_usd, 0);
    const watchCount = allRows.filter((r) => r.on_watchlist).length;
    $('kpi-strip').innerHTML = `
      <div class="kpi">
        <div class="kpi-label">Board Implied Value</div>
        <div class="kpi-val">${fmtUsd(totalImplied)}</div>
        <div class="kpi-sub">${allRows.length} pre-token protocols ranked</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Watchlist Coverage</div>
        <div class="kpi-val pos">${watchCount} / ${R.watchlist_size}</div>
        <div class="kpi-sub">Floor ≥ ${fmtUsd(R.floor_usd)} TVL</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Discovery Radar</div>
        <div class="kpi-val">${R.early_size}</div>
        <div class="kpi-sub">Pre-token outside watchlist</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Live Median Mcap / TVL</div>
        <div class="kpi-val">${R.global_median_mcap_tvl.toFixed(3)}x</div>
        <div class="kpi-sub">${R.live_size} live-token comps separated</div>
      </div>
    `;
  }

  function renderDetail(row) {
    const panel = $('detail-panel');
    if (!row) {
      panel.innerHTML = '<p class="muted">No protocol matches the active filters.</p>';
      return;
    }
    const tierBadge = row.on_watchlist
      ? '<span class="badge badge-watch">Watchlist ≥$50M</span>'
      : '<span class="badge badge-early">Early Radar</span>';
    const chainsHtml = row.chains.slice(0, 6).map((c) => `<span class="badge badge-chain">${esc(c)}</span>`).join('');
    const moreChains = row.chains.length > 6 ? `<span class="badge badge-chain">+${row.chains.length - 6}</span>` : '';

    const stepsHtml = row.farm_steps
      .map(
        (s, i) => `
      <div class="step-item">
        <div class="step-top">
          <span class="step-num">${i + 1}</span>
          <div>${esc(s.action)}</div>
        </div>
        <div class="step-tags">
          <span class="stag">Cost: ${esc(s.cost)}</span>
          <span class="stag">Time: ${esc(s.time)}</span>
        </div>
      </div>`,
      )
      .join('');

    panel.innerHTML = `
      <div class="detail-head">
        <div>
          <h2>#${row.rank} ${esc(row.name)}</h2>
          <div class="muted">${esc(row.slug)} · ${esc(row.category ?? 'Uncategorized')}</div>
        </div>
        <div class="detail-hero">
          <div class="big">${fmtUsd(row.implied_value_usd)}</div>
          <div class="muted">Implied Launch Value</div>
        </div>
      </div>
      <div class="detail-chips">
        ${tierBadge}
        ${chainsHtml}${moreChains}
        <span class="badge badge-chain">Listed: ${esc(row.listed_at ?? 'Unknown')} (${row.age_days ?? '?'}d)</span>
      </div>
      <div class="model-box">
        <h3>Valuation Breakdown (${esc(R.model_version)})</h3>
        <div class="factor-grid">
          <div class="factor"><div class="flabel">Snapshot TVL</div><div class="fval">${fmtUsd(row.tvl_usd)}</div></div>
          <div class="factor"><div class="flabel">Base Multiple (${esc(row.multiple_source)})</div><div class="fval">${row.base_multiple.toFixed(3)}x</div></div>
          <div class="factor"><div class="flabel">7d Growth (${row.change_7d === null ? '—' : `${row.change_7d.toFixed(1)}%`})</div><div class="fval">${row.growth_multiplier.toFixed(3)}x</div></div>
          <div class="factor"><div class="flabel">Maturity × Multi-Chain</div><div class="fval">${row.maturity_multiplier.toFixed(3)}x × ${row.chain_multiplier.toFixed(2)}x</div></div>
        </div>
      </div>
      <div class="farm-box">
        <h3>Concrete Farm Plan</h3>
        <div class="step-list">${stepsHtml}</div>
      </div>
    `;
  }

  function renderBoard() {
    const allRows = computedRows();
    renderKpis(allRows);
    const rows = filteredRows(allRows);
    $('f-count').textContent = `${rows.length} of ${allRows.length}`;

    if (rows.length > 0 && !rows.some((r) => r.slug === state.selectedSlug)) {
      state.selectedSlug = rows[0].slug;
    }
    const maxVal = rows.reduce((m, r) => Math.max(m, r.implied_value_usd), 1);

    $('board-body').innerHTML = rows
      .map((r) => {
        const pct = Math.max(4, Math.round((r.implied_value_usd / maxVal) * 100));
        const sel = r.slug === state.selectedSlug ? 'selected' : '';
        const tier = r.on_watchlist ? '<span class="badge badge-watch">WL</span>' : '<span class="badge badge-early">Early</span>';
        const chainText = r.chains.length ? `${esc(r.chains[0])}${r.chains.length > 1 ? ` +${r.chains.length - 1}` : ''}` : '—';
        return `
        <tr class="${sel}" data-slug="${esc(r.slug)}">
          <td class="num">${r.rank}</td>
          <td>
            <div class="proto-name">${esc(r.name)}</div>
            <div class="proto-meta">${tier}<span>${esc(r.category ?? 'Other')}</span></div>
          </td>
          <td>${chainText}</td>
          <td class="num">${fmtUsd(r.tvl_usd)}</td>
          <td class="num">${fmtPct(r.change_7d)}</td>
          <td class="num">${r.age_days ?? '—'}d</td>
          <td class="num">${r.base_multiple.toFixed(2)}x</td>
          <td class="num">
            <div class="val-bar-wrap">
              <strong>${fmtUsd(r.implied_value_usd)}</strong>
              <div class="val-bar"><span style="width:${pct}%"></span></div>
            </div>
          </td>
        </tr>`;
      })
      .join('');

    const selected = rows.find((r) => r.slug === state.selectedSlug) ?? rows[0] ?? null;
    renderDetail(selected);
  }

  function renderLive() {
    $('live-count').textContent = `${R.live.length} top live-token protocols`;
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
        <td class="num">${b.median_mcap_tvl.toFixed(3)}x</td>
        <td class="num pos">${b.applied_multiple.toFixed(3)}x</td>
      </tr>`,
      )
      .join('');
  }

  function renderSandbox() {
    const defs = [
      { key: 'growth_weight', label: '7d Growth Weight', min: 0, max: 1, step: 0.05 },
      { key: 'maturity_range', label: 'Maturity Bonus Range', min: 0, max: 1, step: 0.05 },
      { key: 'chain_step', label: 'Multi-Chain Step (per chain)', min: 0, max: 0.12, step: 0.01 },
      { key: 'multiple_cap', label: 'Category Multiple Cap', min: 0.2, max: 1.5, step: 0.05 },
    ];
    $('sb-sliders').innerHTML = defs
      .map(
        (d) => `
      <div class="slider-row">
        <label><span>${d.label}</span><span class="num" id="lbl-${d.key}">${state.weights[d.key].toFixed(2)}</span></label>
        <input type="range" data-key="${d.key}" min="${d.min}" max="${d.max}" step="${d.step}" value="${state.weights[d.key]}">
      </div>`,
      )
      .join('');

    $('sb-sliders').querySelectorAll('input[type=range]').forEach((el) => {
      el.addEventListener('input', (e) => {
        const k = e.target.dataset.key;
        state.weights[k] = Number(e.target.value);
        $(`lbl-${k}`).textContent = state.weights[k].toFixed(2);
        renderBoard();
      });
    });
  }

  function initFilters() {
    const cats = [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
    const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
    $('f-cat').innerHTML += cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    $('f-chain').innerHTML += chains.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');

    $('f-search').addEventListener('input', (e) => { state.search = e.target.value; renderBoard(); });
    $('f-tier').addEventListener('change', (e) => { state.tier = e.target.value; renderBoard(); });
    $('f-cat').addEventListener('change', (e) => { state.cat = e.target.value; renderBoard(); });
    $('f-chain').addEventListener('change', (e) => { state.chain = e.target.value; renderBoard(); });
    $('f-sort').addEventListener('change', (e) => { state.sort = e.target.value; renderBoard(); });
    $('f-reset').addEventListener('click', () => {
      state.search = ''; state.tier = 'all'; state.cat = ''; state.chain = ''; state.sort = 'rank';
      $('f-search').value = ''; $('f-tier').value = 'all'; $('f-cat').value = ''; $('f-chain').value = ''; $('f-sort').value = 'rank';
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
      state.weights = {
        growth_weight: R.model.growth_weight,
        maturity_range: R.model.maturity_range,
        chain_step: R.model.chain_step,
        multiple_cap: R.model.multiple_cap,
      };
      renderSandbox();
      renderBoard();
    });
  }

  $('meta-line').textContent = `Snapshot ${R.as_of} · Model ${R.model_version} · Pre-token universe (${R.board_size} ranked)`;
  initFilters();
  renderSandbox();
  renderLive();
  renderBoard();
})();
