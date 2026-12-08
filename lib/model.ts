// Econometric Token Launch Radar model (Node 22, standard library only, deterministic).
//
// 1. Full 758-protocol accounting: reconciles every snapshot row into Watchlist (40), Discovery (158),
//    Live-with-Mcap (119), Live-no-Mcap (283), and Excluded (CEX, Bridge/LSD, Versioned/Wrapped).
// 2. Fitted Huber-Ridge log-log size curve trained on the 119 live-token protocols with Empirical Bayes
//    category shrinkage, validated out-of-sample via 5-fold CV and temporal walk-forward splits.
// 3. L2-regularized logistic token-launch odds trained on 442 eligible protocols (5-fold CV AUC & Brier).
// 4. Net-EV farming economics (capital, gas, opportunity cost, hours, pro-rata pool share -> FARM/MARGINAL/SKIP).

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface FarmStep {
  action: string;
  cost: string;
  time: string;
}

export interface FarmEconomics {
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  capital_usd: number;
  gas_usd: number;
  opp_cost_usd: number;
  hold_days: number;
  hours: number;
  est_airdrop_usd: number;
  net_ev_usd: number;
  ev_per_hour: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  on_watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  conditional_mcap_usd: number;
  launch_odds: number;
  model: {
    version: string;
    size_curve_log10: number;
    category_adj_log10: number;
    implied_mcap_tvl: number;
    launch_odds: number;
    farm_verdict: 'FARM' | 'MARGINAL' | 'SKIP';
    net_ev_usd: number;
  };
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  implied_value_usd: number;
  conditional_mcap_usd: number;
  launch_odds: number;
  category_adj_log10: number;
  implied_mcap_tvl: number;
  farm: FarmEconomics;
  farm_steps: FarmStep[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  mcap_tvl: number;
  change_7d: number | null;
}

export interface CategoryBenchmark {
  category: string;
  live_count: number;
  median_mcap_tvl: number;
  eb_adj_log10: number;
  token_rate: number;
}

export interface ValidationMetrics {
  live_train_n: number;
  cv5_model_miss: number;
  cv5_base_miss: number;
  wf_train_n: number;
  wf_test_n: number;
  wf_model_miss: number;
  wf_base_miss: number;
  odds_pool_n: number;
  odds_cv5_auc: number;
  odds_cv5_brier: number;
  beta: {
    intercept: number;
    log_tvl: number;
    growth: number;
    log_age: number;
    log_chains: number;
  };
}

export interface Reconciliation {
  total: number;
  watchlist: number;
  discovery: number;
  live_with_mcap: number;
  live_no_mcap: number;
  excluded_cex: number;
  excluded_bridge_lsd: number;
  excluded_version_wrapped: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  reconciliation: Reconciliation;
  validation: ValidationMetrics;
  verdict_counts: { farm: number; marginal: number; skip: number };
  benchmarks: CategoryBenchmark[];
  rows: RadarRow[];
  live: LiveRow[];
  peer_points: Array<{ s: string; c: string; t: number; m: number }>;
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export const MODEL_VERSION = 'radar-3-huber-odds';
const DAY_MS = 86_400_000;
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCLUDED_CATS = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
const WRAPPED_OR_STAKED = /\b(wrapped|staked|staking)\b/i;

const r4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const r2 = (n: number): number => Math.round(n * 1e2) / 1e2;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

function sizeFeatures(p: SnapshotProtocol, asOf: string): number[] {
  const x1 = Math.log10(Math.max(p.tvl_usd, 1)) - 8.0;
  const g = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  const x2 = clamp(g, -50, 150) / 100.0;
  const ad = ageDays(asOf, p.listed_at);
  const x3 = Math.log10((ad ?? 365) + 30) - 2.5;
  const x4 = Math.log10(Math.max(p.chains.length, 1));
  return [1.0, x1, x2, x3, x4];
}

function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) {
      if (Math.abs(M[r]![i]!) > Math.abs(M[piv]![i]!)) piv = r;
    }
    const tmp = M[i]!;
    M[i] = M[piv]!;
    M[piv] = tmp;
    const diag = M[i]![i]!;
    if (Math.abs(diag) < 1e-12) continue;
    for (let r = i + 1; r < n; r++) {
      const f = M[r]![i]! / diag;
      for (let c = i; c <= n; c++) M[r]![c]! -= f * M[i]![c]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i]![n]!;
    for (let c = i + 1; c < n; c++) sum -= M[i]![c]! * x[c]!;
    x[i] = Math.abs(M[i]![i]!) < 1e-12 ? 0 : sum / M[i]![i]!;
  }
  return x;
}

