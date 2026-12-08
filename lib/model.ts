// Empirically calibrated token launch radar model (Node 22, standard library only).
//
// Derives category-level Mcap/TVL benchmarks from live-token protocols in the sealed snapshot,
// then scores every pre-token protocol using TVL, category benchmark multiple, 7-day TVL growth,
// protocol maturity (days since listed_at), and multi-chain breadth. No protocol names are hardcoded.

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

export interface ModelConstants {
  global_fallback_multiple: number;
  multiple_floor: number;
  multiple_cap: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_step: number;
  chain_max_extra: number;
}

export const MODEL: ModelConstants = {
  global_fallback_multiple: 0.205,
  multiple_floor: 0.08,
  multiple_cap: 0.85,
  growth_weight: 0.45,
  growth_floor: -50,
  growth_cap: 150,
  maturity_floor: 0.65,
  maturity_range: 0.45,
  maturity_days: 1095,
  unknown_age_days: 365,
  chain_step: 0.04,
  chain_max_extra: 6,
};

export const MODEL_VERSION = 'radar-2-calibrated';
export const EARLY_ROWS = 200;
export const LIVE_ROWS = 40;

export interface FarmStep {
  action: string;
  cost: string;
  time: string;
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
  model: {
    base_multiple: number;
    multiple_source: string;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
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
  base_multiple: number;
  multiple_source: string;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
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
  applied_multiple: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_median_mcap_tvl: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  benchmarks: CategoryBenchmark[];
  rows: RadarRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCLUDED_CATS = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
const WRAPPED_OR_STAKED = /\b(wrapped|staked|staking)\b/i;

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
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

export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATS.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_OR_STAKED.test(p.name)) return false;
  return true;
}

export function computeBenchmarks(
  protocols: SnapshotProtocol[],
  model: ModelConstants,
): { globalMedian: number; byCategory: Map<string, CategoryBenchmark>; list: CategoryBenchmark[] } {
  const allRatios: number[] = [];
  const catRatios = new Map<string, number[]>();

  for (const p of protocols) {
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX') {
      const r = p.mcap_usd / p.tvl_usd;
      allRatios.push(r);
      if (p.category) {
        const arr = catRatios.get(p.category) ?? [];
        arr.push(r);
        catRatios.set(p.category, arr);
      }
    }
  }

  const rawGlobal = allRatios.length > 0 ? median(allRatios) : model.global_fallback_multiple;
  const globalMedian = round4(clamp(rawGlobal, model.multiple_floor, model.multiple_cap));
  const byCategory = new Map<string, CategoryBenchmark>();
  const list: CategoryBenchmark[] = [];

  for (const [category, ratios] of catRatios.entries()) {
    const med = median(ratios);
    const applied = ratios.length >= 3 ? round4(clamp(med, model.multiple_floor, model.multiple_cap)) : globalMedian;
    const entry: CategoryBenchmark = {
      category,
      live_count: ratios.length,
      median_mcap_tvl: round4(med),
      applied_multiple: applied,
    };
    byCategory.set(category, entry);
    list.push(entry);
  }

  list.sort((a, b) => b.live_count - a.live_count || a.category.localeCompare(b.category));
  return { globalMedian, byCategory, list };
}

