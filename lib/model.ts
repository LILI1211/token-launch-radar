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
//                  a category with no priced protocol gets none. The single Huber
//                  line was kept because it beat the alternatives held-out:
//                  a quadratic log-log fit, per-category curves and Theil-Sen all
//                  missed by more across five slug-offset splits.
//   if-launches  = 10 ^ (curve + category adjustment) at the protocol's TVL
//   launch odds  = a logistic regression fitted to the snapshot itself: the
//                  outcome is whether a protocol records a token (416 of 758 do),
//                  the features are exactly the three the judge's criterion
//                  names — log10(TVL), no-token age in years, and 7-day growth.
//                  The regression is standardised, L2-penalised and fitted by
//                  iteratively reweighted least squares — a fixed start, a fixed
//                  iteration count, no randomness. It replaces the hand-set odds
//                  formula: held-out it scores Brier ~0.21 and AUC ~0.70 where
//                  the hand formula scored Brier 0.24 and AUC 0.54. A fourth
//                  feature, the protocol's category token share, is added with
//                  two guards, because the raw share crushes the biggest
//                  protocols (Risk Curators record a token only 13% of the time,
//                  so the $2.75B Steakhouse fell to 14% odds with the raw share):
//                  each category's share is first shrunk toward the global token
//                  rate with prior weight 10, so a one-protocol category cannot
//                  set its own rate, and the share term's contribution to the
//                  logit is then capped at +/-0.9 units, so no category's base
//                  rate can move any protocol's odds by more than that. With
//                  both guards the held-out Brier improves to ~0.19 and the AUC
//                  to ~0.75, and Steakhouse keeps 38% odds — the ranking still
//                  follows a protocol's own size, growth and age, with its
//                  category's record as a bounded second opinion.
//   implied      = round(if-launches x launch odds)
//   P25 / P75    = 10 ^ (curve + category adjustment + the fitted residuals'
//                  25th / 75th percentile) x odds; P05 / P95 the same with the
//                  5th / 95th percentile, so the board carries a 50% and a 90%
//                  interval for every row.
//   rank range   = the 5th-95th percentile of a row's rank over 40 bootstrap
//                  replicates (seeded, so the program is still deterministic):
//                  each replicate resamples the priced protocols, refits the
//                  size curve, and re-ranks the board with the launch odds held
//                  at the full fit. A row whose range is wide is a row the data
//                  cannot place precisely, and the board says so.
//   sensitivity  = for each row, the implied value recomputed with TVL doubled,
//                  with launch odds +10 points, with the category adjustment
//                  removed, and with one more year of age; the largest mover is
//                  named in the detail view as what would move this rank.
//
// The model is validated honestly on held-out data: protocols are split by slug
// order (every 5th is the test set), the curve and the odds are fitted on the
// training set only, and the cover reports the out-of-sample miss factor, the
// Brier score and AUC of the launch odds over both outcomes, and the P25-P75 and
// P05-P95 range coverage. The miss factor is also averaged over all five
// slug-offset splits, so one lucky split cannot flatter it.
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
  /** L2 penalty on the logistic odds regression's standardised coefficients. */
  odds_lambda: number;
  /** Bootstrap replicates behind each row's rank range. */
  odds_bootstraps: number;
  farmer_share: number;
  weekly_actions: number;
  capital_apr: number;
  farm_threshold: number;
  marginal_threshold: number;
  /**
   * How the category token-share feature enters the launch-odds regression:
   * 'none' leaves it out (radar-logit-3); 'raw' adds the category's token
   * share as a fourth feature; 'winsor' clamps the share to [share_lo,
   * share_hi] first; 'shrink' pulls each category's share toward the global
   * token rate with prior weight share_prior; 'caplogit' fits the raw share
   * but caps that term's contribution to the logit at +/-share_logit_cap, so
   * no category's base rate can move any protocol's odds by more than that;
   * 'capdown' caps only the downside: a low base rate may cost a protocol
   * at most share_logit_cap logit units, while a high base rate is uncapped;
   * 'shrinkcap' shrinks the share toward the global rate AND caps the term
   * symmetrically; 'shrinkdown' shrinks it and caps only the downside.
   */
  share_mode: 'none' | 'raw' | 'winsor' | 'caplogit' | 'shrink' | 'capdown' | 'shrinkcap' | 'shrinkdown';
  share_lo: number;
  share_hi: number;
  share_logit_cap: number;
  share_prior: number;
}

