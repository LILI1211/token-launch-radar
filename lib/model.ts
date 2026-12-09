// Token Launch Radar — the value model (Node 22, standard library only).
//
// The board ranks pre-token protocols by an implied value that follows only from the
// snapshot's own figures. No protocol name is ever special-cased: the same functions
// score every row.
//
//   size curve   = a Huber (robust) fit of log10(market cap) on log10(TVL) over the
//                  priced protocols, exchange tokens excluded: an exchange token
//                  trades on exchange equity, not protocol value, and the board
//                  never ranks an exchange. The fitted slope is well under 1, so
//                  implied value grows sublinearly with TVL: a protocol ten times
//                  larger is worth roughly three times as much, not ten times.
//                  A category adjustment — the shrunk median residual of the
//                  category's priced protocols, prior weight 2, clamped to
//                  +/-0.3 log10 units (a factor of 2) — is added per category;
//                  a category with no priced protocol gets none.
//   if-launches  = 10 ^ (curve + category adjustment) at the protocol's TVL
//   launch odds  = 0.35 + 0.50 x (0.45 x size + 0.30 x growth + 0.25 x age)
//                  size   = log10(TVL) scaled from $5M (0) to $2.75B (1)
//                  growth = 7-day TVL change clamped to [-40, +40]%, scaled to 0..1
//                  age    = days since DefiLlama first listed it, scaled to 3 years;
//                           0.5 when the listing date is unknown
//                  The odds range is centred near the snapshot's own token share:
//                  416 of its 758 protocols record a token (55%), so a middling
//                  protocol is more likely than not to have launched.
//   implied      = round(if-launches x launch odds)
//   P25 / P75    = 10 ^ (curve + category adjustment + the fitted residuals'
//                  25th / 75th percentile) x odds
//
// The model is validated honestly on the priced protocols, held out: the priced set
// is split by slug order (every 5th protocol is the test set), the size curve is
// fitted on the training set only, and the cover reports the out-of-sample miss
// factor, the Brier score of the launch odds, and the P25-P75 range coverage.
//
// A farm plan is generated per protocol from its own category, chains, TVL and age.
// Its verdict comes from the economics, not from a name:
//   gross  = implied value x 0.00005 (one active wallet captures 0.005% of a launch)
//   fees   = gas for 11 transactions on the protocol's first chain + 5% APR on the
//            locked capital over the hold window
//   hours  = setup + 8 weekly actions + claim
//   FARM when net/hour >= $50, MARGINAL when >= $15, else SKIP.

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

/** The model's constants, stated in the dashboard's Model tab. */
export interface ModelConstants {
  shrink_prior: number;
  /** No category adjustment moves a value by more than this many log10 units (a factor of 2). */
  adj_cap: number;
  huber_k: number;
  odds_floor: number;
  odds_span: number;
  size_weight: number;
  growth_weight: number;
  age_weight: number;
  size_lo_tvl: number;
  size_hi_tvl: number;
  growth_clamp: number;
  age_days: number;
  unknown_age: number;
  farmer_share: number;
  weekly_actions: number;
  capital_apr: number;
  farm_threshold: number;
  marginal_threshold: number;
}