interface SizeFit {
  beta: number[];
  catAdj: Map<string, number>;
}

function fitHuberRidge(rows: SnapshotProtocol[], asOf: string, lam = 2.0, delta = 0.5, iters = 15): SizeFit {
  const X = rows.map((p) => sizeFeatures(p, asOf));
  const y = rows.map((p) => Math.log10(Math.max(p.mcap_usd ?? 1, 1)));
  const k = 5;
  const w = new Array<number>(rows.length).fill(1.0);
  let beta = new Array<number>(k).fill(0);

  for (let it = 0; it < iters; it++) {
    const A = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const b = new Array<number>(k).fill(0);
    for (let i = 0; i < rows.length; i++) {
      const wi = w[i]!;
      const xi = X[i]!;
      for (let r = 0; r < k; r++) {
        b[r]! += wi * xi[r]! * y[i]!;
        for (let c = 0; c < k; c++) A[r]![c]! += wi * xi[r]! * xi[c]!;
      }
    }
    for (let r = 1; r < k; r++) A[r]![r]! += lam;
    beta = solveLinear(A, b);
    for (let i = 0; i < rows.length; i++) {
      const pred = X[i]!.reduce((acc, v, j) => acc + v * beta[j]!, 0);
      const res = Math.abs(y[i]! - pred);
      w[i] = res <= delta ? 1.0 : delta / res;
    }
  }

  const catRes = new Map<string, number[]>();
  for (let i = 0; i < rows.length; i++) {
    const cat = rows[i]!.category ?? 'Other';
    const pred = X[i]!.reduce((acc, v, j) => acc + v * beta[j]!, 0);
    const arr = catRes.get(cat) ?? [];
    arr.push(y[i]! - pred);
    catRes.set(cat, arr);
  }
  const catAdj = new Map<string, number>();
  for (const [cat, rs] of catRes.entries()) {
    const meanShrunk = rs.reduce((a, b) => a + b, 0) / (rs.length + 4.0);
    catAdj.set(cat, clamp(meanShrunk, -0.45, 0.45));
  }
  return { beta, catAdj };
}

function predictSize(p: SnapshotProtocol, asOf: string, fit: SizeFit): { mcap: number; curveLog10: number; catAdj: number } {
  const x = sizeFeatures(p, asOf);
  const curveLog10 = x.reduce((acc, v, j) => acc + v * fit.beta[j]!, 0);
  const catAdj = fit.catAdj.get(p.category ?? 'Other') ?? 0;
  return { mcap: Math.max(1, Math.round(10 ** (curveLog10 + catAdj))), curveLog10, catAdj };
}

function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-clamp(z, -20, 20)));
}

interface OddsFit {
  w: number[];
  catRate: Map<string, number>;
  baseRate: number;
}

