import { readFileSync, writeFileSync, mkdirSync, statSync, chmodSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

type Protocol = {
  id?: string | number; slug?: string; name?: string; symbol?: string;
  category?: string; chains?: string[]; chain?: string; chainTvls?: Record<string, number>;
  tvl?: number; mcap?: number; gecko_id?: string; cmcId?: string | number;
  listedAt?: number | string; description?: string;
};
type SnapshotProtocol = Protocol & {
  tvl_usd?: number; mcap_usd?: number | null; listed_at?: string | null;
};
type Count = { total: number; live: number };

const repo = fileURLToPath(new URL('.', import.meta.url));
const options = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) {
  const flag = process.argv[i];
  const value = process.argv[i + 1];
  if (!['--input', '--output'].includes(flag) || !value || value.startsWith('--')) {
    throw new Error('Usage: node main.ts [--input file-or-dir] [--output dir]');
  }
  options.set(flag, value);
}
const input = resolve(options.get('--input') ?? process.env.MAKEFUN_INPUT_DIR ?? (existsSync('/input/snapshot.json') ? '/input' : join(repo, 'input')));
const output = resolve(options.get('--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? (existsSync('/output') ? '/output' : join(repo, 'out')));
const snapshot = JSON.parse(readFileSync(statSync(input).isDirectory() ? join(input, 'snapshot.json') : input, 'utf8'));
const source: SnapshotProtocol[] = Array.isArray(snapshot) ? snapshot : snapshot.protocols ?? snapshot.data;
if (!Array.isArray(source)) throw new Error('Expected an array of protocols in snapshot.json');
const protocols = source.map((p): Protocol => ({
  ...p,
  tvl: p.tvl ?? p.tvl_usd,
  mcap: p.mcap ?? p.mcap_usd ?? undefined,
  listedAt: p.listedAt ?? p.listed_at ?? undefined
}));
const watchlist = new Set<string>(snapshot.watchlist ?? []);

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function tokenId(value: unknown) {
  return positive(value) || (typeof value === 'string' && !/^(?:-|0|null|undefined|n\/a)?$/i.test(value.trim()));
}
function directToken(p: Protocol) {
  return positive(p.mcap) || tokenId(p.gecko_id) || tokenId(p.cmcId);
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function symbol(p: Protocol) {
  return p.symbol?.trim().toUpperCase() ?? '';
}

const knownSymbols = new Set(protocols.filter(directToken).map(symbol).filter(tokenId));
function hasToken(p: Protocol) {
  return directToken(p) || !/^(?:[-—?]+|N\/?A|NONE|NULL|UNDEFINED|TBD|UNKNOWN|0)?$/.test(symbol(p));
}

const day = 86400000;
function date(value: unknown): number {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value))) {
    const n = Number(value);
    const ms = n < 1e12 ? n * 1000 : n;
    return ms > 0 && ms <= 8.64e15 ? ms : NaN;
  }
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? Date.parse(value) : NaN;
}
const dated = protocols.map(p => date(p.listedAt)).filter(Number.isFinite);
const reference = [snapshot.as_of, snapshot.asOf, snapshot.snapshotDate, snapshot.timestamp, snapshot.metadata?.asOf]
  .map(date).find(Number.isFinite) ?? (dated.length ? Math.max(...dated) : null);

function age(p: Protocol) {
  const listed = date(p.listedAt);
  return reference !== null && Number.isFinite(listed) && listed <= reference ? Math.floor((reference - listed) / day) : null;
}
function bucket(days: number) {
  return days < 90 ? '0–89d' : days < 365 ? '90–364d' : days < 730 ? '365–729d' : '730d+';
}
function category(p: Protocol) {
  return p.category?.trim() || 'Uncategorized';
}

const excluded = { exchange: 0, bridge: 0, wrappedOrStaked: 0, unusableTvl: 0 };
function isWrappedOrStakedReference(p: Protocol) {
  const kind = category(p);
  if (/^(?:stablecoin wrapper|wrapped (?:tokens?|assets?)|anchor btc|restaked btc)$/i.test(kind)) return true;
  const description = p.description ?? '';
  const name = p.name ?? '';
  if (/\bwrapped\s+(?:staked\s+)?[A-Z][A-Z0-9]{1,9}\b/i.test(name)
      && /\b(?:wrapper|wrapped asset|redeemable|underlying|representation)\b/i.test(description)) return true;
  if (!/^(?:liquid )?(?:re)?staking(?: pool)?$/i.test(kind)) return false;
  if (/\b(?:liquid staking (?:token|derivative)|tokenized representation|validator stake pools?)\b/i.test(description)) return true;
  const assets = [...name.matchAll(/\b[A-Z][A-Z0-9]{1,9}\b/g)].map(match => match[0]);
  if (assets.some(asset => knownSymbols.has(asset) && asset !== symbol(p))) return true;
  return (p.chains ?? []).some(chain => chain.length >= 3 && description.toLowerCase().includes(chain.toLowerCase()))
    && /\b(?:validator|non-custodial staking|native staking|staking rewards|staking derivative)\b/i.test(description);
}
function referenceExclusion(p: Protocol): keyof typeof excluded | null {
  const kind = category(p);
  if (/^(?:cex|dexs?|(?:centralized |decentralized )?exchanges?)$/i.test(kind)) return 'exchange';
  if (/\bbridges?\b/i.test(kind)) return 'bridge';
  if (isWrappedOrStakedReference(p)) return 'wrappedOrStaked';
  return positive(p.tvl) ? null : 'unusableTvl';
}

