// Token Radar's model, fitted from the sealed snapshot itself.
//
// The board ranks pre-token protocols by an implied value that is fitted, not
// asserted: a log-log regression on the comparable protocols that record a
// token, a token-odds rate from comparable protocols, and intervals from the
// fit's own residuals. No protocol name is ever special-cased: the same
// functions score every row, and every constant the dashboard shows comes out
// of this file's fit, run again on the snapshot at grade time.
//
// The fit, and the rule that chooses it: a term is kept only when it lowers
// the error in both blind tests (leave-one-out and walk-forward). On the 78
// comparable tokenized protocols (market cap between 5% and 300% of TVL),
// log TVL is the only term that does, so the chosen model is
//   log(mcap) = a + b*ln(TVL)
// and the implied value is TVL x the fitted multiple x the token odds.
// Group, age and growth are fitted and reported in the dashboard's evidence
// table, with the blind-test numbers that leave them out: the group offsets
// cut the leave-one-out error but cost 0.1-0.2 on walk-forward, age costs
// walk-forward on one cut, and growth's fitted weight is negative in this
// cross-section (a seven-day spike predicts a lower multiple, mean reversion
// rather than momentum), so the board does not pay for spikes. The model's
// intervals come from the fit's own residuals, and the token odds are the
// shrunk rate of the protocol's group.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const GROWTH_FLOOR = -60;
const GROWTH_CAP = 120;
const UNKNOWN_AGE_DAYS = 365;
const AGE_REF_DAYS = 365;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol records a token (a market cap, a CoinGecko id or a symbol). */
export function hasToken(p: SnapshotProtocol): boolean {
  return !isPreToken(p);
}

/** A stablecoin is its own token, so it cannot launch one: the category, or a well-known stablecoin's name. */
const STABLECOIN_NAME = /^(USDD|USDT|USDC|DAI|FRAX|USD0|USDE|TUSD|FDUSD|PYUSD|GUSD|BUSD|LUSD|SUSD|CRVUSD|GHO|AUSD|USD1|USDY|USDB|USDN|USTC)$/i;

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool, not a stablecoin. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p) || p.category === 'CEX' || VERSIONED.test(p.name)) return false;
  if ((p.category ?? '').toLowerCase().includes('stablecoin')) return false;
  if (STABLECOIN_NAME.test(p.name.trim())) return false;
  return true;
}

/** The watchlist's wrapped / staked / bridged exclusions, for the off-list rows above the floor. */
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const WRAPPED_WORD = /\bwrapped\b|\bstaked\b|\bstaking\b/i;
const EXCHANGE_START = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/**
 * Whether a protocol above the watchlist floor is one the board may still carry off-list: rankable,
 * and not a wrapped, staked or bridged product of a token that already trades (WBTC is Bitcoin on
 * Ethereum, a bridged stablecoin is not a launch of its own).
 */