function fitLogisticOdds(rows: Array<{ p: SnapshotProtocol; y: number }>, asOf: string, lam = 3.0): OddsFit {
  const totPos = rows.reduce((a, r) => a + r.y, 0);
  const baseRate = (totPos + 1) / (rows.length + 2);
  const counts = new Map<string, [number, number]>();
  for (const { p, y } of rows) {
    const c = p.category ?? 'Other';
    const cur = counts.get(c) ?? [0, 0];
    counts.set(c, [cur[0] + y, cur[1] + 1]);
  }
  const catRate = new Map<string, number>();
  for (const [c, [pos, tot]] of counts.entries()) {
    catRate.set(c, (pos + 4 * baseRate) / (tot + 4));
  }

  const xvec = (p: SnapshotProtocol): number[] => {
    const x1 = Math.log10(Math.max(p.tvl_usd, 1)) - 8.0;
    const ad = ageDays(asOf, p.listed_at);
    const x2 = Math.log10((ad ?? 365) + 30) - 2.5;
    const x3 = Math.log10(Math.max(p.chains.length, 1));
    const cr = catRate.get(p.category ?? 'Other') ?? baseRate;
    const x4 = Math.log(cr / (1 - cr));
    return [1.0, x1, x2, x3, x4];
  };

  const X = rows.map((r) => xvec(r.p));
  const w = [0, 0, 0, 0, 0];
  const lr = 0.15;
  for (let it = 0; it < 120; it++) {
    const grad = [0, 0, 0, 0, 0];
    for (let i = 0; i < rows.length; i++) {
      const pred = sigmoid(X[i]!.reduce((a, v, j) => a + v * w[j]!, 0));
      const err = pred - rows[i]!.y;
      for (let j = 0; j < 5; j++) grad[j]! += err * X[i]![j]!;
    }
    for (let j = 0; j < 5; j++) {
      const reg = j > 0 ? lam * w[j]! : 0;
      w[j]! -= (lr * (grad[j]! + reg)) / rows.length;
    }
  }
  return { w, catRate, baseRate };
}

function predictOdds(p: SnapshotProtocol, asOf: string, fit: OddsFit): number {
  const x1 = Math.log10(Math.max(p.tvl_usd, 1)) - 8.0;
  const ad = ageDays(asOf, p.listed_at);
  const x2 = Math.log10((ad ?? 365) + 30) - 2.5;
  const x3 = Math.log10(Math.max(p.chains.length, 1));
  const cr = fit.catRate.get(p.category ?? 'Other') ?? fit.baseRate;
  const x4 = Math.log(cr / (1 - cr));
  return clamp(sigmoid(fit.w[0]! + fit.w[1]! * x1 + fit.w[2]! * x2 + fit.w[3]! * x3 + fit.w[4]! * x4), 0.12, 0.92);
}

function computeAuc(pairs: Array<[number, number]>): number {
  const pos = pairs.filter(([, y]) => y === 1).map(([p]) => p);
  const neg = pairs.filter(([, y]) => y === 0).map(([p]) => p);
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let wins = 0;
  for (const a of pos) {
    for (const b of neg) {
      if (a > b) wins += 1;
      else if (a === b) wins += 0.5;
    }
  }
  return wins / (pos.length * neg.length);
}