const eligible = protocols.filter(p => {
  const reason = referenceExclusion(p);
  if (reason) excluded[reason]++;
  return !reason;
});
const live = eligible.filter(hasToken);
const training = live.filter(p => positive(p.mcap)).map(p => ({
  x: Math.log(p.tvl!), y: Math.log(p.mcap!)
}));
const n = training.length;
const meanX = training.reduce((sum, p) => sum + p.x, 0) / n;
const meanY = training.reduce((sum, p) => sum + p.y, 0) / n;
const xx = training.reduce((sum, p) => sum + (p.x - meanX) ** 2, 0);
const yy = training.reduce((sum, p) => sum + (p.y - meanY) ** 2, 0);
if (!n) throw new Error('No eligible positive market caps to fit a valuation model');
const slope = xx > 0 ? training.reduce((sum, p) => sum + (p.x - meanX) * (p.y - meanY), 0) / xx : 0;
const intercept = meanY - slope * meanX;
const residuals = training.map(p => p.y - (intercept + slope * p.x));
const rSquared = yy > 0 ? 1 - residuals.reduce((sum, e) => sum + e ** 2, 0) / yy : null;
const heldOut = training.flatMap((p, i) => {
  const leverage = 1 / n + (xx > 0 ? (p.x - meanX) ** 2 / xx : 0);
  return leverage < 1 - 1e-12 ? [Math.abs(residuals[i] / (1 - leverage))] : [];
});
const meanError = heldOut.length ? heldOut.reduce((sum, e) => sum + e, 0) / heldOut.length : null;

const ageCounts = new Map<string, Count>();
const categoryCounts = new Map<string, Count>();
const cohorts = new Map<string, Map<string, Count>>();
const all = { total: 0, live: 0 };
function accumulate(map: Map<string, Count>, key: string, token: boolean) {
  const count = map.get(key) ?? { total: 0, live: 0 };
  count.total++;
  count.live += Number(token);
  map.set(key, count);
}
for (const p of eligible) {
  const days = age(p);
  if (days === null) continue;
  const kind = category(p);
  const band = bucket(days);
  const token = hasToken(p);
  const groups = cohorts.get(kind) ?? new Map<string, Count>();
  accumulate(groups, band, token);
  cohorts.set(kind, groups);
  accumulate(categoryCounts, kind, token);
  accumulate(ageCounts, band, token);
  all.total++;
  all.live += Number(token);
}

const empty = { total: 0, live: 0 };
const globalRate = all.total ? (all.live + 0.5) / (all.total + 1) : (live.length + 0.5) / (eligible.length + 1);
function odds(kind: string, days: number | null) {
  const band = days === null ? null : bucket(days);
  const cohort = (band && cohorts.get(kind)?.get(band)) || empty;
  const categoryPool = categoryCounts.get(kind) ?? empty;
  const agePool = (band && ageCounts.get(band)) || empty;
  const categoryRate = (categoryPool.live + 12 * globalRate) / (categoryPool.total + 12);
  const ageRate = (agePool.live + 12 * globalRate) / (agePool.total + 12);
  const prior = days === null ? categoryRate : (categoryRate + ageRate) / 2;
  return { rate: (cohort.live + 8 * prior) / (cohort.total + 8), band, cohort, prior };
}

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 });
function write(path: string, content: string | Uint8Array) {
  writeFileSync(path, content, { mode: 0o644 });
  chmodSync(path, 0o644);
}
function directory(path: string, normalizeExisting = false) {
  const created = mkdirSync(path, { recursive: true, mode: 0o755 });
  if (created || normalizeExisting) chmodSync(path, 0o755);
}

function chainList(p: Protocol) {
  const chains = [...new Set((p.chains ?? []).map(chain => chain.trim()).filter(Boolean))];
  if (!chains.length && p.chain && p.chain !== 'Multi-Chain') chains.push(p.chain);
  return chains.sort((a, b) => (p.chainTvls?.[b] ?? 0) - (p.chainTvls?.[a] ?? 0) || compare(a, b));
}