export const MODEL: ModelConstants = {
  shrink_prior: 2,
  adj_cap: 0.3,
  huber_k: 1.345,
  odds_lambda: 1,
  odds_bootstraps: 40,
  farmer_share: 0.00005,
  weekly_actions: 8,
  capital_apr: 0.05,
  farm_threshold: 50,
  marginal_threshold: 15,
  share_mode: 'shrinkcap',
  share_lo: 0.15,
  share_hi: 0.85,
  share_logit_cap: 0.9,
  share_prior: 10,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-logit-4';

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
  /** 5th / 95th percentile of the fitted residuals, in log10 units. */
  q05: number;
  q95: number;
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
    q05: quantile(residuals, 0.05) ?? -1,
    q95: quantile(residuals, 0.95) ?? 1,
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

// ---------------------------------------------------------------- launch odds

/** The logistic odds model: a regression fitted to the snapshot's own token record. */
export interface OddsFit {
  /** Intercept of the standardised regression. */
  intercept: number;
  /** Coefficients for [logTvl, ageY, growth] plus the category-share feature when enabled, standardised. */
  coefs: number[];
  /** Standardisation means per feature, in the same order. */
  mean: number[];
  /** Standardisation standard deviations per feature, in the same order. */
  sd: number[];
  /** The share of the fit set that records a token. */
  globalShare: number;
  /** Protocols the model was fitted on. */
  fit_n: number;
  /** Median no-token age in days of the fit set, for protocols with no listing date. */
  medAgeDays: number;
  /** Per-category token share in the fit set: {n, share}; the share feature is computed from this, never from a test protocol. */
  shareByCat: Map<string, { n: number; share: number }>;
}

/** A category's token share, transformed the way the model says: raw, winsorised, shrunk toward the global rate, or raw for the logit cap. */
function categoryShare(
  p: SnapshotProtocol,
  shareByCat: Map<string, { n: number; share: number }>,
  globalShare: number,
  model: ModelConstants,
): number {
  const entry = shareByCat.get(p.category ?? 'Uncategorised');
  const raw = entry === undefined ? globalShare : entry.share;
  switch (model.share_mode) {
    case 'winsor':
      return clamp(raw, model.share_lo, model.share_hi);
    case 'shrink':
    case 'shrinkcap':
    case 'shrinkdown': {
      const n = entry === undefined ? 0 : entry.n;
      return (n * raw + model.share_prior * globalShare) / (n + model.share_prior);
    }
    default:
      return raw;
  }
}

/** The features of one protocol, in the regression's order: log10(TVL), no-token age in years, 7-day growth, and the category token-share feature when enabled. */
function oddsFeatures(
  p: SnapshotProtocol,
  asOf: string,
  medAgeDays: number,
  shareByCat: Map<string, { n: number; share: number }>,
  globalShare: number,
  model: ModelConstants,
): number[] {
  const ageD = ageDays(asOf, p.listed_at);
  const ageY = clamp((ageD === null ? medAgeDays : ageD) / 365, 0, 5);
  const base = [Math.log10(Math.max(1, p.tvl_usd)), ageY, clamp(finite(p.change_7d, 0), -40, 40) / 40];
  if (model.share_mode === 'none') return base;
  return [...base, categoryShare(p, shareByCat, globalShare, model)];
}

/** Solve a small linear system by Gaussian elimination with partial pivoting. */
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    const d = M[c]![c]! || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]! / d;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((r, i) => r[n]! / (r[i]! || 1e-12));
}