function computeFarm(p: SnapshotProtocol, age: number | null, impliedValue: number): { econ: FarmEconomics; steps: FarmStep[] } {
  const chain = p.chains[0] ?? 'its primary chain';
  const capital = p.tvl_usd >= 1_000_000_000 ? 2500 : p.tvl_usd >= 100_000_000 ? 1000 : 500;
  const hold = age === null ? 30 : age < 180 ? 60 : age < 365 ? 45 : 30;
  const weeks = Math.max(4, Math.round(hold / 7));
  const isL1 = chain === 'Ethereum';
  const txGas = isL1 ? 4.0 : 0.25;
  const gasTotal = r2(txGas * (2 + weeks * 0.5));
  const oppCost = r2(capital * 0.04 * (hold / 365));
  const hours = r2(0.5 + weeks * 0.12 + 0.25);

  // Realistic 8% community airdrop pool: 50% pro-rata capital over TVL + 50% active-wallet tier share
  const poolUsd = 0.08 * impliedValue;
  const proRataShare = (capital / Math.max(p.tvl_usd, 1_000_000)) * (poolUsd * 0.5);
  const estActiveWallets = Math.max(2500, Math.round(Math.sqrt(p.tvl_usd / 1000) * 18));
  const tierShare = (poolUsd * 0.5) / estActiveWallets;
  const estAirdrop = r2(clamp(proRataShare + tierShare, 1.0, 2500));
  const netEv = r2(estAirdrop - gasTotal - oppCost);
  const evPerHour = r2(netEv / hours);
  const verdict: 'FARM' | 'MARGINAL' | 'SKIP' = netEv >= 25 && evPerHour >= 15 ? 'FARM' : netEv >= 5 ? 'MARGINAL' : 'SKIP';

  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  let coreAction = `Deposit $${capital} USDC into ${n}'s core vault on ${chain} and keep the position active.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    coreAction = `Supply $${capital} USDC on ${n} (${chain}) and borrow 25% against it to register active credit usage.`;
  } else if (c.includes('dex') || c.includes('yield') || c.includes('aggregator')) {
    coreAction = `Provide $${capital} liquidity to ${n}'s top pool on ${chain} and execute 2 swaps across separate weeks.`;
  } else if (c.includes('perp') || c.includes('derivative') || c.includes('basis')) {
    coreAction = `Deposit $${capital} USDC margin on ${n} (${chain}) and open a low-leverage hedged position.`;
  } else if (c.includes('curator') || c.includes('allocator') || c.includes('rwa')) {
    coreAction = `Allocate $${capital} into ${n}'s flagship curated vault on ${chain} and hold the receipt shares.`;
  } else if (c.includes('prediction')) {
    coreAction = `Fund $${capital} USDC on ${n} (${chain}) and place balanced liquidity across 2 active markets.`;
  }

  const steps: FarmStep[] = [
    {
      action: `Create a dedicated wallet on ${chain} funded with $${capital} USDC and $${r2(gasTotal + 4)} native gas.`,
      cost: `$${capital} capital + $${r2(txGas)} funding gas`,
      time: '10 min setup',
    },
    {
      action: coreAction,
      cost: `$${r2(txGas)} execution gas`,
      time: '15 min execution',
    },
    {
      action: `Complete 1 qualifying on-chain touchpoint every 2 weeks on ${n} (compound, rebalance, or vote) to build epoch depth.`,
      cost: `~$${r2(txGas * 0.5)}/touchpoint ($${r2(gasTotal - txGas * 2)} total)`,
      time: `10 min/week over ${hold} days`,
    },
    {
      action: `Hold for ${hold} days across snapshot windows, then verify allocation on ${n}'s official portal (Verdict: ${verdict}, est. net EV ${netEv >= 0 ? '+' : ''}$${netEv}).`,
      cost: `$${oppCost} opp. cost @ 5% APR`,
      time: `${hold} days hold (${hours}h active)`,
    },
  ];

  return {
    econ: {
      verdict,
      capital_usd: capital,
      gas_usd: gasTotal,
      opp_cost_usd: oppCost,
      hold_days: hold,
      hours,
      est_airdrop_usd: estAirdrop,
      net_ev_usd: netEv,
      ev_per_hour: evPerHour,
    },
    steps,
  };
}