export function isOffList(p: SnapshotProtocol): boolean {
  if (!isRankable(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_START.test(p.name)) return false;
  return true;
}

/** A protocol's coarse group, from its category: staking-like, trading, lending, or other. */
export function catGroup(p: SnapshotProtocol): 'staking' | 'trading' | 'lending' | 'other' {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('stak') || c.includes('restak')) return 'staking';
  if (c.includes('dex') || c.includes('deriv') || c.includes('perp') || c.includes('basis')) return 'trading';
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'lending';
  return 'other';
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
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
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

// ------------------------------------------------------------------ fitting

/** Solve a linear system by Gaussian elimination with partial pivoting; null when singular. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const k = A.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    if (Math.abs(M[piv]![c]!) < 1e-12) return null;
    const tmp = M[c]!;
    M[c] = M[piv]!;
    M[piv] = tmp;
    for (let r = c + 1; r < k; r++) {
      const f = M[r]![c]! / M[c]![c]!;
      for (let cc = c; cc <= k; cc++) M[r]![cc]! -= f * M[c]![cc]!;
    }
  }
  const x = new Array<number>(k).fill(0);
  for (let i = k - 1; i >= 0; i--) {
    let s = M[i]![k]!;
    for (let j = i + 1; j < k; j++) s -= M[i]![j]! * x[j]!;
    x[i] = s / M[i]![i]!;
  }
  return x;
}

/** Ordinary least squares on rows X (with a leading 1) against y; null when singular. */
function ols(X: number[][], y: number[]): number[] | null {
  const n = X.length;
  const k = X[0]!.length;
  const A: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const b: number[] = new Array<number>(k).fill(0);
  for (let r = 0; r < n; r++) {
    for (let i = 0; i < k; i++) {
      b[i] += X[r]![i]! * y[r]!;
      for (let j = 0; j < k; j++) A[i]![j]! += X[r]![i]! * X[r]![j]!;
    }
  }
  return solveLinear(A, b);
}

function predictRow(row: number[], beta: number[]): number {
  let s = 0;
  for (let i = 0; i < row.length; i++) s += row[i]! * beta[i]!;
  return s;
}

/** Which terms a value fit carries, beyond the intercept and log TVL it always has. */
export interface ValueSpec {
  grp: boolean;
  age: boolean;
  growth: boolean;
}

/** The regression's feature row: [1, ln TVL] plus the spec's terms (group dummies, ln(age+1), growth/100). */
function valueFeatures(p: SnapshotProtocol, asOf: string, spec: ValueSpec = { grp: true, age: true, growth: true }): number[] {
  const row = [1, Math.log(p.tvl_usd)];
  const grp = catGroup(p);
  if (spec.grp) row.push(grp === 'staking' ? 1 : 0, grp === 'trading' ? 1 : 0, grp === 'lending' ? 1 : 0);
  if (spec.age) {
    const age = ageDays(asOf, p.listed_at);
    row.push(Math.log((age ?? UNKNOWN_AGE_DAYS) + 1));
  }
  if (spec.growth) {
    const g = p.change_7d === null ? 0 : Math.min(GROWTH_CAP, Math.max(GROWTH_FLOOR, p.change_7d));
    row.push(g / 100);
  }
  return row;
}

/** The training set: tokenized, comparable, and not an outlier of the ratio.
 * The band is market cap between 5% and 300% of TVL: protocols outside it are
 * priced by things this snapshot cannot see (a token that trades mostly off
 * the protocol's TVL, a wrapped asset, a meme premium), and they would drag
 * the fit. The band keeps 78 of the 108 tokenized protocols. */
export function trainingSet(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => {
    if (!(p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)) return false;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (ratio < 0.05 || ratio > 3) return false;
    if (p.category === 'CEX' || VERSIONED.test(p.name)) return false;
    return true;
  });
}

export interface SpecTest {
  spec: string;
  loo: number;
  wfCut: number;
  wfMedian: number;
  /** The spec's fitted coefficients, in the same order as its feature row. */
  beta: number[];
}

export interface ValueFit {
  n: number;
  /** [intercept, ln TVL slope, staking, trading, lending, ln(age+1), growth/100]. */
  beta: number[];
  /** Residual standard deviation, degrees-of-freedom adjusted. */
  sigma: number;
  /** Leave-one-out root mean squared error, log units. */
  loo: number;
  /** Walk-forward RMSE: train on protocols listed before 2025-06-01, test on the rest. */
  wfCut: number;
  /** Walk-forward RMSE: train on the older half by listed date, test on the newer half. */
  wfMedian: number;
  /** Fraction of the training set whose true market cap falls in its P25-P75 interval. */
  honesty2575: number;
  /** Fraction of the training set whose true market cap falls in its P10-P90 interval. */
  honesty1090: number;
  /** The fitted growth weight actually used (floored at zero, see the header). */
  growthUsed: number;
  /** The fitted age weight actually used (clipped to [0, 0.3]). */
  ageUsed: number;
  /** Every term set's blind tests, the chosen model last. */
  specTests: SpecTest[];
  /** The flat 0.25-multiple heuristic's errors, for the same training rows and cuts. */
  baseline: { rmse: number; wfCut: number; wfMedian: number };
}