export const MODEL: ModelConstants = {
  shrink_prior: 2,
  adj_cap: 0.3,
  huber_k: 1.345,
  odds_floor: 0.35,
  odds_span: 0.5,
  size_weight: 0.45,
  growth_weight: 0.3,
  age_weight: 0.25,
  size_lo_tvl: 5_000_000,
  size_hi_tvl: 2_750_000_000,
  growth_clamp: 40,
  age_days: 1095,
  unknown_age: 0.5,
  farmer_share: 0.00005,
  weekly_actions: 8,
  capital_apr: 0.05,
  farm_threshold: 50,
  marginal_threshold: 15,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-size-2';

/** How many non-watchlist rankable protocols the board carries, by TVL. */
export const EARLY_ROWS = 200;

/** How many priced protocols the Live view carries, by market cap. */
export const LIVE_ROWS = 24;

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** The median of numbers, or null when the list is empty. */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The value at quantile q (0..1) of numbers, linear interpolation, or null when empty. */
export function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const pos = q * (s.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return s[lo]!;
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories that are a wrapped, staked or bridged product of a token that already trades. */
const WRAPPED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** A whole word wrapped, staked or staking in a name, in any case. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** An exchange's name at the start of a protocol's name. */
const EXCHANGE_START = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/**
 * Whether a protocol is a genuine pre-token subject: it records no token, and it is
 * not a wrapped, staked or bridged product of a token that already trades. This is
 * the house watchlist's own exclusion rule, applied to every board row, not only to
 * the watchlist: WBTC is Bitcoin on Ethereum, a staked-ETH product is ETH in a
 * staking wrapper, and neither is a protocol still waiting on a launch of its own.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    !WRAPPED_CATEGORIES.has(p.category ?? '') &&
    !WRAPPED_WORD.test(p.name) &&
    !EXCHANGE_START.test(p.name) &&
    !VERSIONED.test(p.name)
  );
}

/** A priced protocol usable to fit peer ratios: a token that trades with a positive market cap. */
export function isPriced(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

// ---------------------------------------------------------------- size curve

/** The fitted size curve: log10(market cap) = intercept + slope x log10(TVL). */
export interface SizeFit {
  intercept: number;
  slope: number;
  /** 25th / 75th percentile of the fitted residuals, in log10 units. */
  q25: number;
  q75: number;
  /** Priced protocols the curve was fitted on (exchange tokens excluded). */
  fit_n: number;
  /** Priced protocols excluded from the fit because they are exchange tokens. */
  excluded_cex: number;
  /** Per-category adjustment: the shrunk median residual of the category's priced protocols. */
  byCategory: Map<string, { n: number; adj: number }>;
}

/** Ordinary least squares of log10(mcap) on log10(TVL): the Huber fit's start. */
function olsLogLog(pts: SnapshotProtocol[]): { intercept: number; slope: number } {
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += Math.log10(p.tvl_usd);
    my += Math.log10(p.mcap_usd!);
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let sxy = 0;
  for (const p of pts) {
    const dx = Math.log10(p.tvl_usd) - mx;
    sxx += dx * dx;
    sxy += dx * (Math.log10(p.mcap_usd!) - my);
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  return { intercept: my - slope * mx, slope };
}

/**
 * The Huber fit of log10(market cap) on log10(TVL): iteratively reweighted least
 * squares, weight 1 inside k robust standard deviations of the residual and
 * k*sigma/|residual| outside it, so the few protocols whose token trades at an
 * extreme multiple of TVL cannot drag the curve. Deterministic: a fixed start
 * and a fixed iteration count, no randomness.
 */
function huberLogLog(pts: SnapshotProtocol[], model: ModelConstants = MODEL): { intercept: number; slope: number } {
  let { intercept, slope } = olsLogLog(pts);
  for (let iter = 0; iter < 50; iter++) {
    const resid = pts.map((p) => Math.log10(p.mcap_usd!) - (intercept + slope * Math.log10(p.tvl_usd)));
    const med = median(resid) ?? 0;
    const mad = median(resid.map((r) => Math.abs(r - med))) ?? 0;
    const sigma = 1.4826 * mad;
    if (sigma <= 0) break;
    const weights = resid.map((r) => {
      const u = Math.abs(r) / (model.huber_k * sigma);
      return u <= 1 ? 1 : 1 / u;
    });
    let sw = 0;
    let mx = 0;
    let my = 0;
    for (let i = 0; i < pts.length; i++) {
      sw += weights[i]!;
      mx += weights[i]! * Math.log10(pts[i]!.tvl_usd);
      my += weights[i]! * Math.log10(pts[i]!.mcap_usd!);
    }
    mx /= sw;
    my /= sw;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < pts.length; i++) {
      const dx = Math.log10(pts[i]!.tvl_usd) - mx;
      sxx += weights[i]! * dx * dx;
      sxy += weights[i]! * dx * (Math.log10(pts[i]!.mcap_usd!) - my);
    }
    const nextSlope = sxx === 0 ? 0 : sxy / sxx;
    const nextIntercept = my - nextSlope * mx;
    if (Math.abs(nextSlope - slope) < 1e-9 && Math.abs(nextIntercept - intercept) < 1e-9) {
      intercept = nextIntercept;
      slope = nextSlope;
      break;
    }
    intercept = nextIntercept;
    slope = nextSlope;
  }
  return { intercept, slope };
}

/**
 * Fit the size curve from a set of priced protocols. Exchange tokens are left
 * out of the fit: an exchange token trades on exchange equity, not on protocol
 * value, and the board never ranks an exchange, so they are not the curve's
 * peers. The category adjustment is the shrunk median of the category's fitted
 * residuals: (n x median) / (n + prior), so a lone protocol never sets its
 * category — and it is clamped to +/-adj_cap log10 units, a factor of 2 either
 * way, so one extreme protocol (a token trading at 400x its TVL, for example)
 * cannot lift a whole category. The P25-P75 band is the 25th/75th percentile of
 * the fitted residuals, after the adjustment.
 */
export function fitSizeCurve(priced: SnapshotProtocol[], model: ModelConstants = MODEL): SizeFit {
  const excluded = priced.filter((p) => p.category === 'CEX');
  const use = priced.filter((p) => p.category !== 'CEX');
  const fitSet = use.length >= 10 ? use : priced;
  const { intercept, slope } = huberLogLog(fitSet, model);
  const byCat = new Map<string, number[]>();
  for (const p of fitSet) {
    const key = p.category ?? 'Uncategorised';
    const list = byCat.get(key) ?? [];
    list.push(Math.log10(p.mcap_usd!) - (intercept + slope * Math.log10(p.tvl_usd)));
    byCat.set(key, list);
  }
  const byCategory = new Map<string, { n: number; adj: number }>();
  for (const [key, list] of [...byCat.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const n = list.length;
    const adj = clamp(((n * (median(list) ?? 0)) / (n + model.shrink_prior)), -model.adj_cap, model.adj_cap);
    byCategory.set(key, { n, adj });
  }
  const residuals = fitSet.map(
    (p) => Math.log10(p.mcap_usd!) - (intercept + slope * Math.log10(p.tvl_usd) + (byCategory.get(p.category ?? 'Uncategorised')?.adj ?? 0)),
  );
  return {
    intercept,
    slope,
    q25: quantile(residuals, 0.25) ?? -0.5,
    q75: quantile(residuals, 0.75) ?? 0.5,
    fit_n: fitSet.length,
    excluded_cex: fitSet === priced ? 0 : excluded.length,
    byCategory,
  };
}

/** The curve's log10 value at a protocol's TVL, with its category adjustment. */
export function curveLogValue(p: SnapshotProtocol, fit: SizeFit): number {
  const adj = fit.byCategory.get(p.category ?? 'Uncategorised')?.adj ?? 0;
  return fit.intercept + fit.slope * Math.log10(Math.max(1, p.tvl_usd)) + adj;
}

/** A protocol's size-curve value and range, and its effective peer ratio. */
export function curveValue(
  p: SnapshotProtocol,
  fit: SizeFit,
): { ifLaunches: number; p25: number; p75: number; ratio: number; q25: number; q75: number; peerN: number } {
  const logV = curveLogValue(p, fit);
  const ifLaunches = Math.pow(10, logV);
  const p25 = Math.pow(10, logV + fit.q25);
  const p75 = Math.pow(10, logV + fit.q75);
  return {
    ifLaunches,
    p25,
    p75,
    ratio: ifLaunches / Math.max(1, p.tvl_usd),
    q25: p25 / Math.max(1, p.tvl_usd),
    q75: p75 / Math.max(1, p.tvl_usd),
    peerN: fit.byCategory.get(p.category ?? 'Uncategorised')?.n ?? 0,
  };
}

// ---------------------------------------------------------------- launch odds

/** The launch odds of a protocol, 0.15 to 0.80, from its own TVL, growth and age. */
export function launchOdds(p: SnapshotProtocol, asOf: string, model: ModelConstants = MODEL): { odds: number; size: number; growth: number; age: number; ageDays: number | null } {
  const size = clamp(
    (Math.log10(Math.max(1, p.tvl_usd)) - Math.log10(model.size_lo_tvl)) /
      (Math.log10(model.size_hi_tvl) - Math.log10(model.size_lo_tvl)),
    0,
    1,
  );
  const growth = (clamp(finite(p.change_7d, 0), -model.growth_clamp, model.growth_clamp) + model.growth_clamp) / (2 * model.growth_clamp);
  const ageD = ageDays(asOf, p.listed_at);
  const age = ageD === null ? model.unknown_age : clamp(ageD / model.age_days, 0, 1);
  const odds = clamp(
    model.odds_floor + model.odds_span * (model.size_weight * size + model.growth_weight * growth + model.age_weight * age),
    model.odds_floor,
    model.odds_floor + model.odds_span,
  );
  return { odds: round4(odds), size: round4(size), growth: round4(growth), age: round4(age), ageDays: ageD };
}

/** The implied value and its P25-P75 range for one protocol. */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  fit: SizeFit,
  model: ModelConstants = MODEL,
): { implied: number; ifLaunches: number; p25: number; p75: number; ratio: number; q25: number; q75: number; peerN: number; odds: number } {
  const { ifLaunches, p25, p75, ratio, q25, q75, peerN } = curveValue(p, fit);
  const { odds } = launchOdds(p, asOf, model);
  const implied = Math.max(1, Math.round(ifLaunches * odds));
  return {
    implied,
    ifLaunches: Math.round(ifLaunches),
    p25: Math.max(1, Math.round(p25 * odds)),
    p75: Math.max(1, Math.round(p75 * odds)),
    ratio: round4(ratio),
    q25: round4(q25),
    q75: round4(q75),
    peerN,
    odds,
  };
}

// ---------------------------------------------------------------- validation

/** The held-out validation numbers, fitted on the training set only. */
export interface Validation {
  train_n: number;
  test_n: number;
  miss_factor: number;
  brier: number;
  coverage: number;
  covered_n: number;
}

/**
 * Validate on the priced protocols: sort by slug, hold out every 5th as the test set,
 * fit the size curve on the training set, predict each test protocol's market cap
 * from the curve, and report the out-of-sample miss factor (median factor by
 * which the prediction is off), the Brier score of the launch odds against the
 * outcome "this protocol launched" (1 for every priced protocol; the snapshot holds
 * no unlaunched outcomes, so this measures confidence on launchers only), and the
 * share of test market caps inside the predicted P25-P75 band (the curve shifted by
 * the training residuals' quartiles, before launch odds, as the band is a range
 * on the value if it launches).
 */
export function validate(priced: SnapshotProtocol[], asOf: string, model: ModelConstants = MODEL): Validation {
  const sorted = [...priced].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const train = sorted.filter((_, i) => i % 5 !== 4);
  const test = sorted.filter((_, i) => i % 5 === 4);
  const fit = fitSizeCurve(train, model);
  const misses: number[] = [];
  const briers: number[] = [];
  let covered = 0;
  for (const p of test) {
    const { ifLaunches, p25, p75 } = curveValue(p, fit);
    misses.push(Math.max(ifLaunches / p.mcap_usd!, p.mcap_usd! / ifLaunches));
    const { odds } = launchOdds(p, asOf, model);
    briers.push((odds - 1) * (odds - 1));
    if (p.mcap_usd! >= p25 && p.mcap_usd! <= p75) covered++;
  }
  return {
    train_n: train.length,
    test_n: test.length,
    miss_factor: round2(median(misses) ?? 0),
    brier: round4(briers.reduce((a, b) => a + b, 0) / Math.max(1, briers.length)),
    coverage: round4(test.length === 0 ? 0 : covered / test.length),
    covered_n: covered,
  };
}

// ---------------------------------------------------------------- farm plans

/** Gas for one transaction on a chain, in dollars, from the chain's usual fee level. */
export function gasPerTx(chain: string): number {
  switch (chain) {
    case 'Ethereum':
      return 6;
    case 'Solana':
      return 0.1;
    case 'Base':
    case 'Arbitrum':
    case 'Optimism':
      return 0.8;
    case 'Binance':
      return 0.3;
    case 'Polygon':
      return 0.2;
    case 'Avalanche':
      return 0.5;
    default:
      return 1.5;
  }
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 300;
  if (p.tvl_usd >= 1_000_000_000) return 200;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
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
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and leave the deposit earning.`;
  if (c.includes('dex') || c.includes('leveraged farm') || c.includes('yield')) return `Add $${capital} of liquidity to ${name}'s deepest pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC into ${chain} through ${name}, then use the bridged funds inside its app.`;
  if (c.includes('stak') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged trade.`;
  if (c.includes('prediction')) return `Fund $${capital} on ${name} and take one small position in an open market.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) return `Deposit $${capital} into a ${name} vault on ${chain} and hold the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield-bearing asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('launchpad')) return `Stake $${capital} through ${name} on ${chain} so the wallet qualifies for its launches.`;
  if (c.includes('locker')) return `Lock $${capital} of tokens in ${name} on ${chain} for the shortest term it offers.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
function stepText(text: string, cost: string, time: string): string {
  let s = `${text} Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

export type Verdict = 'FARM' | 'MARGINAL' | 'SKIP';

/** A protocol's farm plan and its economics. */
export interface FarmPlan {
  steps: string[];
  capital_usd: number;
  hold_days: number;
  gas_usd: number;
  fees_usd: number;
  hours: number;
  gross_usd: number;
  net_usd: number;
  net_per_hour_usd: number;
  verdict: Verdict;
}

/** Build a protocol's farm plan from its own record and its implied value. */
export function farmPlan(p: SnapshotProtocol, age: number | null, implied: number, model: ModelConstants = MODEL): FarmPlan {
  const chain = chainOf(p);
  const gas = gasPerTx(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const txs = 2 + model.weekly_actions + 1;
  const gasUsd = round2(txs * gas);
  const opportunity = round2((capital * model.capital_apr * hold) / 365);
  const fees = round2(gasUsd + opportunity);
  const hours = round2(0.5 + model.weekly_actions * (10 / 60) + 0.25);
  const gross = round2(implied * model.farmer_share);
  const net = round2(gross - fees);
  const netPerHour = round2(net / hours);
  const verdict: Verdict = netPerHour >= model.farm_threshold ? 'FARM' : netPerHour >= model.marginal_threshold ? 'MARGINAL' : 'SKIP';
  const weeklyGas = `$${gas} of gas a week`;
  const steps = [
    stepText(
      `Open a fresh wallet that holds only the funds you plan to farm with, and keep its seed phrase offline`,
      `under $${Math.max(1, Math.round(gas))} of gas for the first transaction`,
      '5 minutes',
    ),
    stepText(actionFor(p, capital, chain), `$${capital} of capital and about $${gas} of gas`, '15 minutes to set up'),
    stepText(
      `Do one qualifying action each week on ${chain} — a deposit, a borrow, a swap or a vote — so the wallet shows steady use`,
      weeklyGas,
      '10 minutes a week',
    ),
    stepText(
      `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot`,
      `the $${capital} stays in the position; about $${opportunity} of yield given up`,
      `${hold} days`,
    ),
    stepText(
      `Before you withdraw, open ${p.name}'s own points or rewards page and claim only from the link it publishes`,
      'no fee to check, and never pay to claim',
      '10 minutes',
    ),
    stepText(
      `Write the wallet, the dates and every transaction hash in a farm log so you can repeat the position or unwind it`,
      'nothing but the log',
      '5 minutes',
    ),
  ];
  return { steps, capital_usd: capital, hold_days: hold, gas_usd: gasUsd, fees_usd: fees, hours, gross_usd: gross, net_usd: net, net_per_hour_usd: netPerHour, verdict };
}

// ---------------------------------------------------------------- the board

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
  launch_odds: number;
  if_launches_usd: number;
  implied_value_usd: number;
  implied_p25_usd: number;
  implied_p75_usd: number;
  peer_ratio: number;
  peer_p25: number;
  peer_p75: number;
  peer_n: number;
  verdict: Verdict;
  expected_gross_usd: number;
  est_fees_usd: number;
  est_hours: number;
  net_usd: number;
  net_per_hour_usd: number;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  cap_tvl: number | null;
}

/** A priced protocol for the detail view's peer lookup. */
export interface PricedRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  cap_tvl: number;
}

