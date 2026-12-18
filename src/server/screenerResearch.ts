import fs from 'node:fs';
import path from 'node:path';
import type { SectorName } from '../shared/types.ts';
import { SWING_UNIVERSE } from './swingUniverse.ts';
import { fetchUpstoxHistoricalCandles, getUpstoxAccessToken } from './upstoxClient.ts';

/**
 * Institutional Equity Research & Screener.in Fundamental Engine
 * Combines live Screener.in financials (P&L, OPM, CFO vs PAT, Debt, Shareholding, Valuation)
 * with 1-Year Daily Technical Structure (Accumulation / Markup / Distribution / Markdown)
 * and optional Gemini 20-Year Analyst Prompt evaluation.
 */

export type TrendPhase = 'MARKUP' | 'ACCUMULATION' | 'DISTRIBUTION' | 'MARKDOWN';

export interface DailyCandle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ScreenerFundamentalSnapshot {
  symbol: string;
  sourceUrl: string;
  fetchedAt: string;
  isFinancialSector: boolean;
  marketCapCr: number;
  currentPrice: number;
  high52w: number;
  low52w: number;
  pe: number;
  bookValue: number;
  dividendYieldPct: number;
  rocePct: number;
  roePct: number;
  salesGrowth3yPct: number;
  salesGrowthTtmPct: number;
  profitGrowth3yPct: number;
  profitGrowthTtmPct: number;
  latestQuarterYoYSalesPct: number | null;
  latestOpmPct: number | null;
  prevOpmPct: number | null;
  cfo3yTotalCr: number | null;
  pat3yTotalCr: number | null;
  cfoToPatRatio: number | null;
  debtToEquity: number | null;
  promoterPct: number | null;
  promoterDelta4q: number | null;
  fiiPct: number | null;
  diiPct: number | null;
  instDelta4q: number | null;
}

export interface TechnicalStructureSnapshot {
  ltp: number;
  ema20: number;
  sma50: number;
  sma200: number;
  dailyAtr14: number;
  dailyAtrPct: number;
  rsi14: number;
  high20d: number;
  low20d: number;
  high55d: number;
  avgVol20d: number;
  latestVolRatio: number;
  distFrom52wHighPct: number;
  phase: TrendPhase;
  swingSetup: 'SWING_BREAKOUT' | 'SWING_PULLBACK' | null;
  supportLevel: number;
  resistanceLevel: number;
}

export interface InstitutionalDossier {
  symbol: string;
  sector: SectorName;
  convictionScore: number; // 0 to 10
  verdict: 'BUY' | 'HOLD' | 'AVOID';
  fundamentalsScore: number;
  managementScore: number;
  valuationScore: number;
  technicalScore: number;
  redFlags: string[];
  bullPoints: string[];
  riskFactors: [string, string, string];
  interestingPriceInr: number;
  summaryLine: string;
  fundamentals: ScreenerFundamentalSnapshot;
  technicals: TechnicalStructureSnapshot | null;
  scoredAt: string;
  usedGemini: boolean;
}

const CACHE_FILE = path.resolve(process.cwd(), 'data', 'screener-cache.json');
const FUNDAMENTAL_TTL_MS = 24 * 60 * 60 * 1000;
const DAILY_CANDLE_TTL_MS = 4 * 60 * 60 * 1000;

const fundamentalCache = new Map<string, ScreenerFundamentalSnapshot>();
const dailyCandleCache = new Map<string, { fetchedAtMs: number; candles: DailyCandle[] }>();
const dossierCache = new Map<string, InstitutionalDossier>();
let cacheLoaded = false;

function ensureCacheLoaded(): void {
  if (cacheLoaded) return;
  cacheLoaded = true;
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8')) as Record<
        string,
        ScreenerFundamentalSnapshot
      >;
      const now = Date.now();
      for (const [sym, snap] of Object.entries(parsed || {})) {
        if (snap?.fetchedAt && now - new Date(snap.fetchedAt).getTime() < FUNDAMENTAL_TTL_MS * 3) {
          fundamentalCache.set(sym.toUpperCase(), snap);
        }
      }
    }
  } catch {
    // Non-fatal
  }
}

