import type { InstrumentType, ProductType, StrategyId } from '../shared/types.ts';
import { calculateIndianTransactionCosts, round2 } from './indiaMarket.ts';
import { fetchUpstoxHistoricalCandles, getUpstoxAccessToken } from './upstoxClient.ts';

export interface CandleTuple {
  minOfDay: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface EmpiricalBarSample {
  retPct: number;
  highUpPct: number;
  lowDownPct: number;
}

export interface HistoricalSession {
  date: string;
  orHigh: number;
  orLow: number;
  orMid: number;
  bars: CandleTuple[];
}

export interface TimeMachineProfile {
  symbol: string;
  istDateStr: string;
  bucketSamples: Map<number, EmpiricalBarSample[]>;
  allSamples: EmpiricalBarSample[];
  sessions: HistoricalSession[];
  fetchedAtMs: number;
}

export interface TimeMachineInput {
  symbol: string;
  strategyId: StrategyId;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  qty: number;
  productType: ProductType;
  instrumentType?: InstrumentType;
  istDateStr: string;
  istMinutesNow: number;
  squareoffMins?: number;
  dailyCandles?: Array<{ open: number; high: number; low: number; close: number }>;
}

export interface TimeMachineResult {
  checked: boolean;
  allowed: boolean;
  targetFirstPct: number;
  stopFirstPct: number;
  openAtClosePct: number;
  expectedGrossPnlInr: number;
  expectedNetPnlInr: number;
  roundTripFeesInr: number;
  histFired: number;
  histWins: number;
  histStops: number;
  summary: string;
  reason: string;
}

const MAX_CACHED_PROFILES = 15;
const NEGATIVE_COOLDOWN_MS = 5 * 60_000;
const VERDICT_CACHE_TTL_MS = 3 * 60_000;

const profileCache = new Map<string, TimeMachineProfile>();
const failedCooldownMs = new Map<string, number>();
const verdictCache = new Map<string, { expiresAtMs: number; result: TimeMachineResult }>();

function fnv1aSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseIstDateAndMinute(tsIso: string): { date: string; minOfDay: number } | null {
  const ms = Date.parse(tsIso);
  if (!Number.isFinite(ms)) return null;
  const ist = new Date(ms + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  const minOfDay = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return { date: `${y}-${m}-${d}`, minOfDay };
}

function bucketIndexForMinute(minOfDay: number): number {
  return Math.max(0, Math.min(11, Math.floor((minOfDay - 555) / 30)));
}

export function buildProfileFromCandles(
  symbol: string,
  istDateStr: string,
  rawCandles: Array<[string, number, number, number, number, number, number]>
): TimeMachineProfile {
  const byDate = new Map<string, CandleTuple[]>();

  for (const row of rawCandles) {
    const parsed = parseIstDateAndMinute(String(row[0]));
    if (!parsed) continue;
    if (parsed.date >= istDateStr) continue;
    if (parsed.minOfDay < 555 || parsed.minOfDay > 925) continue;

    const o = Number(row[1]);
    const h = Number(row[2]);
    const l = Number(row[3]);
    const c = Number(row[4]);
    if (o <= 0 || h <= 0 || l <= 0 || c <= 0) continue;

    const list = byDate.get(parsed.date) ?? [];
    list.push({ minOfDay: parsed.minOfDay, o, h, l, c });
    byDate.set(parsed.date, list);
  }

  const bucketSamples = new Map<number, EmpiricalBarSample[]>();
  const allSamples: EmpiricalBarSample[] = [];
  const sessions: HistoricalSession[] = [];

  for (const [date, bars] of byDate.entries()) {
    bars.sort((a, b) => a.minOfDay - b.minOfDay);
    const deduped: CandleTuple[] = [];
    for (const b of bars) {
      if (deduped.length === 0 || deduped[deduped.length - 1].minOfDay !== b.minOfDay) {
        deduped.push(b);
      }
    }
    if (deduped.length < 15) continue;

    let orHigh = 0;
    let orLow = Number.MAX_SAFE_INTEGER;
    let orCount = 0;
    for (const b of deduped) {
      if (b.minOfDay >= 555 && b.minOfDay < 570) {
        orHigh = Math.max(orHigh, b.h);
        orLow = Math.min(orLow, b.l);
        orCount++;
      }
      if (b.minOfDay <= 900) {
        const retPct = (b.c - b.o) / b.o;
        const highUpPct = Math.max(0, (b.h - b.o) / b.o);
        const lowDownPct = Math.max(0, (b.o - b.l) / b.o);
        const sample: EmpiricalBarSample = { retPct, highUpPct, lowDownPct };
        allSamples.push(sample);
        const bucket = bucketIndexForMinute(b.minOfDay);
        const arr = bucketSamples.get(bucket) ?? [];
        arr.push(sample);
        bucketSamples.set(bucket, arr);
      }
    }

    sessions.push({
      date,
      orHigh: orCount > 0 ? orHigh : 0,
      orLow: orCount > 0 && orLow < Number.MAX_SAFE_INTEGER ? orLow : 0,
      orMid: orCount > 0 && orLow < Number.MAX_SAFE_INTEGER ? (orHigh + orLow) / 2 : 0,
      bars: deduped.filter((b) => b.minOfDay <= 905),
    });
  }

  sessions.sort((a, b) => a.date.localeCompare(b.date));

  return {
    symbol,
    istDateStr,
    bucketSamples,
    allSamples,
    sessions,
    fetchedAtMs: Date.now(),
  };
}

async function getOrFetchSymbolProfile(
  symbol: string,
  istDateStr: string
): Promise<TimeMachineProfile | null> {
  const cacheKey = `${symbol}|${istDateStr}`;
  const cached = profileCache.get(cacheKey);
  if (cached) {
    profileCache.delete(cacheKey);
    profileCache.set(cacheKey, cached);
    return cached;
  }

  const blockedUntil = failedCooldownMs.get(symbol) ?? 0;
  if (Date.now() < blockedUntil || !getUpstoxAccessToken()) {
    return null;
  }

  try {
    const endDt = new Date(`${istDateStr}T00:00:00Z`);
    const fmt = (dt: Date) => dt.toISOString().slice(0, 10);

    const to1 = new Date(endDt.getTime() - 1 * 86_400_000);
    const from1 = new Date(endDt.getTime() - 30 * 86_400_000);
    const to2 = new Date(endDt.getTime() - 31 * 86_400_000);
    const from2 = new Date(endDt.getTime() - 60 * 86_400_000);

    const [recentRes, olderRes] = await Promise.all([
      fetchUpstoxHistoricalCandles(symbol, 'minutes', 5, fmt(from1), fmt(to1)),
      fetchUpstoxHistoricalCandles(symbol, 'minutes', 5, fmt(from2), fmt(to2)),
    ]);

    const combined = [
      ...(olderRes.ok ? olderRes.candles : []),
      ...(recentRes.ok ? recentRes.candles : []),
    ];

    if (combined.length < 150) {
      failedCooldownMs.set(symbol, Date.now() + NEGATIVE_COOLDOWN_MS);
      return null;
    }

    const profile = buildProfileFromCandles(symbol, istDateStr, combined);
    if (profile.sessions.length < 8 || profile.allSamples.length < 100) {
      failedCooldownMs.set(symbol, Date.now() + NEGATIVE_COOLDOWN_MS);
      return null;
    }

    if (profileCache.size >= MAX_CACHED_PROFILES) {
      const oldestKey = profileCache.keys().next().value;
      if (oldestKey) profileCache.delete(oldestKey);
    }
    profileCache.set(cacheKey, profile);
    return profile;
  } catch {
    failedCooldownMs.set(symbol, Date.now() + NEGATIVE_COOLDOWN_MS);
    return null;
  }
}

function evaluateMultiDaySwingGate(input: TimeMachineInput): TimeMachineResult {
  const {
    symbol,
    strategyId,
    entryPrice,
    stopLoss,
    takeProfit,
    qty,
    productType,
    instrumentType = 'EQUITY',
    istDateStr,
    dailyCandles = [],
  } = input;

  const entryChg = calculateIndianTransactionCosts(
    entryPrice,
    qty,
    'BUY',
    productType,
    instrumentType
  ).totalChargesInr;
  const exitChg = calculateIndianTransactionCosts(
    entryPrice,
    qty,
    'SELL',
    productType,
    instrumentType
  ).totalChargesInr;
  const roundTripFeesInr = round2(entryChg + exitChg);

  if (dailyCandles.length < 40) {
    return {
      checked: false,
      allowed: true,
      targetFirstPct: 0,
      stopFirstPct: 0,
      openAtClosePct: 0,
      expectedGrossPnlInr: 0,
      expectedNetPnlInr: 0,
      roundTripFeesInr,
      histFired: 0,
      histWins: 0,
      histStops: 0,
      summary: 'Swing TM bypassed (<40 daily bars)',
      reason: `Swing Time Machine bypassed for ${symbol}: awaiting more daily history.`,
    };
  }

  const stopDistPct = Math.max(0.02, (entryPrice - stopLoss) / entryPrice);
  const targetDistPct = Math.max(0.06, (takeProfit - entryPrice) / entryPrice);

  // Replay historical 25-day forward swing windows on real trailing 1Y daily bars
  let histFired = 0;
  let histWins = 0;
  let histStops = 0;
  let histRetSum = 0;

  for (let i = 20; i < dailyCandles.length - 25; i++) {
    const prev20High = Math.max(...dailyCandles.slice(i - 20, i).map((c) => c.high));
    const cur = dailyCandles[i];
    const ma20 = dailyCandles.slice(i - 20, i).reduce((a, c) => a + c.close, 0) / 20;
    const isSetup =
      strategyId === 'SWING_BREAKOUT'
        ? cur.close >= prev20High * 0.995
        : cur.close > ma20 * 0.975 && cur.close <= ma20 * 1.03;
    if (!isSetup) continue;

    histFired++;
    const ePx = cur.close;
    const slPx = ePx * (1 - stopDistPct);
    const tpPx = ePx * (1 + targetDistPct);
    let ret = (dailyCandles[Math.min(dailyCandles.length - 1, i + 25)].close - ePx) / ePx;
    for (let j = i + 1; j <= Math.min(dailyCandles.length - 1, i + 25); j++) {
      const b = dailyCandles[j];
      if (b.low <= slPx) {
        ret = -stopDistPct;
        histStops++;
        break;
      }
      if (b.high >= tpPx) {
        ret = targetDistPct;
        histWins++;
        break;
      }
    }
    if (ret > 0 && ret < targetDistPct - 0.001) histWins++;
    histRetSum += ret;
  }

  const dailySamples: EmpiricalBarSample[] = [];
  for (let i = 1; i < dailyCandles.length; i++) {
    const prevClose = dailyCandles[i - 1].close;
    const b = dailyCandles[i];
    if (prevClose <= 0) continue;
    dailySamples.push({
      retPct: (b.close - prevClose) / prevClose,
      highUpPct: Math.max(0, (b.high - prevClose) / prevClose),
      lowDownPct: Math.max(0, (prevClose - b.low) / prevClose),
    });
  }

  const ITERATIONS = 1500;
  const HORIZON_DAYS = 25;
  const rng = mulberry32(fnv1aSeed(`${istDateStr}|SWING|${symbol}|${strategyId}`));
  const meanDailyRet =
    dailySamples.reduce((a, s) => a + s.retPct, 0) / Math.max(1, dailySamples.length);

  let targetFirst = 0;
  let stopFirst = 0;
  let openAtEnd = 0;
  let simRetSum = 0;

  for (let iter = 0; iter < ITERATIONS; iter++) {
    let price = 1.0;
    let settled = false;
    for (let d = 0; d < HORIZON_DAYS; d++) {
      const s = dailySamples[Math.floor(rng() * dailySamples.length)];
      const lowPx = price * (1 - s.lowDownPct);
      const highPx = price * (1 + s.highUpPct);
      if (lowPx <= 1 - stopDistPct) {
        stopFirst++;
        simRetSum -= stopDistPct;
        settled = true;
        break;
      }
      if (highPx >= 1 + targetDistPct) {
        targetFirst++;
        simRetSum += targetDistPct;
        settled = true;
        break;
      }
      // Neutralize severe trailing bear drift slightly while keeping volatility real
      const driftAdj = s.retPct - Math.min(0, meanDailyRet * 0.5);
      price = price * (1 + driftAdj);
    }
    if (!settled) {
      openAtEnd++;
      simRetSum += price - 1.0;
    }
  }

  const expectedGrossPnlInr = round2((simRetSum / ITERATIONS) * entryPrice * qty);
  const expectedNetPnlInr = round2(expectedGrossPnlInr - roundTripFeesInr);
  const targetFirstPct = round2((targetFirst / ITERATIONS) * 100);
  const stopFirstPct = round2((stopFirst / ITERATIONS) * 100);
  const openAtClosePct = round2((openAtEnd / ITERATIONS) * 100);
  const histMeanRet = histFired > 0 ? histRetSum / histFired : 0;

  const allowed =
    expectedNetPnlInr > 0 || (histFired >= 3 && histMeanRet * entryPrice * qty > roundTripFeesInr * 2);

  const summary = `Swing TM 1500x (25d): Tgt ${targetFirstPct.toFixed(1)}% / Stop ${stopFirstPct.toFixed(1)}% | E[Net] ${expectedNetPnlInr >= 0 ? '+' : ''}₹${expectedNetPnlInr.toFixed(0)} | Hist ${histWins}/${histFired}`;
  const reason = allowed
    ? `${symbol} cleared 25-day Swing Time Machine (${summary}).`
    : `Swing Time Machine blocked ${symbol}: negative E[Net]=₹${expectedNetPnlInr.toFixed(0)} (${summary}).`;

  return {
    checked: true,
    allowed,
    targetFirstPct,
    stopFirstPct,
    openAtClosePct,
    expectedGrossPnlInr,
    expectedNetPnlInr,
    roundTripFeesInr,
    histFired,
    histWins,
    histStops,
    summary,
    reason,
  };
}

export function evaluateTimeMachineProfile(
  profile: TimeMachineProfile,
  input: TimeMachineInput
): TimeMachineResult {
  const {
    symbol,
    strategyId,
    entryPrice,
    stopLoss,
    takeProfit,
    qty,
    productType,
    instrumentType = 'EQUITY',
    istDateStr,
    istMinutesNow,
    squareoffMins = 900,
  } = input;

  const entryChg = calculateIndianTransactionCosts(
    entryPrice,
    qty,
    'BUY',
    productType,
    instrumentType
  ).totalChargesInr;
  const exitChg = calculateIndianTransactionCosts(
    entryPrice,
    qty,
    'SELL',
    productType,
    instrumentType
  ).totalChargesInr;
  const roundTripFeesInr = round2(entryChg + exitChg);

  const stopDistPct = Math.max(0.002, (entryPrice - stopLoss) / entryPrice);
  const targetDistPct = Math.max(0.004, (takeProfit - entryPrice) / entryPrice);
  const rrRatio = targetDistPct / stopDistPct;
  const remainingBars = Math.max(1, Math.min(69, Math.floor((squareoffMins - istMinutesNow) / 5)));

  let histFired = 0;
  let histWins = 0;
  let histStops = 0;
  let histRetSum = 0;

  for (const sess of profile.sessions) {
    let triggerIdx = -1;
    let histEntry = 0;
    let histStop = 0;
    let histTarget = 0;
    const sessOpen = sess.bars[0]?.o ?? 0;

    if (strategyId === 'ORB_VWAP') {
      if (sess.orHigh <= 0 || sess.orMid <= 0) continue;
      for (let idx = 0; idx < sess.bars.length; idx++) {
        const b = sess.bars[idx];
        if (b.minOfDay >= 570 && b.minOfDay <= 855 && b.c > sess.orHigh * 1.0002) {
          triggerIdx = idx;
          histEntry = b.c;
          const rawStopPct = Math.min(
            stopDistPct * 1.35,
            Math.max(stopDistPct * 0.65, (histEntry - sess.orMid) / histEntry)
          );
          histStop = histEntry * (1 - rawStopPct);
          histTarget = histEntry * (1 + rawStopPct * rrRatio);
          break;
        }
      }
    } else if (sessOpen > 0) {
      for (let idx = 3; idx < sess.bars.length; idx++) {
        const b = sess.bars[idx];
        if (b.minOfDay >= 570 && b.minOfDay <= 855 && b.c <= sessOpen * 0.995) {
          triggerIdx = idx;
          histEntry = b.c;
          histStop = histEntry * (1 - stopDistPct);
          histTarget = histEntry * (1 + targetDistPct);
          break;
        }
      }
    }

    if (triggerIdx === -1 || histEntry <= 0) continue;
    histFired++;

    let exitRet = (sess.bars[sess.bars.length - 1].c - histEntry) / histEntry;
    let closedByLevel = false;
    for (let j = triggerIdx + 1; j < sess.bars.length; j++) {
      const b = sess.bars[j];
      if (b.l <= histStop) {
        exitRet = (histStop - histEntry) / histEntry;
        histStops++;
        closedByLevel = true;
        break;
      }
      if (b.h >= histTarget) {
        exitRet = (histTarget - histEntry) / histEntry;
        histWins++;
        closedByLevel = true;
        break;
      }
    }
    if (!closedByLevel && exitRet > 0.0005) {
      histWins++;
    } else if (!closedByLevel && exitRet < -0.0005) {
      histStops++;
    }
    histRetSum += exitRet;
  }

  const histMeanRet = histFired > 0 ? histRetSum / histFired : 0;
  const histExpectedNetInr = round2(histMeanRet * entryPrice * qty - roundTripFeesInr);
  const histWinRate = histFired > 0 ? histWins / histFired : 0;

  const ITERATIONS = 2000;
  const bucketBar = Math.floor(istMinutesNow / 5);
  const rng = mulberry32(fnv1aSeed(`${istDateStr}|${symbol}|${strategyId}|${bucketBar}`));
  const macroMeanBarRet =
    profile.allSamples.length > 0
      ? profile.allSamples.reduce((a, s) => a + s.retPct, 0) / profile.allSamples.length
      : 0;
  const conditionalBarEdge =
    histFired >= 4
      ? Math.max(-0.00015, Math.min(0.00022, histMeanRet / Math.max(8, remainingBars)))
      : 0.00005;

  const stopNorm = 1 - stopDistPct;
  const targetNorm = 1 + targetDistPct;

  let targetFirstCount = 0;
  let stopFirstCount = 0;
  let openAtCloseCount = 0;
  let simReturnSum = 0;

  for (let i = 0; i < ITERATIONS; i++) {
    let price = 1.0;
    let settled = false;

    for (let step = 0; step < remainingBars; step++) {
      const simMin = istMinutesNow + step * 5;
      const bucket = bucketIndexForMinute(simMin);
      const pool = profile.bucketSamples.get(bucket);
      const samples = pool && pool.length >= 12 ? pool : profile.allSamples;
      const sample = samples[Math.floor(rng() * samples.length)];

      const adjRet = sample.retPct - macroMeanBarRet + conditionalBarEdge;
      const barLow = price * (1 - Math.max(0.0002, sample.lowDownPct - Math.min(0, macroMeanBarRet)));
      const barHigh = price * (1 + Math.max(0.0002, sample.highUpPct + Math.max(0, conditionalBarEdge)));

      if (barLow <= stopNorm) {
        stopFirstCount++;
        simReturnSum -= stopDistPct;
        settled = true;
        break;
      }
      if (barHigh >= targetNorm) {
        targetFirstCount++;
        simReturnSum += targetDistPct;
        settled = true;
        break;
      }

      price = price * (1 + adjRet);
    }

    if (!settled) {
      openAtCloseCount++;
      simReturnSum += price - 1.0;
    }
  }

  const meanSimRet = simReturnSum / ITERATIONS;
  const expectedGrossPnlInr = round2(meanSimRet * entryPrice * qty);
  const expectedNetPnlInr = round2(expectedGrossPnlInr - roundTripFeesInr);

  const targetFirstPct = round2((targetFirstCount / ITERATIONS) * 100);
  const stopFirstPct = round2((stopFirstCount / ITERATIONS) * 100);
  const openAtClosePct = round2((openAtCloseCount / ITERATIONS) * 100);

  let allowed = true;
  let reason = '';

  if (expectedNetPnlInr <= 0 && !(histFired >= 5 && histExpectedNetInr > roundTripFeesInr)) {
    allowed = false;
    reason = `Time Machine blocked ${symbol} (${strategyId}): 2,000 replays yield negative E[Net]=${expectedNetPnlInr.toFixed(1)} INR after ₹${roundTripFeesInr.toFixed(1)} Upstox fees (Tgt ${targetFirstPct}% vs Stop ${stopFirstPct}%, Hist ${histWins}/${histFired}).`;
  } else if (histFired >= 6 && histExpectedNetInr <= -roundTripFeesInr && histWinRate < 0.32) {
    allowed = false;
    reason = `Time Machine blocked ${symbol}: weak historical setup (${histWins}/${histFired} wins, Hist E[Net] ₹${histExpectedNetInr.toFixed(0)} after fees).`;
  } else if (remainingBars < 4 && targetFirstPct < 15) {
    allowed = false;
    reason = `Time Machine blocked ${symbol}: insufficient runway before 15:00 IST (${remainingBars * 5}m left, Tgt ${targetFirstPct}%).`;
  }

  const summary = `TM 2000x: Tgt ${targetFirstPct.toFixed(1)}% / Stop ${stopFirstPct.toFixed(1)}% / EOD ${openAtClosePct.toFixed(1)}% | E[Net] ${expectedNetPnlInr >= 0 ? '+' : ''}₹${expectedNetPnlInr.toFixed(0)} | Hist ${histWins}/${histFired}`;

  if (allowed) {
    reason = `${symbol} cleared Time Machine Odds Gate (${summary}).`;
  }

  return {
    checked: true,
    allowed,
    targetFirstPct,
    stopFirstPct,
    openAtClosePct,
    expectedGrossPnlInr,
    expectedNetPnlInr,
    roundTripFeesInr,
    histFired,
    histWins,
    histStops,
    summary,
    reason,
  };
}

export async function runTimeMachineGate(input: TimeMachineInput): Promise<TimeMachineResult> {
  if (
    input.strategyId === 'SWING_BREAKOUT' ||
    input.strategyId === 'SWING_PULLBACK' ||
    input.productType === 'CNC'
  ) {
    return evaluateMultiDaySwingGate(input);
  }

  const bucketBar = Math.floor(input.istMinutesNow / 5);
  const verdictKey = `${input.symbol}|${input.strategyId}|${input.istDateStr}|${bucketBar}|${input.qty}`;
  const cachedVerdict = verdictCache.get(verdictKey);
  if (cachedVerdict && Date.now() < cachedVerdict.expiresAtMs) {
    return cachedVerdict.result;
  }

  const profile = await getOrFetchSymbolProfile(input.symbol, input.istDateStr);
  if (!profile) {
    return {
      checked: false,
      allowed: true,
      targetFirstPct: 0,
      stopFirstPct: 0,
      openAtClosePct: 0,
      expectedGrossPnlInr: 0,
      expectedNetPnlInr: 0,
      roundTripFeesInr: 0,
      histFired: 0,
      histWins: 0,
      histStops: 0,
      summary: 'TM unavailable (insufficient 5m history)',
      reason: `Time Machine bypassed for ${input.symbol}: <8 days of 5-min history available yet.`,
    };
  }

  const result = evaluateTimeMachineProfile(profile, input);

  if (verdictCache.size > 60) {
    verdictCache.clear();
  }
  verdictCache.set(verdictKey, {
    expiresAtMs: Date.now() + VERDICT_CACHE_TTL_MS,
    result,
  });
  return result;
}