function usage(kind: string): [string, string] {
  if (/lending|collateral market/i.test(kind)) return ['Supply a small amount to a market you understand and test withdrawal without taking a loan.', 'Watch utilization, available exit liquidity, and collateral or oracle changes in the same market.'];
  if (/cdp|collateral management/i.test(kind)) return ['Review accepted collateral and liquidation thresholds. If the protocol requires minting debt, simulating the position is enough for an initial check.', 'Track debt ceilings, redemption rules and changes to collateral parameters.'];
  if (/vault|yield|farm|allocator|curator|basis/i.test(kind)) return ['Trace the vault’s allocation and withdrawal rules, then test a small deposit and redemption if the strategy fits.', 'Check withdrawal queues, strategy concentration and net yield after fees.'];
  if (/derivativ|perp|options|synthetic/i.test(kind)) return ['Inspect funding, margin and liquidation mechanics. Use a demo or testnet if offered before exposing capital.', 'Log funding and execution costs and check whether official eligibility counts the activity you tested.'];
  if (/liquidity|dex aggregator|trading|swap/i.test(kind)) return ['Compare a small quote with another venue and check price impact. Use a supported pool or route only if its terms fit.', 'Track slippage and fees. For LP positions, compare the result with holding the same assets.'];
  if (/staking/i.test(kind)) return ['Check the staking receipt, validator or operator, and unstaking delay. If appropriate, try the smallest supported stake.', 'Review slashing exposure and the actual redemption delay before adding capital.'];
  if (/stablecoin|payments/i.test(kind)) return ['Check issuance and redemption terms. Compare the smallest supported round trip with the quoted fees and exit liquidity.', 'Watch redemption availability, peg deviations and any changes to restrictions.'];
  if (/rwa|private investment/i.test(kind)) return ['Check access restrictions, custody and redemption windows. Use a read-only trial if direct participation is restricted.', 'Track settlement delays, liquidity and issuer disclosures before committing funds.'];
  if (/prediction|gaming|nft|sofi/i.test(kind)) return ['Start with the lowest-cost supported interaction and check settlement or transfer rules before paying.', 'Record settlement, fees and which activity the official documentation actually counts.'];
  return ['Identify the primary workflow in the official docs and test its smallest reversible action, or use the testnet if offered.', 'Review the protocol’s published exit or cancellation procedure and log the actual transaction fees.'];
}

function farmPlan(p: Protocol, kind: string, chains: string[], days: number | null, signal: string | null) {
  const name = p.name || 'This protocol';
  const first = chains[0];
  const chainTvl = first ? p.chainTvls?.[first] : undefined;
  const route = first ? `Start with ${first}${positive(chainTvl) ? ` (${dollars.format(chainTvl)} in reported chain TVL)` : ''}${chains[1] ? `; compare ${chains[1]} only if it supports the same workflow` : ''}.` : 'Confirm the active deployment in the official docs before connecting a wallet.';
  const [action, monitor] = usage(kind);
  return [
    `Verify the ${name} app and current ${kind} contracts against its official documentation. ${route}`,
    signal
      ? `The snapshot description mentions “${signal}.” Look for written eligibility, supported chains and whether the program is still active.`
      : `Check ${name}’s official announcements for points, quests or an eligibility checker. The snapshot description provides no explicit incentive hint.`,
    `For ${name}’s ${kind} workflow${first ? ` on ${first}` : ''}, test the core action. ${action}`,
    `Compare your potential exit with ${name}’s ${dollars.format(p.tvl!)} in total TVL. Check liquidity for the specific asset or market used in your test and record the exit quote.`,
    `Save the wallet address, chain and transaction ID from the ${name} test. Reconcile them with official activity records if available.`,
    `${days === null ? 'The snapshot has no usable listing date, so check the deployment history first.' : days < 90 ? `With ${days} days of observed listing history, check whether the deployment or terms changed before repeating the test.` : `Use ${days} days of listing history to locate migrations or previous incentive seasons that could affect the current deployment.`} ${monitor}`,
    `Revisit the ${name} position when published terms change. Exit if costs or withdrawal restrictions exceed your original limit, and review approvals afterward.`
  ];
}