function saveFundamentalCache(): void {
  try {
    const dir = path.dirname(CACHE_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const obj: Record<string, ScreenerFundamentalSnapshot> = {};
    for (const [sym, snap] of fundamentalCache.entries()) {
      obj[sym] = snap;
    }
    fs.writeFileSync(CACHE_FILE, JSON.stringify(obj), 'utf-8');
  } catch {
    // Non-fatal
  }
}

function stripTags(html: string): string {
  return html
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNum(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[,%\s₹+]/g, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === '—') return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function extractSectionRows(html: string, sectionId: string): Map<string, number[]> {
  const result = new Map<string, number[]>();
  const secMatch = html.match(new RegExp(`id="${sectionId}"([\\s\\S]*?)</section>`, 'i'));
  if (!secMatch) return result;
  const rowMatches = secMatch[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rm of rowMatches) {
    const tds = Array.from(rm[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)).map((m) =>
      stripTags(m[1])
    );
    if (tds.length < 2) continue;
    const label = tds[0].replace(/\s*\+\s*$/, '').trim().toLowerCase();
    const nums = tds.slice(1).map((v) => parseNum(v));
    if (label) {
      result.set(label, nums);
    }
  }
  return result;
}

function findRowValues(rows: Map<string, number[]>, keywords: string[]): number[] | null {
  for (const [k, vals] of rows.entries()) {
    if (keywords.some((kw) => k.includes(kw))) {
      return vals;
    }
  }
  return null;
}

export async function fetchScreenerFundamentals(
  symbol: string,
  forceRefresh = false
): Promise<ScreenerFundamentalSnapshot | null> {
  ensureCacheLoaded();
  const upper = symbol.toUpperCase();
  const cached = fundamentalCache.get(upper);
  if (
    !forceRefresh &&
    cached &&
    Date.now() - new Date(cached.fetchedAt).getTime() < FUNDAMENTAL_TTL_MS
  ) {
    return cached;
  }

  const urls = [
    `https://www.screener.in/company/${encodeURIComponent(upper)}/consolidated/`,
    `https://www.screener.in/company/${encodeURIComponent(upper)}/`,
  ];

  let html = '';
  let usedUrl = urls[0];
  for (const url of urls) {
    try {
      const resp = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36',
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: AbortSignal.timeout(9000),
      });
      if (!resp.ok) continue;
      const text = await resp.text();
      if (text.includes('Stock P/E') || text.includes('Market Cap')) {
        // If consolidated table has empty numbers, fall back to standalone
        const hasSales = /Compounded Sales Growth[\s\S]{0,600}TTM:[\s\S]{0,100}[0-9]/i.test(text);
        html = text;
        usedUrl = url;
        if (hasSales || url === urls[1]) break;
      }
    } catch {
      // Try fallback URL
    }
  }

  if (!html) {
    return cached ?? null;
  }

  // Parse top key ratios
  const ratioMap = new Map<string, number>();
  const ratioMatches = html.matchAll(
    /<li[^>]*>\s*<span class="name">\s*([\s\S]*?)\s*<\/span>[\s\S]*?<span class="number">\s*([0-9.,\-]+)\s*<\/span>/gi
  );
  for (const m of ratioMatches) {
    const key = stripTags(m[1]).toLowerCase();
    const val = parseNum(m[2]);
    if (key) ratioMap.set(key, val);
  }

  let high52w = ratioMap.get('high / low') || 0;
  let low52w = 0;
  const hlMatch = html.match(
    /High\s*\/\s*Low[\s\S]*?<span class="number">([0-9.,\-]+)<\/span>\s*\/\s*<span class="number">([0-9.,\-]+)<\/span>/i
  );
  if (hlMatch) {
    high52w = parseNum(hlMatch[1]);
    low52w = parseNum(hlMatch[2]);
  }

  // Parse compounded growth tables
  let sales3y = 0;
  let salesTtm = 0;
  let profit3y = 0;
  let profitTtm = 0;
  const rangeTables = html.matchAll(/<table class="ranges-table">([\s\S]*?)<\/table>/gi);
  for (const tbl of rangeTables) {
    const titleMatch = tbl[1].match(/<th[^>]*>([\s\S]*?)<\/th>/i);
    const title = titleMatch ? stripTags(titleMatch[1]).toLowerCase() : '';
    const pairs = Array.from(
      tbl[1].matchAll(/<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>/gi)
    ).map((r) => [stripTags(r[1]).toLowerCase(), parseNum(stripTags(r[2]))] as const);
    if (title.includes('sales growth')) {
      for (const [k, v] of pairs) {
        if (k.includes('3 year')) sales3y = v;
        if (k.includes('ttm')) salesTtm = v;
      }
    } else if (title.includes('profit growth')) {
      for (const [k, v] of pairs) {
        if (k.includes('3 year')) profit3y = v;
        if (k.includes('ttm')) profitTtm = v;
      }
    }
  }

  const quarters = extractSectionRows(html, 'quarters');
  const profitLoss = extractSectionRows(html, 'profit-loss');
  const balanceSheet = extractSectionRows(html, 'balance-sheet');
  const cashFlow = extractSectionRows(html, 'cash-flow');
  const shareholding = extractSectionRows(html, 'shareholding');

  const isFinancialSector =
    quarters.has('interest') ||
    quarters.has('financing margin %') ||
    ['Banking', 'Financials'].includes(
      SWING_UNIVERSE.find((u) => u.symbol === upper)?.sector || ''
    );

  const yoySalesRow = findRowValues(quarters, ['yoy sales growth', 'yoy revenue growth']);
  const latestQuarterYoYSalesPct =
    yoySalesRow && yoySalesRow.length > 0 ? yoySalesRow[yoySalesRow.length - 1] : null;

  const opmRow = findRowValues(quarters, ['opm %', 'financing margin %']);
  const latestOpmPct = opmRow && opmRow.length >= 1 ? opmRow[opmRow.length - 1] : null;
  const prevOpmPct = opmRow && opmRow.length >= 5 ? opmRow[opmRow.length - 5] : null;

  const cfoRow = findRowValues(cashFlow, ['cash from operating activity']);
  const patRow = findRowValues(profitLoss, ['net profit']);
  let cfo3yTotalCr: number | null = null;
  let pat3yTotalCr: number | null = null;
  let cfoToPatRatio: number | null = null;
  if (cfoRow && patRow && cfoRow.length >= 3 && patRow.length >= 3) {
    // Annual tables may include trailing TTM column on P&L; align last 3 completed years conservatively
    const cfoLast3 = cfoRow.slice(-3);
    const patSlice = patRow.slice(-4, -1).length === 3 ? patRow.slice(-4, -1) : patRow.slice(-3);
    cfo3yTotalCr = cfoLast3.reduce((a, b) => a + b, 0);
    pat3yTotalCr = patSlice.reduce((a, b) => a + b, 0);
    if (pat3yTotalCr > 0) {
      cfoToPatRatio = Math.round((cfo3yTotalCr / pat3yTotalCr) * 100) / 100;
    }
  }

  let debtToEquity: number | null = null;
  const borrowRow = findRowValues(balanceSheet, ['borrowings']);
  const eqCapRow = findRowValues(balanceSheet, ['equity capital']);
  const resRow = findRowValues(balanceSheet, ['reserves']);
  if (borrowRow && resRow && borrowRow.length > 0 && resRow.length > 0) {
    const debt = borrowRow[borrowRow.length - 1];
    const eq = (eqCapRow?.[eqCapRow.length - 1] || 0) + resRow[resRow.length - 1];
    if (eq > 0) {
      debtToEquity = Math.round((debt / eq) * 100) / 100;
    }
  }

  const promRow = findRowValues(shareholding, ['promoters']);
  const fiiRow = findRowValues(shareholding, ['fiis']);
  const diiRow = findRowValues(shareholding, ['diis']);

  const promoterPct = promRow && promRow.length > 0 ? promRow[promRow.length - 1] : null;
  const promoterDelta4q =
    promRow && promRow.length >= 4
      ? Math.round((promRow[promRow.length - 1] - promRow[promRow.length - 4]) * 100) / 100
      : null;

  const fiiPct = fiiRow && fiiRow.length > 0 ? fiiRow[fiiRow.length - 1] : null;
  const diiPct = diiRow && diiRow.length > 0 ? diiRow[diiRow.length - 1] : null;
  let instDelta4q: number | null = null;
  if (fiiRow && diiRow && fiiRow.length >= 4 && diiRow.length >= 4) {
    const nowInst = fiiRow[fiiRow.length - 1] + diiRow[diiRow.length - 1];
    const prevInst = fiiRow[fiiRow.length - 4] + diiRow[diiRow.length - 4];
    instDelta4q = Math.round((nowInst - prevInst) * 100) / 100;
  }

  const snap: ScreenerFundamentalSnapshot = {
    symbol: upper,
    sourceUrl: usedUrl,
    fetchedAt: new Date().toISOString(),
    isFinancialSector,
    marketCapCr: ratioMap.get('market cap') || 0,
    currentPrice: ratioMap.get('current price') || 0,
    high52w,
    low52w,
    pe: ratioMap.get('stock p/e') || 0,
    bookValue: ratioMap.get('book value') || 0,
    dividendYieldPct: ratioMap.get('dividend yield') || 0,
    rocePct: ratioMap.get('roce') || 0,
    roePct: ratioMap.get('roe') || 0,
    salesGrowth3yPct: sales3y,
    salesGrowthTtmPct: salesTtm,
    profitGrowth3yPct: profit3y,
    profitGrowthTtmPct: profitTtm,
    latestQuarterYoYSalesPct,
    latestOpmPct,
    prevOpmPct,
    cfo3yTotalCr,
    pat3yTotalCr,
    cfoToPatRatio,
    debtToEquity,
    promoterPct,
    promoterDelta4q,
    fiiPct,
    diiPct,
    instDelta4q,
  };

  fundamentalCache.set(upper, snap);
  saveFundamentalCache();
  return snap;
}