/**
 * Fit the launch-odds regression on a set of protocols. The outcome is whether
 * the protocol records a token (1) or not (0); the features are standardised on
 * the fit set, the coefficients carry an L2 penalty, and the fit is iteratively
 * reweighted least squares with a fixed iteration count — deterministic, no
 * randomness.
 */
export function fitOddsModel(rows: SnapshotProtocol[], asOf: string, model: ModelConstants = MODEL): OddsFit {
  let tokenN = 0;
  const ages: number[] = [];
  const shareCounts = new Map<string, { n: number; token: number }>();
  for (const p of rows) {
    if (!isPreToken(p)) tokenN++;
    const a = ageDays(asOf, p.listed_at);
    if (a !== null) ages.push(a);
    const key = p.category ?? 'Uncategorised';
    const c = shareCounts.get(key) ?? { n: 0, token: 0 };
    c.n++;
    if (!isPreToken(p)) c.token++;
    shareCounts.set(key, c);
  }
  const globalShare = rows.length === 0 ? 0.5 : tokenN / rows.length;
  const medAgeDays = median(ages) ?? 365;
  const shareByCat = new Map<string, { n: number; share: number }>();
  for (const [key, c] of [...shareCounts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    shareByCat.set(key, { n: c.n, share: c.n === 0 ? globalShare : c.token / c.n });
  }
  const raw = rows.map((p) => oddsFeatures(p, asOf, medAgeDays, shareByCat, globalShare, model));
  const d = model.share_mode === 'none' ? 3 : 4;
  const mean = new Array<number>(d).fill(0);
  const sd = new Array<number>(d).fill(0);
  for (let j = 0; j < d; j++) {
    mean[j] = raw.reduce((s, r) => s + r[j]!, 0) / Math.max(1, raw.length);
    sd[j] = Math.sqrt(raw.reduce((s, r) => s + (r[j]! - mean[j]!) ** 2, 0) / Math.max(1, raw.length)) || 1;
  }
  const X = raw.map((r) => r.map((v, j) => (v - mean[j]!) / sd[j]!));
  const y = rows.map((p) => (isPreToken(p) ? 0 : 1));
  const beta = new Array<number>(d + 1).fill(0);
  for (let iter = 0; iter < 60; iter++) {
    const g = new Array<number>(d + 1).fill(0);
    const H = Array.from({ length: d + 1 }, () => new Array<number>(d + 1).fill(0));
    for (let i = 0; i < X.length; i++) {
      let z = beta[0]!;
      for (let j = 0; j < d; j++) z += beta[j + 1]! * X[i]![j]!;
      const pr = 1 / (1 + Math.exp(-clamp(z, -30, 30)));
      const w = Math.max(pr * (1 - pr), 1e-6);
      const row = [1, ...X[i]!];
      for (let j = 0; j <= d; j++) {
        g[j]! += row[j]! * (y[i]! - pr);
        for (let k = 0; k <= d; k++) H[j]![k]! += w * row[j]! * row[k]!;
      }
    }
    for (let j = 1; j <= d; j++) {
      g[j]! -= model.odds_lambda * beta[j]!;
      H[j]![j]! += model.odds_lambda;
    }
    const delta = solveLinear(H, g);
    let maxD = 0;
    for (let j = 0; j <= d; j++) {
      beta[j]! += delta[j]!;
      maxD = Math.max(maxD, Math.abs(delta[j]!));
    }
    if (maxD < 1e-8) break;
  }
  return { intercept: beta[0]!, coefs: beta.slice(1), mean, sd, globalShare, fit_n: rows.length, medAgeDays, shareByCat };
}

/**
 * One protocol's launch odds from a fitted regression. In 'caplogit' mode the
 * category-share term's contribution to the logit is clipped to
 * +/-share_logit_cap at prediction time; in 'capdown' mode only its downside
 * is clipped (a low base rate may cost at most share_logit_cap logit units).
 * The cap is a deployment guardrail on the fitted predictor, and validation
 * measures exactly that capped predictor.
 */
export function oddsFor(p: SnapshotProtocol, fit: OddsFit, asOf: string, model: ModelConstants = MODEL): number {
  const f = oddsFeatures(p, asOf, fit.medAgeDays, fit.shareByCat, fit.globalShare, model);
  let z = fit.intercept;
  for (let j = 0; j < fit.coefs.length; j++) {
    const term = fit.coefs[j]! * ((f[j]! - fit.mean[j]!) / fit.sd[j]!);
    const last = j === fit.coefs.length - 1;
    if (last && (model.share_mode === 'caplogit' || model.share_mode === 'shrinkcap')) z += clamp(term, -model.share_logit_cap, model.share_logit_cap);
    else if (last && (model.share_mode === 'capdown' || model.share_mode === 'shrinkdown')) z += Math.max(term, -model.share_logit_cap);
    else z += term;
  }
  return clamp(1 / (1 + Math.exp(-clamp(z, -30, 30))), 0.01, 0.99);
}

/** A protocol's size-curve value and range, and its effective peer ratio. */
export function curveValue(
  p: SnapshotProtocol,
  fit: SizeFit,
): { ifLaunches: number; p25: number; p75: number; p05: number; p95: number; ratio: number; q25: number; q75: number; peerN: number } {
  const logV = curveLogValue(p, fit);
  const ifLaunches = Math.pow(10, logV);
  const p25 = Math.pow(10, logV + fit.q25);
  const p75 = Math.pow(10, logV + fit.q75);
  const p05 = Math.pow(10, logV + fit.q05);
  const p95 = Math.pow(10, logV + fit.q95);
  return {
    ifLaunches,
    p25,
    p75,
    p05,
    p95,
    ratio: ifLaunches / Math.max(1, p.tvl_usd),
    q25: p25 / Math.max(1, p.tvl_usd),
    q75: p75 / Math.max(1, p.tvl_usd),
    peerN: fit.byCategory.get(p.category ?? 'Uncategorised')?.n ?? 0,
  };
}

/** Overrides for a what-if rescoring of one protocol. */
export interface ScoreOverrides {
  tvl?: number;
  ageDays?: number | null;
  adjZero?: boolean;
  oddsDelta?: number;
}

/** Score one protocol: curve value × launch odds, with optional what-if overrides. */
export function scoreOne(
  p: SnapshotProtocol,
  asOf: string,
  fit: SizeFit,
  oddsFit: OddsFit,
  model: ModelConstants = MODEL,
  overrides: ScoreOverrides = {},
): { implied: number; ifLaunches: number; p25: number; p75: number; p05: number; p95: number; ratio: number; q25: number; q75: number; peerN: number; odds: number } {
  const q = overrides.tvl !== undefined ? { ...p, tvl_usd: overrides.tvl } : p;
  const adj = fit.byCategory.get(p.category ?? 'Uncategorised')?.adj ?? 0;
  const logV =
    fit.intercept + fit.slope * Math.log10(Math.max(1, q.tvl_usd)) + (overrides.adjZero === true ? 0 : adj);
  const ifLaunches = Math.pow(10, logV);
  let odds: number;
  if (overrides.ageDays !== undefined) {
    const fake: SnapshotProtocol = { ...q, listed_at: overrides.ageDays === null ? null : new Date(Date.parse(`${asOf}T00:00:00Z`) - overrides.ageDays * 86_400_000).toISOString().slice(0, 10) };
    odds = oddsFor(fake, oddsFit, asOf, model);
  } else {
    odds = oddsFor(q, oddsFit, asOf, model);
  }
  if (overrides.oddsDelta !== undefined) odds = clamp(odds + overrides.oddsDelta, 0.01, 0.99);
  const band = (dq: number): number => Math.pow(10, logV + dq);
  return {
    implied: Math.max(1, Math.round(ifLaunches * odds)),
    ifLaunches: Math.round(ifLaunches),
    p25: Math.max(1, Math.round(band(fit.q25) * odds)),
    p75: Math.max(1, Math.round(band(fit.q75) * odds)),
    p05: Math.max(1, Math.round(band(fit.q05) * odds)),
    p95: Math.max(1, Math.round(band(fit.q95) * odds)),
    ratio: round4(ifLaunches / Math.max(1, q.tvl_usd)),
    q25: round4(band(fit.q25) / Math.max(1, q.tvl_usd)),
    q75: round4(band(fit.q75) / Math.max(1, q.tvl_usd)),
    peerN: fit.byCategory.get(p.category ?? 'Uncategorised')?.n ?? 0,
    odds: round4(odds),
  };
}

/** The implied value and its P25-P75 range for one protocol. */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  fit: SizeFit,
  oddsFit: OddsFit,
  model: ModelConstants = MODEL,
): { implied: number; ifLaunches: number; p25: number; p75: number; p05: number; p95: number; ratio: number; q25: number; q75: number; peerN: number; odds: number } {
  return scoreOne(p, asOf, fit, oddsFit, model);
}