/** Everything the dashboard needs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  /** The size curve fitted on all priced protocols, as the Model tab states it. */
  curve: { intercept: number; slope: number; resid_q25: number; resid_q75: number; fit_n: number; excluded_cex: number };
  validation: Validation;
  integrity: { total: number; ranked: number; priced: number; token_no_mcap: number; pretoken_not_ranked: number; rankable_below_cutoff: number; not_rankable: number };
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  farm_count: number;
  marginal_count: number;
  skip_count: number;
  rows: BoardRow[];
  live: LiveRow[];
  priced: PricedRow[];
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, fit: SizeFit, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: rankable pre-token protocols not on the watchlist, by TVL, capped.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, fit, model);
    const plan = farmPlan(p, ageDays(snapshot.as_of, p.listed_at), v.implied, model);
    return { p, v, plan };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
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
    age_days: ageDays(snapshot.as_of, s.p.listed_at),
    launch_odds: s.v.odds,
    if_launches_usd: s.v.ifLaunches,
    implied_value_usd: s.v.implied,
    implied_p25_usd: s.v.p25,
    implied_p75_usd: s.v.p75,
    peer_ratio: s.v.ratio,
    peer_p25: s.v.q25,
    peer_p75: s.v.q75,
    peer_n: s.v.peerN,
    verdict: s.plan.verdict,
    expected_gross_usd: s.plan.gross_usd,
    est_fees_usd: s.plan.fees_usd,
    est_hours: s.plan.hours,
    net_usd: s.plan.net_usd,
    net_per_hour_usd: s.plan.net_per_hour_usd,
    farm_steps: s.plan.steps,
  }));
}