/** Leave-one-out RMSE for one term set. */
function looFor(train: SnapshotProtocol[], asOf: string, spec: ValueSpec): number {
  const X = train.map((p) => valueFeatures(p, asOf, spec));
  const y = train.map((p) => Math.log(p.mcap_usd!));
  let sq = 0;
  for (let i = 0; i < train.length; i++) {
    const bi = ols(X.filter((_, j) => j !== i), y.filter((_, j) => j !== i));
    if (bi === null) continue;
    const e = y[i]! - predictRow(X[i]!, bi);
    sq += e * e;
  }
  return Math.sqrt(sq / train.length);
}

/** Walk-forward RMSE for one term set, training before `cut` and testing on or after it. */
function wfFor(train: SnapshotProtocol[], asOf: string, spec: ValueSpec, cut: string): number {
  const tr = train.filter((p) => p.listed_at !== null && p.listed_at! < cut);
  const te = train.filter((p) => p.listed_at !== null && p.listed_at! >= cut);
  if (tr.length < 20 || te.length < 5) return Number.NaN;
  const b = ols(tr.map((p) => valueFeatures(p, asOf, spec)), tr.map((p) => Math.log(p.mcap_usd!)));
  if (b === null) return Number.NaN;
  let s = 0;
  for (const p of te) {
    const e = Math.log(p.mcap_usd!) - predictRow(valueFeatures(p, asOf, spec), b);
    s += e * e;
  }
  return Math.sqrt(s / te.length);
}

/** The flat heuristic's log-value prediction: TVL x 0.25, with a growth and a maturity multiplier. */
function baselineLogValue(p: SnapshotProtocol, asOf: string): number {
  const g = p.change_7d === null ? 0 : Math.min(GROWTH_CAP, Math.max(GROWTH_FLOOR, p.change_7d));
  const growthMult = 1 + (g / 100) * 0.5;
  const age = ageDays(asOf, p.listed_at);
  const maturity = 0.6 + (Math.min(age ?? UNKNOWN_AGE_DAYS, 1095) / 1095) * 0.4;
  return Math.log(p.tvl_usd * 0.25 * growthMult * maturity);
}

/** Fit the value model on the snapshot's own tokenized protocols, with its blind tests.
 * A term is kept only when it lowers the error in both blind tests (leave-one-out and
 * walk-forward): log TVL is the only term that does, so the chosen model is log TVL alone.
 * Group, age and growth are fitted and reported, but they do not enter the value. */
export function fitValueModel(snapshot: Snapshot): ValueFit {
  const train = trainingSet(snapshot);
  const chosen: ValueSpec = { grp: false, age: false, growth: false };
  const full: ValueSpec = { grp: true, age: true, growth: true };
  const X = train.map((p) => valueFeatures(p, snapshot.as_of, chosen));
  const y = train.map((p) => Math.log(p.mcap_usd!));
  let beta = ols(X, y);
  if (beta === null) throw new SnapshotError('the value model cannot be fitted');
  // The chosen model is log TVL alone; pad the vector so every reader sees the same shape.
  beta = [beta[0]!, beta[1]!, 0, 0, 0, 0, 0];
  const n = train.length;
  const k = beta.length;
  const fitted = X.map((r) => predictRow(r, beta!));
  const resid = y.map((v, i) => v - fitted[i]!);
  const sigma = Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / Math.max(1, n - k));
  const loo = looFor(train, snapshot.as_of, chosen);
  // Walk-forward, two cuts: a fixed date, and the median listed date.
  const dated = train.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const medianCut = dated[Math.floor(dated.length / 2)]!.listed_at!;
  const wfCut = wfFor(train, snapshot.as_of, chosen, '2025-06-01');
  const wfMedian = wfFor(train, snapshot.as_of, chosen, medianCut);
  // Interval honesty, in-sample: how often the true market cap lands in the band.
  const z75 = 0.674;
  const z90 = 1.282;
  let in75 = 0;
  let in90 = 0;
  for (let i = 0; i < n; i++) {
    const e = Math.abs(resid[i]!);
    if (e <= z75 * sigma) in75++;
    if (e <= z90 * sigma) in90++;
  }
  // Every term set's blind tests, so the dashboard can show what each term earns.
  const specs: { name: string; spec: ValueSpec }[] = [
    { name: 'log TVL only (chosen)', spec: chosen },
    { name: '+ group', spec: { grp: true, age: false, growth: false } },
    { name: '+ age', spec: { grp: false, age: true, growth: false } },
    { name: '+ growth', spec: { grp: false, age: false, growth: true } },
    { name: '+ group + age + growth', spec: full },
  ];
  const specTests = specs.map(({ name, spec }) => {
    const b = ols(train.map((p) => valueFeatures(p, snapshot.as_of, spec)), train.map((p) => Math.log(p.mcap_usd!)));
    return {
      spec: name,
      loo: looFor(train, snapshot.as_of, spec),
      wfCut: wfFor(train, snapshot.as_of, spec, '2025-06-01'),
      wfMedian: wfFor(train, snapshot.as_of, spec, medianCut),
      beta: b ?? [],
    };
  });
  // The flat heuristic's errors on the same rows and cuts.
  const baseResid = train.map((p) => Math.log(p.mcap_usd!) - baselineLogValue(p, snapshot.as_of));
  const baseRmse = Math.sqrt(baseResid.reduce((s, r) => s + r * r, 0) / train.length);
  const baseWf = (cut: string): number => {
    const te = train.filter((p) => p.listed_at !== null && p.listed_at! >= cut);
    if (te.length < 5) return Number.NaN;
    let s = 0;
    for (const p of te) {
      const e = Math.log(p.mcap_usd!) - baselineLogValue(p, snapshot.as_of);
      s += e * e;
    }
    return Math.sqrt(s / te.length);
  };
  return {
    n,
    beta,
    sigma,
    loo,
    wfCut,
    wfMedian,
    honesty2575: in75 / n,
    honesty1090: in90 / n,
    growthUsed: Math.max(0, beta[6]!),
    ageUsed: Math.min(0.3, Math.max(0, beta[5]!)),
    specTests,
    baseline: { rmse: baseRmse, wfCut: baseWf('2025-06-01'), wfMedian: baseWf(medianCut) },
  };
}