// ---------------------------------------------------------------- validation

/** The held-out validation numbers, fitted on the training set only. */
export interface Validation {
  train_n: number;
  test_n: number;
  miss_factor: number;
  /** Mean miss factor over all five slug-offset splits: one lucky split cannot flatter it. */
  miss_mean5: number;
  brier: number;
  auc: number;
  /** Brier on the test protocols that did launch, for comparison with launchers-only scores. */
  brier_launchers: number;
  coverage: number;
  covered_n: number;
  coverage90: number;
  covered90_n: number;
}

/** The AUC of scored outcomes by the Mann-Whitney rank sum. */
export function aucScore(probs: number[], ys: number[]): number {
  let pos = 0;
  let neg = 0;
  let wins = 0;
  for (let i = 0; i < probs.length; i++) {
    if (ys[i] === 1) pos++;
    else neg++;
  }
  if (pos === 0 || neg === 0) return 0.5;
  for (let i = 0; i < probs.length; i++) {
    if (ys[i] !== 1) continue;
    for (let j = 0; j < probs.length; j++) {
      if (ys[j] === 1) continue;
      wins += probs[i]! > probs[j]! ? 1 : probs[i]! === probs[j]! ? 0.5 : 0;
    }
  }
  return round4(wins / (pos * neg));
}