/**
 * Fetches 1 year of daily NSE candles via Upstox v3 (when connected) with clean Yahoo Finance `.NS` fallback
 * so daily trend structure & swing backtests work anytime without needing an active trading token.
 */
export async function fetchDailySwingCandles(symbol: string): Promise<DailyCandle[]> {
  const upper = symbol.toUpperCase();
  const cached = dailyCandleCache.get(upper);
  if (cached && Date.now() - cached.fetchedAtMs < DAILY_CANDLE_TTL_MS && cached.candles.length >= 60) {
    return cached.candles;
  }

  // 1. Try Upstox v3 daily historical candles if token is available
  if (getUpstoxAccessToken()) {
    const toDate = new Date().toISOString().slice(0, 10);
    const fromDate = new Date(Date.now() - 370 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const upx = await fetchUpstoxHistoricalCandles(upper, 'days', 1, fromDate, toDate);
    if (upx.ok && upx.candles.length >= 60) {
      const candles = [...upx.candles]
        .reverse()
        .map((c) => ({
          date: String(c[0]).slice(0, 10),
          open: Number(c[1]),
          high: Number(c[2]),
          low: Number(c[3]),
          close: Number(c[4]),
          volume: Number(c[5] || 0),
        }))
        .filter((c) => c.close > 0);
      if (candles.length >= 60) {
        dailyCandleCache.set(upper, { fetchedAtMs: Date.now(), candles });
        return candles;
      }
    }
  }

  // 2. Clean Yahoo Finance `.NS` public chart fallback (for pre-token research & 1Y backtests)
  const yahooSym = upper === 'TMPV' ? 'TATAMOTORS.NS' : `${upper}.NS`;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooSym
    )}?range=1y&interval=1d`;
    const resp = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (resp.ok) {
      const json = (await resp.json()) as {
        chart?: {
          result?: Array<{
            timestamp?: number[];
            indicators?: {
              quote?: Array<{
                open?: Array<number | null>;
                high?: Array<number | null>;
                low?: Array<number | null>;
                close?: Array<number | null>;
                volume?: Array<number | null>;
              }>;
            };
          }>;
        };
      };
      const res0 = json.chart?.result?.[0];
      const ts = res0?.timestamp || [];
      const q = res0?.indicators?.quote?.[0];
      if (ts.length >= 60 && q?.close) {
        const candles: DailyCandle[] = [];
        for (let i = 0; i < ts.length; i++) {
          const close = Number(q.close[i] ?? 0);
          if (!close || close <= 0) continue;
          const date = new Date(ts[i] * 1000).toISOString().slice(0, 10);
          candles.push({
            date,
            open: Number(q.open?.[i] ?? close),
            high: Number(q.high?.[i] ?? close),
            low: Number(q.low?.[i] ?? close),
            close,
            volume: Number(q.volume?.[i] ?? 0),
          });
        }
        if (candles.length >= 60) {
          dailyCandleCache.set(upper, { fetchedAtMs: Date.now(), candles });
          return candles;
        }
      }
    }
  } catch {
    // Fallback empty
  }

  return cached?.candles ?? [];
}

function calcSma(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const slice = values.slice(-Math.min(period, values.length));
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function calcEma(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

function calcDailyRsi(closes: number[], period = 14): number {
  if (closes.length < period + 2) return 50;
  const recent = closes.slice(-(period + 1));
  let gains = 0;
  let losses = 0;
  for (let i = 1; i < recent.length; i++) {
    const diff = recent[i] - recent[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 99;
  const rs = avgGain / avgLoss;
  return Math.round((100 - 100 / (1 + rs)) * 10) / 10;
}

export function analyzeDailyTechnicalStructure(
  candles: DailyCandle[],
  liveLtpOverride?: number
): TechnicalStructureSnapshot | null {
  if (candles.length < 55) return null;

  const closes = candles.map((c) => c.close);
  const last = candles[candles.length - 1];
  const ltp = liveLtpOverride && liveLtpOverride > 0 ? liveLtpOverride : last.close;
  const effectiveCloses = [...closes.slice(0, -1), ltp];

  const ema20 = calcEma(effectiveCloses, 20);
  const sma50 = calcSma(effectiveCloses, 50);
  const sma200 = calcSma(effectiveCloses, Math.min(200, effectiveCloses.length));
  const rsi14 = calcDailyRsi(effectiveCloses, 14);

  // Daily ATR(14)
  let trSum = 0;
  const atrStart = Math.max(1, candles.length - 14);
  for (let i = atrStart; i < candles.length; i++) {
    const c = candles[i];
    const pc = candles[i - 1].close;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    trSum += tr;
  }
  const dailyAtr14 = Math.max(ltp * 0.01, trSum / Math.max(1, candles.length - atrStart));
  const dailyAtrPct = (dailyAtr14 / ltp) * 100;

  const prev20 = candles.slice(-21, -1);
  const prev55 = candles.slice(-56, -1);
  const high20d = prev20.length > 0 ? Math.max(...prev20.map((c) => c.high)) : last.high;
  const low20d = prev20.length > 0 ? Math.min(...prev20.map((c) => c.low)) : last.low;
  const high55d = prev55.length > 0 ? Math.max(...prev55.map((c) => c.high)) : high20d;
  const high52w = Math.max(...candles.map((c) => c.high), ltp);

  const avgVol20d =
    prev20.length > 0 ? prev20.reduce((a, c) => a + c.volume, 0) / prev20.length : last.volume;
  const latestVolRatio = avgVol20d > 0 ? last.volume / avgVol20d : 1.0;
  const distFrom52wHighPct = high52w > 0 ? ((high52w - ltp) / high52w) * 100 : 0;

  // Trend Cycle Phase
  let phase: TrendPhase = 'ACCUMULATION';
  if (ltp > sma50 && sma50 >= sma200 * 0.98) {
    phase = 'MARKUP';
  } else if (ltp < sma50 && sma50 < sma200) {
    phase = 'MARKDOWN';
  } else if (ltp < sma50 && sma50 >= sma200) {
    phase = 'DISTRIBUTION';
  } else if (ltp >= sma50 && ltp >= ema20) {
    phase = 'ACCUMULATION';
  }

  // Swing Entry Setup Detection (Long-Only, Daily Stage-2 Timeframe)
  let swingSetup: 'SWING_BREAKOUT' | 'SWING_PULLBACK' | null = null;
  const isStage2Uptrend = ltp > sma50 && sma50 > sma200 && ltp > sma200 * 1.02;
  const breakoutAbove20d =
    ltp >= high20d * 0.998 &&
    ltp > ema20 &&
    rsi14 >= 54 &&
    rsi14 <= 69 &&
    distFrom52wHighPct <= 16;
  const tightPullbackToEma20 =
    isStage2Uptrend &&
    ltp >= ema20 * 0.98 &&
    ltp <= ema20 * 1.025 &&
    rsi14 >= 44 &&
    rsi14 <= 60 &&
    distFrom52wHighPct <= 20;

  if (isStage2Uptrend && breakoutAbove20d && latestVolRatio >= 1.4) {
    swingSetup = 'SWING_BREAKOUT';
  } else if (tightPullbackToEma20) {
    swingSetup = 'SWING_PULLBACK';
  }

  return {
    ltp: Math.round(ltp * 100) / 100,
    ema20: Math.round(ema20 * 100) / 100,
    sma50: Math.round(sma50 * 100) / 100,
    sma200: Math.round(sma200 * 100) / 100,
    dailyAtr14: Math.round(dailyAtr14 * 100) / 100,
    dailyAtrPct: Math.round(dailyAtrPct * 100) / 100,
    rsi14,
    high20d: Math.round(high20d * 100) / 100,
    low20d: Math.round(low20d * 100) / 100,
    high55d: Math.round(high55d * 100) / 100,
    avgVol20d: Math.round(avgVol20d),
    latestVolRatio: Math.round(latestVolRatio * 100) / 100,
    distFrom52wHighPct: Math.round(distFrom52wHighPct * 100) / 100,
    phase,
    swingSetup,
    supportLevel: Math.round(Math.max(low20d, sma50) * 100) / 100,
    resistanceLevel: Math.round(high55d * 100) / 100,
  };
}

function buildInstitutionalPrompt(
  f: ScreenerFundamentalSnapshot,
  t: TechnicalStructureSnapshot | null
): string {
  return `Act as a seasoned equity research analyst with 20 years of experience across fundamental analysis, technical analysis, and behavioral finance. I am providing you with Screener.in ratios, cash flow, shareholding pattern, and daily technical chart structure for ${f.symbol}:
- Market Cap: ₹${f.marketCapCr} Cr | LTP: ₹${f.currentPrice} | 52W High/Low: ₹${f.high52w}/${f.low52w}
- Valuation: P/E ${f.pe} | Book Value ₹${f.bookValue} | Div Yield ${f.dividendYieldPct}%
- Quality: ROCE ${f.rocePct}% | ROE ${f.roePct}% | Debt/Equity ${f.debtToEquity ?? 'N/A'} | Financial Sector: ${f.isFinancialSector}
- Growth: Sales 3Y ${f.salesGrowth3yPct}%, TTM ${f.salesGrowthTtmPct}% | Profit 3Y ${f.profitGrowth3yPct}%, TTM ${f.profitGrowthTtmPct}% | Latest Qtr YoY Sales: ${f.latestQuarterYoYSalesPct ?? 'N/A'}% | OPM Latest ${f.latestOpmPct ?? 'N/A'}% vs Year Ago ${f.prevOpmPct ?? 'N/A'}%
- Cash Flow Quality (3Y): CFO ₹${f.cfo3yTotalCr ?? 'N/A'} Cr vs Net Profit ₹${f.pat3yTotalCr ?? 'N/A'} Cr (CFO/PAT Ratio: ${f.cfoToPatRatio ?? 'N/A'})
- Shareholding: Promoters ${f.promoterPct ?? 'N/A'}% (4Q change ${f.promoterDelta4q ?? 'N/A'}%) | FII ${f.fiiPct ?? 'N/A'}% | DII ${f.diiPct ?? 'N/A'}% (4Q Inst change ${f.instDelta4q ?? 'N/A'}%)
- Daily Technicals: Phase=${t?.phase ?? 'UNKNOWN'}, LTP=${t?.ltp ?? f.currentPrice}, EMA20=${t?.ema20 ?? 0}, SMA50=${t?.sma50 ?? 0}, SMA200=${t?.sma200 ?? 0}, RSI14=${t?.rsi14 ?? 50}, VolRatio=${t?.latestVolRatio ?? 1}x, Setup=${t?.swingSetup ?? 'NONE'}