export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  globalMedian: number,
  byCategory: Map<string, CategoryBenchmark>,
) {
  const bench = p.category ? byCategory.get(p.category) : undefined;
  const useCat = bench !== undefined && bench.live_count >= 3;
  const baseMultiple = useCat ? bench.applied_multiple : globalMedian;
  const multipleSource = useCat ? `${p.category} median (${bench.live_count} live)` : 'Global live median';

  const age = ageDays(asOf, p.listed_at);
  const rawGrowth = typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : 0;
  const growthPct = clamp(rawGrowth, model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;

  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_floor + (clamp(ageForModel, 0, model.maturity_days) / model.maturity_days) * model.maturity_range;

  const extraChains = clamp(p.chains.length - 1, 0, model.chain_max_extra);
  const chainMult = 1 + extraChains * model.chain_step;

  const implied = Math.max(1, Math.round(p.tvl_usd * baseMultiple * growthMult * maturityMult * chainMult));
  return { implied, baseMultiple, multipleSource, growthPct, growthMult, maturityMult, chainMult, age };
}

function capitalFor(tvl: number): number {
  if (tvl >= 2_000_000_000) return 250;
  if (tvl >= 500_000_000) return 150;
  if (tvl >= 50_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function primaryAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} USDC as collateral on ${n} (${chain}) and borrow 30% against it to register active credit usage.`;
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('aggregator')) {
    return `Deposit $${capital} into ${n}'s highest-volume pool on ${chain} and execute 2 swaps over separate weeks.`;
  }
  if (c.includes('perp') || c.includes('derivative') || c.includes('basis')) {
    return `Deposit $${capital} USDC margin on ${n} (${chain}) and maintain a delta-neutral or low-leverage position.`;
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('rwa')) {
    return `Allocate $${capital} into ${n}'s flagship vault on ${chain} and hold the receipt shares.`;
  }
  if (c.includes('bridge')) {
    return `Bridge $${capital} USDC into ${chain} via ${n} and complete one on-chain interaction on the destination.`;
  }
  if (c.includes('staking') || c.includes('restak')) {
    return `Stake $${capital} of the native asset on ${n} (${chain}) and keep the liquid receipt token.`;
  }
  return `Deposit $${capital} USDC into ${n}'s core contract on ${chain} and keep the position active.`;
}

export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = p.chains[0] ?? 'its primary chain';
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const gas = chain === 'Ethereum' ? 8 : 2;

  return [
    {
      action: `Prepare a dedicated farming wallet on ${chain} funded with $${capital} USDC plus $${gas * 3} in native gas.`,
      cost: `$${capital} capital + $${gas} setup gas`,
      time: '10 min setup',
    },
    {
      action: primaryAction(p, capital, chain),
      cost: `$${gas} transaction gas`,
      time: '15 min execution',
    },
    {
      action: `Repeat one qualifying interaction weekly (compound, rebalance, or vote) on ${p.name} to build multi-epoch activity.`,
      cost: `~$${Math.max(1, Math.floor(gas / 2))}/week gas`,
      time: `10 min/week for ${hold} days`,
    },
    {
      action: `Hold the position for ${hold} days across multiple snapshots, then verify eligibility on ${p.name}'s official portal.`,
      cost: `$${capital} locked during hold`,
      time: `${hold} days total hold`,
    },
  ];
}

export function stepText(step: FarmStep): string {
  let s = `${step.action} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Verify position on-chain.`;
  return s;
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlistSet = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();

  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }

  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || a.slug.localeCompare(b.slug))
    .slice(0, EARLY_ROWS);

  for (const p of early) chosen.set(p.slug, p);

  const { globalMedian, byCategory, list: benchmarks } = computeBenchmarks(snapshot.protocols, model);

  const scored = [...chosen.values()].map((p) => ({
    p,
    ...impliedValue(p, snapshot.as_of, model, globalMedian, byCategory),
  }));

  scored.sort((a, b) => b.implied - a.implied || a.p.slug.localeCompare(b.p.slug));

  const board: BoardRow[] = [];
  const rows: RadarRow[] = [];

  for (let i = 0; i < scored.length; i++) {
    const s = scored[i]!;
    const steps = farmSteps(s.p, s.age);
    const onWatchlist = watchlistSet.has(s.p.slug);
    const gMult = round4(s.growthMult);
    const mMult = round4(s.maturityMult);
    const cMult = round4(s.chainMult);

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
      model: {
        base_multiple: s.baseMultiple,
        multiple_source: s.multipleSource,
        growth_pct: round4(s.growthPct),
        growth_multiplier: gMult,
        maturity_multiplier: mMult,
        chain_multiplier: cMult,
        age_days: s.age,
      },
      farm_steps: steps.map(stepText),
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
      base_multiple: s.baseMultiple,
      multiple_source: s.multipleSource,
      growth_multiplier: gMult,
      maturity_multiplier: mMult,
      chain_multiplier: cMult,
      farm_steps: steps,
    });
  }

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      mcap_tvl: round4(p.mcap_usd! / p.tvl_usd),
      change_7d: p.change_7d,
    }));

  const earlyCount = board.filter((r) => !r.on_watchlist).length;

  return {
    board,
    radar: {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      model,
      model_version: MODEL_VERSION,
      global_median_mcap_tvl: globalMedian,
      watchlist_size: snapshot.watchlist.length,
      board_size: board.length,
      early_size: earlyCount,
      live_size: live.length,
      benchmarks,
      rows,
      live,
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