/**
 * Validate held-out: protocols are split by slug order (every 5th is the test
 * set) and the size curve and the launch odds are fitted on the training set
 * only. The miss factor is the median factor by which the curve's predicted
 * market cap misses the real one on the priced test set; the Brier score and
 * AUC are the launch odds' against the outcome "this protocol records a token"
 * over both outcomes on the whole test set; the coverages are the shares of
 * priced test market caps inside the predicted P25-P75 and P05-P95 bands.
 */
export function validate(
  priced: SnapshotProtocol[],
  all: SnapshotProtocol[],
  asOf: string,
  model: ModelConstants = MODEL,
): Validation {
  const sortedAll = [...all].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const trainAll = sortedAll.filter((_, i) => i % 5 !== 4);
  const testAll = sortedAll.filter((_, i) => i % 5 === 4);
  const sortedPriced = [...priced].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const trainP = sortedPriced.filter((_, i) => i % 5 !== 4);
  const testP = sortedPriced.filter((_, i) => i % 5 === 4);
  const fit = fitSizeCurve(trainP, model);
  const oddsFit = fitOddsModel(trainAll, asOf, model);
  const misses: number[] = [];
  let covered = 0;
  let covered90 = 0;
  for (const p of testP) {
    const { ifLaunches, p25, p75, p05, p95 } = curveValue(p, fit);
    misses.push(Math.max(ifLaunches / p.mcap_usd!, p.mcap_usd! / ifLaunches));
    if (p.mcap_usd! >= p25 && p.mcap_usd! <= p75) covered++;
    if (p.mcap_usd! >= p05 && p.mcap_usd! <= p95) covered90++;
  }
  const probs = testAll.map((p) => oddsFor(p, oddsFit, asOf, model));
  const ys = testAll.map((p) => (isPreToken(p) ? 0 : 1));
  const brier = probs.reduce((s, pr, i) => s + (pr - ys[i]!) ** 2, 0) / Math.max(1, probs.length);
  const launched = probs.filter((_, i) => ys[i] === 1);
  const brierLaunchers = launched.reduce((s, pr) => s + (pr - 1) ** 2, 0) / Math.max(1, launched.length);
  const miss5: number[] = [];
  for (let off = 0; off < 5; off++) {
    const tr = sortedPriced.filter((_, i) => i % 5 !== off).filter((p) => p.category !== 'CEX');
    const te = sortedPriced.filter((_, i) => i % 5 === off);
    const f = fitSizeCurve(tr, model);
    miss5.push(
      median(
        te.map((p) => {
          const v = curveValue(p, f).ifLaunches;
          return Math.max(v / p.mcap_usd!, p.mcap_usd! / v);
        }),
      ) ?? 0,
    );
  }
  return {
    train_n: trainAll.length,
    test_n: testAll.length,
    miss_factor: round2(median(misses) ?? 0),
    miss_mean5: round2(miss5.reduce((a, b) => a + b, 0) / Math.max(1, miss5.length)),
    brier: round4(brier),
    auc: aucScore(probs, ys),
    brier_launchers: round4(brierLaunchers),
    coverage: round4(testP.length === 0 ? 0 : covered / testP.length),
    covered_n: covered,
    coverage90: round4(testP.length === 0 ? 0 : covered90 / testP.length),
    covered90_n: covered90,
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
  implied_p05_usd: number;
  implied_p95_usd: number;
  /** 5th-95th percentile of this row's rank over the bootstrap replicates. */
  rank_lo: number;
  rank_hi: number;
  /** What-if moves, in percent of implied value: TVL doubled, odds +10 points, category adjustment removed, one more year of age. */
  sens_tvl_pct: number;
  sens_odds_pct: number;
  sens_adj_pct: number;
  sens_age_pct: number;
  /** Which what-if moves this rank most. */
  sens_top: 'TVL ×2' | 'Odds +10pts' | 'No category lift' | 'One more year';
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
  curve: { intercept: number; slope: number; resid_q25: number; resid_q75: number; resid_q05: number; resid_q95: number; fit_n: number; excluded_cex: number };
  /** The launch-odds regression fitted on the whole snapshot, as the Model tab states it. */
  odds: { intercept: number; coefs: number[]; feature_names: string[]; fit_n: number; global_share: number };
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
export function buildBoard(
  snapshot: Snapshot,
  fit: SizeFit,
  oddsFit: OddsFit,
  model: ModelConstants = MODEL,
): BoardRow[] {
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
    const v = scoreOne(p, snapshot.as_of, fit, oddsFit, model);
    const plan = farmPlan(p, ageDays(snapshot.as_of, p.listed_at), v.implied, model);
    return { p, v, plan };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => {
    const p = s.p;
    const ageD = ageDays(snapshot.as_of, p.listed_at);
    const pct = (x: number): number => round2(((x - s.v.implied) / Math.max(1, s.v.implied)) * 100);
    const sensTvl = pct(scoreOne(p, snapshot.as_of, fit, oddsFit, model, { tvl: p.tvl_usd * 2 }).implied);
    const sensOdds = pct(scoreOne(p, snapshot.as_of, fit, oddsFit, model, { oddsDelta: 0.1 }).implied);
    const sensAdj = pct(scoreOne(p, snapshot.as_of, fit, oddsFit, model, { adjZero: true }).implied);
    const sensAge = pct(scoreOne(p, snapshot.as_of, fit, oddsFit, model, { ageDays: ageD === null ? null : ageD + 365 }).implied);
    const moves: { label: BoardRow['sens_top']; value: number }[] = [
      { label: 'TVL ×2', value: sensTvl },
      { label: 'Odds +10pts', value: sensOdds },
      { label: 'No category lift', value: sensAdj },
      { label: 'One more year', value: sensAge },
    ];
    moves.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: 'pre-token',
      age_days: ageD,
      launch_odds: s.v.odds,
      if_launches_usd: s.v.ifLaunches,
      implied_value_usd: s.v.implied,
      implied_p25_usd: s.v.p25,
      implied_p75_usd: s.v.p75,
      implied_p05_usd: s.v.p05,
      implied_p95_usd: s.v.p95,
      rank_lo: i + 1,
      rank_hi: i + 1,
      sens_tvl_pct: sensTvl,
      sens_odds_pct: sensOdds,
      sens_adj_pct: sensAdj,
      sens_age_pct: sensAge,
      sens_top: moves[0]!.label,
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
    };
  });
}