Tear this company apart across FUNDAMENTALS, MANAGEMENT DNA, VALUATION REALITY, TECHNICAL STRUCTURE, RISK FACTORS, and FINAL VERDICT. Do not give a diplomatic answer — give the uncomfortable truth.
Reply ONLY in JSON with keys:
{"verdict":"BUY"|"HOLD"|"AVOID","convictionOutOf10":number,"redFlags":string[],"riskFactors":[string,string,string],"interestingPriceInr":number,"summaryLine":string}`;
}

export function evaluateDeterministicInstitutionalDossier(
  f: ScreenerFundamentalSnapshot,
  t: TechnicalStructureSnapshot | null,
  sector: SectorName
): InstitutionalDossier {
  const redFlags: string[] = [];
  const bullPoints: string[] = [];

  // 1. FUNDAMENTALS (0..3.5)
  let fundamentalsScore = 0;
  const minRoe = f.isFinancialSector ? 12 : 14;
  if (f.roePct >= minRoe) {
    fundamentalsScore += 0.9;
    if (f.roePct >= 20) bullPoints.push(`Strong ROE ${f.roePct}%`);
  } else if (f.roePct < 9) {
    fundamentalsScore -= 0.5;
    redFlags.push(`Weak capital efficiency (ROE ${f.roePct}%)`);
  }

  if (!f.isFinancialSector) {
    if (f.rocePct >= 15) {
      fundamentalsScore += 0.7;
    } else if (f.rocePct < 10) {
      redFlags.push(`Sub-par ROCE (${f.rocePct}%)`);
    }
  } else {
    fundamentalsScore += f.roePct >= 13 ? 0.6 : 0.2;
  }

  if (f.salesGrowthTtmPct >= 12 || f.salesGrowth3yPct >= 15) {
    fundamentalsScore += 0.7;
    bullPoints.push(`Sales momentum (3Y ${f.salesGrowth3yPct}%, TTM ${f.salesGrowthTtmPct}%)`);
  } else if (f.salesGrowthTtmPct < 0) {
    redFlags.push(`Revenue contraction (TTM ${f.salesGrowthTtmPct}%)`);
  }

  if (f.profitGrowthTtmPct >= 15 || f.profitGrowth3yPct >= 18) {
    fundamentalsScore += 0.7;
    bullPoints.push(`Earnings expansion (TTM +${f.profitGrowthTtmPct}%)`);
  } else if (f.profitGrowthTtmPct < -5) {
    redFlags.push(`Falling earnings (TTM ${f.profitGrowthTtmPct}%)`);
  }

  if (!f.isFinancialSector && f.cfoToPatRatio !== null) {
    if (f.cfoToPatRatio >= 0.75) {
      fundamentalsScore += 0.5;
    } else if (f.cfoToPatRatio < 0.45) {
      redFlags.push(`Cash flow lags reported profit (3Y CFO/PAT ${f.cfoToPatRatio}x)`);
    }
  } else {
    fundamentalsScore += 0.3;
  }

  if (!f.isFinancialSector && f.debtToEquity !== null && f.debtToEquity > 1.2) {
    fundamentalsScore -= 0.4;
    redFlags.push(`Elevated leverage (Debt/Equity ${f.debtToEquity}x)`);
  }

  if (f.latestOpmPct !== null && f.prevOpmPct !== null && f.latestOpmPct < f.prevOpmPct - 3.5) {
    redFlags.push(`OPM margin compression (${f.prevOpmPct}% → ${f.latestOpmPct}%)`);
  }

  fundamentalsScore = Math.max(0, Math.min(3.5, Math.round(fundamentalsScore * 10) / 10));

  // 2. MANAGEMENT DNA / OWNERSHIP (0..2.0)
  let managementScore = 1.0;
  if (f.promoterDelta4q !== null) {
    if (f.promoterDelta4q < -2.0) {
      managementScore -= 0.7;
      redFlags.push(`Promoter stake reduction (${f.promoterDelta4q}% over 4Q)`);
    } else if (f.promoterDelta4q >= 0) {
      managementScore += 0.4;
    }
  }
  if (f.instDelta4q !== null) {
    if (f.instDelta4q >= 0.75) {
      managementScore += 0.6;
      bullPoints.push(`FII/DII accumulation (+${f.instDelta4q}% over 4Q)`);
    } else if (f.instDelta4q <= -2.0) {
      managementScore -= 0.4;
      redFlags.push(`Institutional selling (${f.instDelta4q}% over 4Q)`);
    }
  }
  managementScore = Math.max(0, Math.min(2.0, Math.round(managementScore * 10) / 10));

  // 3. VALUATION REALITY (0..2.0)
  let valuationScore = 1.0;
  const effectiveGrowth = Math.max(f.profitGrowth3yPct, f.profitGrowthTtmPct, 5);
  const peg = f.pe > 0 ? f.pe / effectiveGrowth : 99;
  if (f.pe <= 0) {
    valuationScore = 0.2;
    redFlags.push('Negative / loss-making trailing earnings');
  } else if (peg <= 1.5 || f.pe <= 22) {
    valuationScore = 1.9;
    bullPoints.push(`Attractive valuation (P/E ${f.pe}, PEG ${peg.toFixed(2)})`);
  } else if (peg <= 2.6 && f.pe <= 55) {
    valuationScore = 1.3;
  } else if (f.pe > 80 && f.profitGrowthTtmPct < 30) {
    valuationScore = 0.3;
    redFlags.push(`Priced for perfection (P/E ${f.pe} vs TTM growth ${f.profitGrowthTtmPct}%)`);
  } else {
    valuationScore = 0.8;
  }
  valuationScore = Math.max(0, Math.min(2.0, Math.round(valuationScore * 10) / 10));

  // 4. TECHNICAL STRUCTURE (0..2.5)
  let technicalScore = 0.8;
  if (t) {
    if (t.phase === 'MARKUP') {
      technicalScore = 2.1;
      if (t.swingSetup === 'SWING_BREAKOUT' || t.swingSetup === 'SWING_PULLBACK') {
        technicalScore = 2.5;
        bullPoints.push(`${t.phase} ${t.swingSetup} (Vol ${t.latestVolRatio}x, RSI ${t.rsi14})`);
      }
    } else if (t.phase === 'ACCUMULATION') {
      technicalScore = t.swingSetup ? 2.1 : 1.5;
    } else if (t.phase === 'DISTRIBUTION') {
      technicalScore = 0.6;
      redFlags.push('Chart showing distribution below 50-DMA');
    } else {
      technicalScore = 0.2;
      redFlags.push('Downtrend / Markdown phase below 50 & 200-DMA');
    }
  }
  technicalScore = Math.max(0, Math.min(2.5, Math.round(technicalScore * 10) / 10));

  const convictionScore = Math.min(
    10,
    Math.max(
      0,
      Math.round((fundamentalsScore + managementScore + valuationScore + technicalScore) * 10) / 10
    )
  );

  let verdict: 'BUY' | 'HOLD' | 'AVOID' = 'HOLD';
  if (
    convictionScore >= 7.0 &&
    redFlags.length <= 2 &&
    technicalScore >= 1.8 &&
    t &&
    (t.phase === 'MARKUP' || t.phase === 'ACCUMULATION')
  ) {
    verdict = 'BUY';
  } else if (convictionScore < 5.0 || t?.phase === 'MARKDOWN' || redFlags.length >= 4) {
    verdict = 'AVOID';
  }

  const interestingPriceInr = t
    ? Math.round(Math.min(t.ltp, Math.max(t.ema20, t.supportLevel)) * 100) / 100
    : f.currentPrice;

  const summaryLine = `${f.symbol}: ${verdict} (${convictionScore}/10) | ROE ${f.roePct}%, PE ${f.pe}, Profit TTM ${f.profitGrowthTtmPct}% | ${t?.phase ?? 'NO_CHART'}${redFlags.length ? ` | Risk: ${redFlags[0]}` : ''}`;

  return {
    symbol: f.symbol,
    sector,
    convictionScore,
    verdict,
    fundamentalsScore,
    managementScore,
    valuationScore,
    technicalScore,
    redFlags,
    bullPoints,
    riskFactors: [
      `${sector} cyclical / margin sensitivity`,
      redFlags[0] || `Valuation compression risk at P/E ${f.pe}`,
      'Nifty/India VIX broad market drawdown risk',
    ],
    interestingPriceInr,
    summaryLine,
    fundamentals: f,
    technicals: t,
    scoredAt: new Date().toISOString(),
    usedGemini: false,
  };
}

async function maybeRefineWithGeminiPrompt(
  dossier: InstitutionalDossier
): Promise<InstitutionalDossier> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return dossier;

  try {
    const prompt = buildInstitutionalPrompt(dossier.fundamentals, dossier.technicals);
    const model = process.env.GEMINI_RESEARCH_MODEL?.trim() || 'gemini-2.5-flash';
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(12000),
      }
    );
    if (!resp.ok) return dossier;
    const json = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const parsed = JSON.parse(rawText) as {
      verdict?: 'BUY' | 'HOLD' | 'AVOID';
      convictionOutOf10?: number;
      redFlags?: string[];
      riskFactors?: [string, string, string];
      interestingPriceInr?: number;
      summaryLine?: string;
    };
    if (typeof parsed.convictionOutOf10 === 'number') {
      return {
        ...dossier,
        verdict: parsed.verdict || dossier.verdict,
        convictionScore: Math.min(10, Math.max(0, Math.round(parsed.convictionOutOf10 * 10) / 10)),
        redFlags: Array.isArray(parsed.redFlags) ? parsed.redFlags.slice(0, 4) : dossier.redFlags,
        riskFactors:
          Array.isArray(parsed.riskFactors) && parsed.riskFactors.length === 3
            ? parsed.riskFactors
            : dossier.riskFactors,
        interestingPriceInr:
          typeof parsed.interestingPriceInr === 'number' && parsed.interestingPriceInr > 0
            ? parsed.interestingPriceInr
            : dossier.interestingPriceInr,
        summaryLine: parsed.summaryLine || dossier.summaryLine,
        usedGemini: true,
      };
    }
  } catch {
    // Keep deterministic Screener dossier on Gemini timeout/error
  }
  return dossier;
}

export async function runInstitutionalResearch(
  symbol: string,
  liveLtpOverride?: number,
  allowGemini = true
): Promise<InstitutionalDossier | null> {
  const upper = symbol.toUpperCase();
  const cached = dossierCache.get(upper);
  if (cached && Date.now() - new Date(cached.scoredAt).getTime() < 30 * 60 * 1000) {
    return cached;
  }

  const meta = SWING_UNIVERSE.find((u) => u.symbol === upper);
  const sector: SectorName = meta?.sector || 'Banking';

  const [fundamentals, candles] = await Promise.all([
    fetchScreenerFundamentals(upper),
    fetchDailySwingCandles(upper),
  ]);
  if (!fundamentals) return null;

  const technicals = analyzeDailyTechnicalStructure(candles, liveLtpOverride);
  let dossier = evaluateDeterministicInstitutionalDossier(fundamentals, technicals, sector);
  if (allowGemini && process.env.GEMINI_API_KEY?.trim() && technicals?.swingSetup) {
    dossier = await maybeRefineWithGeminiPrompt(dossier);
  }
  dossierCache.set(upper, dossier);
  return dossier;
}

export function getCachedDossier(symbol: string): InstitutionalDossier | null {
  return dossierCache.get(symbol.toUpperCase()) ?? null;
}

export function getCachedTechnicalStructure(
  symbol: string,
  liveLtp?: number
): TechnicalStructureSnapshot | null {
  const cached = dailyCandleCache.get(symbol.toUpperCase());
  if (!cached || cached.candles.length < 55) return null;
  return analyzeDailyTechnicalStructure(cached.candles, liveLtp);
}