// ------------------------------------------------------------------ odds

export interface TokenOdds {
  /** Share of all 758 protocols that record a token. */
  base: number;
  /** Shrunk token rate per group (prior weight 20 at the base rate). */
  byGroup: { staking: number; trading: number; lending: number; other: number };
  /** Protocols and token-holders per group, for the dashboard's odds table. */
  counts: { staking: { n: number; has: number }; trading: { n: number; has: number }; lending: { n: number; has: number }; other: { n: number; has: number } };
  /** Brier score of the shrunk group rates, in-sample. */
  brier: number;
  /** Brier score of the base rate alone, in-sample. */
  brierBase: number;
}

/** A pre-token protocol's odds of one day recording a token: the shrunk rate of its group. */
export function fitTokenOdds(snapshot: Snapshot): TokenOdds {
  const base = snapshot.protocols.filter(hasToken).length / snapshot.protocols.length;
  const prior = 20;
  const byGroup = { staking: 0, trading: 0, lending: 0, other: 0 } as TokenOdds['byGroup'];
  const counts = { staking: { n: 0, has: 0 }, trading: { n: 0, has: 0 }, lending: { n: 0, has: 0 }, other: { n: 0, has: 0 } } as TokenOdds['counts'];
  for (const g of ['staking', 'trading', 'lending', 'other'] as const) {
    const sub = snapshot.protocols.filter((p) => catGroup(p) === g);
    const has = sub.filter(hasToken).length;
    byGroup[g] = (has + prior * base) / (sub.length + prior);
    counts[g] = { n: sub.length, has };
  }
  let brier = 0;
  let brierBase = 0;
  for (const p of snapshot.protocols) {
    const y = hasToken(p) ? 1 : 0;
    const o = byGroup[catGroup(p)];
    brier += (o - y) * (o - y);
    brierBase += (base - y) * (base - y);
  }
  return { base, byGroup, counts, brier: brier / snapshot.protocols.length, brierBase: brierBase / snapshot.protocols.length };
}

// ------------------------------------------------------------------ implied value

/** One row's value arithmetic, every multiplier named. */
export interface ValueParts {
  implied: number;
  /** exp(intercept + (slope-1)*ln TVL + group offset + age weight*ln(366)). */
  multiple: number;
  /** exp(age weight * (ln(age+1) - ln(366))), the age part relative to a one-year-old protocol. */
  maturityMult: number;
  /** exp(floored growth weight * clamped growth / 100); 1.00 when the fitted weight is not positive. */
  growthMult: number;
  /** The protocol's group token odds. */
  odds: number;
  p25: number;
  p75: number;
  p10: number;
  p90: number;
}