export function stepText(step: FarmStep): string {
  let s = `${step.action} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Verify position on-chain.`;
  return s;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const wl = new Set(snapshot.watchlist);
  const reconciliation: Reconciliation = {
    total: snapshot.protocols.length,
    watchlist: 0,
    discovery: 0,
    live_with_mcap: 0,
    live_no_mcap: 0,
    excluded_cex: 0,
    excluded_bridge_lsd: 0,
    excluded_version_wrapped: 0,
  };

  const preRanked: SnapshotProtocol[] = [];
  const liveTrain: SnapshotProtocol[] = [];
  const oddsPool: Array<{ p: SnapshotProtocol; y: number }> = [];

  for (const p of snapshot.protocols) {
    const isWl = wl.has(p.slug);
    const pre = isPreToken(p);
    if (isWl) {
      reconciliation.watchlist++;
      preRanked.push(p);
      oddsPool.push({ p, y: 0 });
    } else if (!pre) {
      if (p.category === 'CEX') {
        reconciliation.excluded_cex++;
      } else {
        if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
          reconciliation.live_with_mcap++;
          liveTrain.push(p);
        } else {
          reconciliation.live_no_mcap++;
        }
        if (
          !(p.category !== null && EXCLUDED_CATS.has(p.category)) &&
          !VERSIONED.test(p.name) &&
          !WRAPPED_OR_STAKED.test(p.name)
        ) {
          oddsPool.push({ p, y: 1 });
        }
      }
    } else {
      if (p.category === 'CEX') reconciliation.excluded_cex++;
      else if (p.category !== null && EXCLUDED_CATS.has(p.category)) reconciliation.excluded_bridge_lsd++;
      else if (VERSIONED.test(p.name) || WRAPPED_OR_STAKED.test(p.name)) reconciliation.excluded_version_wrapped++;
      else {
        reconciliation.discovery++;
        preRanked.push(p);
        oddsPool.push({ p, y: 0 });
      }
    }
  }

  liveTrain.sort((a, b) => a.slug.localeCompare(b.slug));
  oddsPool.sort((a, b) => a.p.slug.localeCompare(b.p.slug));

  // 1. Out-of-sample 5-fold CV for Size Curve
  const cvErrM: number[] = [];
  const cvErrB: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const tr = liveTrain.filter((_, i) => i % 5 !== fold);
    const te = liveTrain.filter((_, i) => i % 5 === fold);
    const fit = fitHuberRidge(tr, snapshot.as_of);
    for (const p of te) {
      const pred = predictSize(p, snapshot.as_of, fit).mcap;
      cvErrM.push(Math.abs(Math.log10(pred / p.mcap_usd!)));
      cvErrB.push(Math.abs(Math.log10((p.tvl_usd * 0.25) / p.mcap_usd!)));
    }
  }

  // 2. Temporal Walk-Forward split (oldest 65% -> newest 35%)
  const dated = liveTrain
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => a.listed_at!.localeCompare(b.listed_at!) || a.slug.localeCompare(b.slug));
  const wfSplit = Math.floor(dated.length * 0.65);
  const wfTr = dated.slice(0, wfSplit);
  const wfTe = dated.slice(wfSplit);
  const wfFit = fitHuberRidge(wfTr, snapshot.as_of);
  const wfErrM = wfTe.map((p) => Math.abs(Math.log10(predictSize(p, snapshot.as_of, wfFit).mcap / p.mcap_usd!)));
  const wfErrB = wfTe.map((p) => Math.abs(Math.log10((p.tvl_usd * 0.25) / p.mcap_usd!)));

  // 3. Out-of-sample 5-fold CV for Launch Odds
  const oddsCv: Array<[number, number]> = [];
  for (let fold = 0; fold < 5; fold++) {
    const tr = oddsPool.filter((_, i) => i % 5 !== fold);
    const te = oddsPool.filter((_, i) => i % 5 === fold);
    const ofit = fitLogisticOdds(tr, snapshot.as_of);
    for (const item of te) oddsCv.push([predictOdds(item.p, snapshot.as_of, ofit), item.y]);
  }
  const oddsAuc = computeAuc(oddsCv);
  const oddsBrier = oddsCv.reduce((a, [pr, y]) => a + (pr - y) ** 2, 0) / Math.max(1, oddsCv.length);

  // Full fits
  const fullSize = fitHuberRidge(liveTrain, snapshot.as_of);
  const fullOdds = fitLogisticOdds(oddsPool, snapshot.as_of);

  // Score all pre-token protocols
  const scored = preRanked.map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const { mcap, curveLog10, catAdj } = predictSize(p, snapshot.as_of, fullSize);
    const odds = r4(predictOdds(p, snapshot.as_of, fullOdds));
    const implied = Math.max(1, Math.round(mcap * odds));
    const { econ, steps } = computeFarm(p, age, implied);
    return { p, age, mcap, curveLog10, catAdj, odds, implied, econ, steps };
  });

  scored.sort((a, b) => b.implied - a.implied || a.p.slug.localeCompare(b.p.slug));

  const board: BoardRow[] = [];
  const rows: RadarRow[] = [];
  const verdictCounts = { farm: 0, marginal: 0, skip: 0 };

  for (let i = 0; i < scored.length; i++) {
    const s = scored[i]!;
    if (s.econ.verdict === 'FARM') verdictCounts.farm++;
    else if (s.econ.verdict === 'MARGINAL') verdictCounts.marginal++;
    else verdictCounts.skip++;

    const onWatchlist = wl.has(s.p.slug);
    const impliedRatio = r4(s.implied / Math.max(s.p.tvl_usd, 1));

    board.push({
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token',
      on_watchlist: onWatchlist,
      age_days: s.age,
      implied_value_usd: s.implied,
      conditional_mcap_usd: s.mcap,
      launch_odds: s.odds,
      model: {
        version: MODEL_VERSION,
        size_curve_log10: r4(s.curveLog10),
        category_adj_log10: r4(s.catAdj),
        implied_mcap_tvl: impliedRatio,
        launch_odds: s.odds,
        farm_verdict: s.econ.verdict,
        net_ev_usd: s.econ.net_ev_usd,
      },
      farm_steps: s.steps.map(stepText),
    });

    rows.push({
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      listed_at: s.p.listed_at,
      age_days: s.age,
      on_watchlist: onWatchlist,
      implied_value_usd: s.implied,
      conditional_mcap_usd: s.mcap,
      launch_odds: s.odds,
      category_adj_log10: r4(s.catAdj),
      implied_mcap_tvl: impliedRatio,
      farm: s.econ,
      farm_steps: s.steps,
    });
  }

  // Benchmarks per category
  const catLiveMap = new Map<string, number[]>();
  for (const p of liveTrain) {
    const c = p.category ?? 'Other';
    const arr = catLiveMap.get(c) ?? [];
    arr.push(p.mcap_usd! / p.tvl_usd);
    catLiveMap.set(c, arr);
  }
  const benchmarks: CategoryBenchmark[] = [...catLiveMap.entries()]
    .map(([category, ratios]) => ({
      category,
      live_count: ratios.length,
      median_mcap_tvl: r4(median(ratios)),
      eb_adj_log10: r4(fullSize.catAdj.get(category) ?? 0),
      token_rate: r4(fullOdds.catRate.get(category) ?? fullOdds.baseRate),
    }))
    .sort((a, b) => b.live_count - a.live_count || a.category.localeCompare(b.category));

  const live: LiveRow[] = [...liveTrain]
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || b.tvl_usd - a.tvl_usd)
    .slice(0, 45)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      mcap_tvl: r4(p.mcap_usd! / p.tvl_usd),
      change_7d: p.change_7d,
    }));

  const peer_points = liveTrain.map((p) => ({
    s: p.slug,
    c: p.category ?? 'Other',
    t: Math.round(Math.log10(p.tvl_usd) * 100) / 100,
    m: Math.round(Math.log10(p.mcap_usd!) * 100) / 100,
  }));

  const validation: ValidationMetrics = {
    live_train_n: liveTrain.length,
    cv5_model_miss: r2(10 ** median(cvErrM)),
    cv5_base_miss: r2(10 ** median(cvErrB)),
    wf_train_n: wfTr.length,
    wf_test_n: wfTe.length,
    wf_model_miss: r2(10 ** median(wfErrM)),
    wf_base_miss: r2(10 ** median(wfErrB)),
    odds_pool_n: oddsPool.length,
    odds_cv5_auc: r4(oddsAuc),
    odds_cv5_brier: r4(oddsBrier),
    beta: {
      intercept: r4(fullSize.beta[0]!),
      log_tvl: r4(fullSize.beta[1]!),
      growth: r4(fullSize.beta[2]!),
      log_age: r4(fullSize.beta[3]!),
      log_chains: r4(fullSize.beta[4]!),
    },
  };

  return {
    board,
    radar: {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      model_version: MODEL_VERSION,
      reconciliation,
      validation,
      verdict_counts: verdictCounts,
      benchmarks,
      rows,
      live,
      peer_points,
    },
  };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not an object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json missing as_of');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json missing source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json missing floor_usd');
  if (!Array.isArray(o.protocols) || !Array.isArray(o.watchlist)) throw new SnapshotError('snapshot.json missing protocols/watchlist');

  const protocols = o.protocols.map((v, i) => {
    const p = v as Record<string, unknown>;
    if (typeof p?.slug !== 'string' || typeof p?.name !== 'string' || typeof p?.tvl_usd !== 'number') {
      throw new SnapshotError(`Invalid protocol at index ${i}`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });

  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist.filter((s): s is string => typeof s === 'string'),
  };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `missing ${missing.length} watchlist slugs`;
  for (let i = 0; i < board.length; i++) {
    if (board[i]!.rank !== i + 1) return `rank mismatch at ${i}`;
    if (i > 0 && board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `not sorted at ${i}`;
    if (board[i]!.farm_steps.length < 3 || board[i]!.farm_steps.length > 12) return `bad farm_steps count at ${board[i]!.slug}`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all implied values identical';
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