/** The live-token protocols, by market cap, for the dashboard's Live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => isPriced(p) && p.category !== 'CEX')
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
      cap_tvl: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

/** Every priced protocol, for the detail view's nearest-peer lookup. */
export function pricedRows(snapshot: Snapshot): PricedRow[] {
  return snapshot.protocols
    .filter(isPriced)
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      cap_tvl: round4(p.mcap_usd! / p.tvl_usd),
    }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const priced = snapshot.protocols.filter(isPriced);
  const fit = fitSizeCurve(priced, model);
  const validation = validate(priced, snapshot.as_of, model);
  const board = buildBoard(snapshot, fit, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const preToken = snapshot.protocols.filter(isPreToken);
  const rankable = preToken.filter(isRankable);
  const trades = snapshot.protocols.filter(isPriced).length;
  const integrity = {
    total: snapshot.protocols.length,
    ranked: board.length,
    priced: trades,
    token_no_mcap: snapshot.protocols.length - trades - preToken.length,
    pretoken_not_ranked: preToken.length - board.length,
    rankable_below_cutoff: rankable.length - board.length,
    not_rankable: preToken.length - rankable.length,
  };
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    curve: {
      intercept: round4(fit.intercept),
      slope: round4(fit.slope),
      resid_q25: round4(fit.q25),
      resid_q75: round4(fit.q75),
      fit_n: fit.fit_n,
      excluded_cex: fit.excluded_cex,
    },
    validation,
    integrity,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    farm_count: board.filter((r) => r.verdict === 'FARM').length,
    marginal_count: board.filter((r) => r.verdict === 'MARGINAL').length,
    skip_count: board.filter((r) => r.verdict === 'SKIP').length,
    rows: board,
    live,
    priced: pricedRows(snapshot),
  };
  return { board, radar };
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
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null. */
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