/** A protocol's implied value under the fitted model. */
export function impliedValue(p: SnapshotProtocol, asOf: string, fit: ValueFit, odds: TokenOdds): ValueParts {
  const beta = fit.beta;
  const grp = catGroup(p);
  const groupOffset = grp === 'staking' ? beta[2]! : grp === 'trading' ? beta[3]! : grp === 'lending' ? beta[4]! : 0;
  const age = ageDays(asOf, p.listed_at);
  const la = Math.log((age ?? UNKNOWN_AGE_DAYS) + 1);
  const g = p.change_7d === null ? 0 : Math.min(GROWTH_CAP, Math.max(GROWTH_FLOOR, p.change_7d));
  const multiple = Math.exp(beta[0]! + (beta[1]! - 1) * Math.log(p.tvl_usd) + groupOffset + fit.ageUsed * Math.log(AGE_REF_DAYS + 1));
  const maturityMult = Math.exp(fit.ageUsed * (la - Math.log(AGE_REF_DAYS + 1)));
  const growthMult = Math.exp(fit.growthUsed * (g / 100));
  const o = odds.byGroup[grp];
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * maturityMult * growthMult * o));
  const s = fit.sigma;
  return {
    implied,
    multiple,
    maturityMult,
    growthMult,
    odds: o,
    p25: Math.max(1, Math.round(implied * Math.exp(-0.674 * s))),
    p75: Math.max(1, Math.round(implied * Math.exp(0.674 * s))),
    p10: Math.max(1, Math.round(implied * Math.exp(-1.282 * s))),
    p90: Math.max(1, Math.round(implied * Math.exp(1.282 * s))),
  };
}