function score(p: Protocol) {
  const kind = category(p);
  const days = age(p);
  const chains = chainList(p);
  const name = p.name?.trim() || `Protocol ${p.id ?? 'without a name'}`;
  const slug = p.slug;
  if (!slug || !positive(p.tvl)) throw new Error(`Cannot score ${name} without a snapshot slug and positive TVL`);
  const estimate = odds(kind, days);
  const impliedValue = Math.exp(intercept + slope * Math.log(p.tvl!));
  const signal = p.description?.match(/\b(?:points? (?:program(?:me)?|campaign|season|system|rewards?)|(?:earn|earning|rewarded with|collect) (?:[\w-]+ ){0,2}points|airdrops?|incentive campaign|reward campaign|quests?)\b/i)?.[0] ?? null;
  const expectedValue = impliedValue * estimate.rate;
  const plan = farmPlan(p, kind, chains, days, signal);
  const farmSteps = plan.map(step => step.trim().slice(0, 600).trimEnd().padEnd(20, '.'));
  return {
    name, slug, category: kind, chains, tvl: p.tvl, ageDays: days,
    impliedValue, launchOdds: estimate.rate, expectedValue,
    implied_value_usd: Math.max(1, Math.round(expectedValue)),
    farmPlan: plan, farm_steps: farmSteps,
    rationale: `${dollars.format(p.tvl!)} TVL implies ${dollars.format(impliedValue)}. ${kind}${estimate.band ? ` / ${estimate.band}, ${estimate.cohort.live} of ${estimate.cohort.total} with tokens` : ' portfolio, listing age unavailable'} → ${(estimate.rate * 100).toFixed(1)}% after smoothing.`,
    cohort: estimate.cohort, ageBucket: estimate.band, cohortPrior: estimate.prior, incentiveHint: signal
  };
}
// Candidate selection is independent of the unchanged regression and cohort samples.
function isLaunchCandidate(p: Protocol, raw: SnapshotProtocol) {
  const recordsToken = Object.hasOwn(raw, 'mcap_usd')
    ? raw.mcap_usd !== null || raw.gecko_id !== null || raw.symbol !== null
    : hasToken(p);
  const name = p.name?.trim() ?? '';
  return positive(p.tvl) && !recordsToken
    && !/^(?:Bridge|Canonical Bridge|Liquid Staking|Liquid Restaking|Restaked BTC|CEX)$/i.test(category(p))
    && !/\s+(?:v\d+(?:\.\d+)*|\d+(?:\.\d+)+)$/i.test(name)
    && !/\b(?:wrapped|staked|staking)\b/i.test(name)
    && !/^(?:Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i.test(name);
}

const board = protocols.filter((p, index) => isLaunchCandidate(p, source[index])).map(score)
  .sort((a, b) => b.expectedValue - a.expectedValue || compare(a.slug, b.slug))
  .map((p, index) => ({ rank: index + 1, ...p }));
const rankedSlugs = new Set(board.map(p => p.slug));
const missing = [...watchlist].filter(slug => !rankedSlugs.has(slug));
if (missing.length) throw new Error(`Missing snapshot watchlist slugs: ${missing.join(', ')}`);

const excludedCount = Object.values(excluded).reduce((sum, count) => sum + count, 0);
const model = {
  inputProtocolCount: protocols.length,
  counts: { liveToken: live.length, referenceExcluded: excludedCount, referenceExcludedByReason: excluded },
  regression: { intercept, slope, rSquared, trainingCount: n, logs: 'natural' },
  validation: {
    method: 'Analytic leave-one-out OLS on eligible positive market caps; evaluated in natural-log dollars.',
    heldOutCount: heldOut.length, logMae: meanError,
    geometricMeanAbsoluteErrorFactor: meanError === null ? null : Math.exp(meanError)
  },
  launchOdds: {
    method: 'Snapshot token prevalence among eligible dated protocols by category × listing-age band. Age bands of 0–89, 90–364, 365–729, and 730+ days. Combine each cohort with eight prior observations from the mean of category and age marginals. Each marginal is shrunk toward the overall dated rate with 12 prior observations. Missing age uses only the category marginal.',
    datedCount: all.total, datedLiveTokenCount: all.live, referenceDate: reference === null ? null : new Date(reference).toISOString()
  }
};
const radar = {
  rows: board,
  model,
  as_of: snapshot.as_of ?? model.launchOdds.referenceDate?.slice(0, 10) ?? null,
  floor_usd: snapshot.floor_usd ?? null,
  watchlist_size: watchlist.size
};

function copyAssets(name: string) {
  const from = join(repo, name);
  const to = join(output, name);
  if (resolve(from) === resolve(to)) return;
  directory(to, true);
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith('.')) {
      write(join(to, entry.name), readFileSync(join(from, entry.name)));
    }
  }
}

directory(output);
write(join(output, 'board.json'), JSON.stringify({ rows: board }) + '\n');
write(join(output, 'data.js'), `window.RADAR=${JSON.stringify(radar)};\n`);
copyAssets('dashboard');
copyAssets('screenshots');
write(join(output, 'dossier.json'), buildDossier(output, {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 }
}));
console.log(`Ranked ${board.length} of ${protocols.length} protocols with ${watchlist.size}/${watchlist.size} watchlist coverage (${live.length} live-token references, ${excludedCount} excluded from reference cohorts).`);