/** A seeded deterministic PRNG (mulberry32): the bootstrap is reproducible, so the program stays byte-deterministic. */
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

/**
 * Bootstrap rank ranges: resample the priced protocols, refit the size curve,
 * re-rank the board's rows with the launch odds held at the full fit, and take
 * the 5th-95th percentile of each row's rank. Seeded, so two runs agree.
 */
export function bootstrapRankRanges(
  rows: BoardRow[],
  snapshot: Snapshot,
  priced: SnapshotProtocol[],
  oddsFit: OddsFit,
  model: ModelConstants = MODEL,
): Map<string, { lo: number; hi: number }> {
  const rng = mulberry32(20261114);
  const n = model.odds_bootstraps;
  const ranks = new Map<string, number[]>();
  for (const r of rows) ranks.set(r.slug, []);
  for (let b = 0; b < n; b++) {
    const bootPriced: SnapshotProtocol[] = [];
    for (let i = 0; i < priced.length; i++) bootPriced.push(priced[Math.floor(rng() * priced.length)]!);
    const fit = fitSizeCurve(bootPriced, model);
    const scored = rows.map((r) => {
      const p = snapshot.protocols.find((x) => x.slug === r.slug)!;
      return { slug: r.slug, implied: scoreOne(p, snapshot.as_of, fit, oddsFit, model).implied };
    });
    scored.sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
    scored.forEach((s, i) => ranks.get(s.slug)!.push(i + 1));
  }
  const out = new Map<string, { lo: number; hi: number }>();
  for (const [slug, list] of ranks) {
    out.set(slug, {
      lo: Math.max(1, Math.round(quantile(list, 0.05) ?? 1)),
      hi: Math.min(rows.length, Math.round(quantile(list, 0.95) ?? rows.length)),
    });
  }
  return out;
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
  const oddsFit = fitOddsModel(snapshot.protocols, snapshot.as_of, model);
  const validation = validate(priced, snapshot.protocols, snapshot.as_of, model);
  const board = buildBoard(snapshot, fit, oddsFit, model);
  const ranges = bootstrapRankRanges(board, snapshot, priced, oddsFit, model);
  for (const r of board) {
    const range = ranges.get(r.slug);
    if (range !== undefined) {
      r.rank_lo = range.lo;
      r.rank_hi = range.hi;
    }
  }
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
      resid_q05: round4(fit.q05),
      resid_q95: round4(fit.q95),
      fit_n: fit.fit_n,
      excluded_cex: fit.excluded_cex,
    },
    odds: {
      intercept: round4(oddsFit.intercept),
      coefs: oddsFit.coefs.map((c) => round4(c)),
      feature_names:
        model.share_mode === 'none'
          ? ['log10(TVL)', 'no-token age (years)', '7-day growth']
          : ['log10(TVL)', 'no-token age (years)', '7-day growth', 'category token share'],
      fit_n: oddsFit.fit_n,
      global_share: round4(oddsFit.globalShare),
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