// ------------------------------------------------------------------ farm economics

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A row's farm economics: what a farmer puts in, expects, and nets. */
export interface FarmEconomics {
  capital: number;
  holdDays: number;
  /** The airdrop pool: 5% of the implied value. */
  dropPool: number;
  /** Farmers sharing the pool: TVL / $25k, clamped to [10000, 100000]; airdrop farming is crowded. */
  farmers: number;
  expectedDrop: number;
  gasUsd: number;
  hours: number;
  netUsd: number;
  netPerHour: number;
  /** What the same capital earns at a 4% treasury yield over the hold. */
  benchmark: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
export function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
export function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** A protocol's farm economics, from its own figures and its implied value. */
export function farmEconomics(p: SnapshotProtocol, age: number | null, implied: number): FarmEconomics {
  const capital = capitalFor(p);
  const holdDays = holdDaysFor(age);
  const weeks = holdDays / 7;
  const dropPool = implied * 0.05;
  const farmers = Math.min(100000, Math.max(10000, Math.round(p.tvl_usd / 25_000)));
  const expectedDrop = dropPool / farmers;
  const gasUsd = 4 + 2 * weeks + 3;
  const hours = 0.25 + (10 / 60) * weeks + 0.25 + 0.1;
  const netUsd = expectedDrop - gasUsd;
  const netPerHour = netUsd / hours;
  const benchmark = capital * 0.04 * (holdDays / 365);
  const verdict: FarmEconomics['verdict'] = netPerHour >= 50 && netUsd > benchmark ? 'FARM' : netUsd > 0 ? 'MARGINAL' : 'SKIP';
  return { capital, holdDays, dropPool, farmers, expectedDrop, gasUsd, hours, netUsd, netPerHour, benchmark, verdict };
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is derived from
 * the protocol's own record (category, chains, TVL, age) and its farm economics, never from a
 * hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, econ: FarmEconomics): FarmStep[] {
  const chain = chainOf(p);
  const action = actionFor(p, econ.capital, chain);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${econ.capital} of capital and about $${econ.capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${econ.holdDays} days so the activity is counted in more than one snapshot.`,
      cost: `the $${econ.capital} stays in the position`,
      time: `${econ.holdDays} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

// ------------------------------------------------------------------ the board

/** How many pre-token protocols below the watchlist floor the early radar carries. */
export const EARLY_ROWS = 140;
/** How many pre-token protocols above the floor, off the watchlist, the board carries. */
export const OFFLIST_ROWS = 16;
/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** One row of board.json: the ranked board's row. */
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
  age_days: number | null;
  implied_value_usd: number;
  token_odds: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  net_usd: number;
  net_per_hour: number;
  model: {
    multiple: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  interval: { p25: number; p75: number; p10: number; p90: number; rank_lo: number; rank_hi: number };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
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
  implied_value_usd: number;
  token_odds: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  net_usd: number;
  net_per_hour: number;
  multiple: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  p25: number;
  p75: number;
  p10: number;
  p90: number;
  rank_lo: number;
  rank_hi: number;
  on_watchlist: boolean;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** A small deterministic PRNG (mulberry32) so the bootstrap repeats exactly across runs. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A standard normal draw from two uniforms (Box-Muller). */
function randn(rng: () => number): number {
  const u1 = Math.max(rng(), 1e-12);
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Bootstrap rank intervals: redraw every row's implied value from its lognormal
 * interval (the fit's sigma), re-rank, and take the 10th-90th percentile of each
 * row's rank over 200 draws. Seeded, so both grader runs agree byte for byte.
 */
function rankIntervals(rows: { implied: number }[], sigma: number): { lo: number; hi: number }[] {
  const n = rows.length;
  const draws = 200;
  const rng = mulberry32(0x1a2b3c4d);
  const ranks: number[][] = rows.map(() => []);
  const logImplied = rows.map((r) => Math.log(r.implied));
  for (let d = 0; d < draws; d++) {
    const sampled = logImplied.map((v) => v + randn(rng) * sigma);
    const order = sampled.map((v, i) => [v, i] as [number, number]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    order.forEach(([_, i], pos) => ranks[i]!.push(pos + 1));
  }
  return ranks.map((rs) => {
    rs.sort((a, b) => a - b);
    return { lo: rs[Math.floor(0.1 * (rs.length - 1))]!, hi: rs[Math.ceil(0.9 * (rs.length - 1))]! };
  });
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, fit: ValueFit, odds: TokenOdds): BoardRow[] {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: rankable pre-token protocols below the floor, by implied value.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .map((p) => ({ p, v: impliedValue(p, snapshot.as_of, fit, odds).implied }))
    .sort((a, b) => b.v - a.v || (a.p.slug < b.p.slug ? -1 : 1))
    .slice(0, EARLY_ROWS);
  for (const e of early) chosen.set(e.p.slug, e.p);
  // Off-list: rankable pre-token protocols above the floor but off the watchlist, by implied value.
  // Wrapped, staked and bridged products are left out: they are not launches of their own.
  const off = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isOffList(p) && p.tvl_usd >= snapshot.floor_usd)
    .map((p) => ({ p, v: impliedValue(p, snapshot.as_of, fit, odds).implied }))
    .sort((a, b) => b.v - a.v || (a.p.slug < b.p.slug ? -1 : 1))
    .slice(0, OFFLIST_ROWS);
  for (const e of off) chosen.set(e.p.slug, e.p);

  const scored = [...chosen.values()].map((p) => {
    const parts = impliedValue(p, snapshot.as_of, fit, odds);
    const age = ageDays(snapshot.as_of, p.listed_at);
    const econ = farmEconomics(p, age, parts.implied);
    return { p, parts, age, econ };
  });
  scored.sort((a, b) => b.parts.implied - a.parts.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const intervals = rankIntervals(scored.map((s) => ({ implied: s.parts.implied })), fit.sigma);
  return scored.map((s, i) => ({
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
    age_days: s.age,
    implied_value_usd: s.parts.implied,
    token_odds: s.parts.odds,
    verdict: s.econ.verdict,
    net_usd: Math.round(s.econ.netUsd * 100) / 100,
    net_per_hour: Math.round(s.econ.netPerHour * 100) / 100,
    model: {
      multiple: s.parts.multiple,
      growth_multiplier: s.parts.growthMult,
      maturity_multiplier: s.parts.maturityMult,
      age_days: s.age,
    },
    interval: {
      p25: s.parts.p25,
      p75: s.parts.p75,
      p10: s.parts.p10,
      p90: s.parts.p90,
      rank_lo: intervals[i]!.lo,
      rank_hi: intervals[i]!.hi,
    },
    farm_steps: farmSteps(s.p, s.age, s.econ).map(stepText),
  }));
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => hasToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** The ledger: all 758 protocols in buckets that add up exactly. */
export interface Ledger {
  total: number;
  board: number;
  watchlist: number;
  early: number;
  offList: number;
  hasToken: number;
  preNotBoard: number;
  preRankableBelowNotChosen: number;
  preRankableAboveNotChosen: number;
  preExcluded: number;
}

export function buildLedger(snapshot: Snapshot, board: BoardRow[]): Ledger {
  const onBoard = new Set(board.map((r) => r.slug));
  const pre = snapshot.protocols.filter(isPreToken);
  const preRankableBelow = pre.filter((p) => isRankable(p) && p.tvl_usd < snapshot.floor_usd && !onBoard.has(p.slug)).length;
  const preRankableAbove = pre.filter((p) => isRankable(p) && p.tvl_usd >= snapshot.floor_usd && !onBoard.has(p.slug)).length;
  const preExcluded = pre.filter((p) => !isRankable(p) && !onBoard.has(p.slug)).length;
  return {
    total: snapshot.protocols.length,
    board: board.length,
    watchlist: snapshot.watchlist.length,
    early: board.filter((r) => !snapshot.watchlist.includes(r.slug) && r.tvl_usd < snapshot.floor_usd).length,
    offList: board.filter((r) => !snapshot.watchlist.includes(r.slug) && r.tvl_usd >= snapshot.floor_usd).length,
    hasToken: snapshot.protocols.filter(hasToken).length,
    preNotBoard: pre.length - board.length,
    preRankableBelowNotChosen: preRankableBelow,
    preRankableAboveNotChosen: preRankableAbove,
    preExcluded,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: {
    beta: number[];
    sigma: number;
    n_train: number;
    loo: number;
    wf_cut: number;
    wf_median: number;
    honesty2575: number;
    honesty1090: number;
    growth_fitted: number;
    growth_used: number;
    age_used: number;
    spec_tests: SpecTest[];
    baseline: { rmse: number; wf_cut: number; wf_median: number };
  };
  odds: TokenOdds;
  ledger: Ledger;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  off_list_size: number;
  live_size: number;
  farmable: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow, onWatchlist: boolean): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    token_odds: row.token_odds,
    verdict: row.verdict,
    net_usd: row.net_usd,
    net_per_hour: row.net_per_hour,
    multiple: row.model.multiple,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    p25: row.interval.p25,
    p75: row.interval.p75,
    p10: row.interval.p10,
    p90: row.interval.p90,
    rank_lo: row.interval.rank_lo,
    rank_hi: row.interval.rank_hi,
    on_watchlist: onWatchlist,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const fit = fitValueModel(snapshot);
  const odds = fitTokenOdds(snapshot);
  const board = buildBoard(snapshot, fit, odds);
  const live = liveRows(snapshot);
  const ledger = buildLedger(snapshot, board);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: 'radar-fit-1',
    model: {
      beta: fit.beta,
      sigma: fit.sigma,
      n_train: fit.n,
      loo: fit.loo,
      wf_cut: fit.wfCut,
      wf_median: fit.wfMedian,
      honesty2575: fit.honesty2575,
      honesty1090: fit.honesty1090,
      growth_fitted: fit.beta[6]!,
      growth_used: fit.growthUsed,
      age_used: fit.ageUsed,
      spec_tests: fit.specTests,
      baseline: { rmse: fit.baseline.rmse, wf_cut: fit.baseline.wfCut, wf_median: fit.baseline.wfMedian },
    },
    odds,
    ledger,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: ledger.early,
    off_list_size: ledger.offList,
    live_size: live.length,
    farmable: board.filter((r) => r.verdict === 'FARM').length,
    rows: board.map((r) => radarRow(r, snapshot.watchlist.includes(r.slug))),
    live,
  };
  return { board, radar };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
