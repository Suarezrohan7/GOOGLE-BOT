import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AiSupervisorReport,
  BotStateSnapshot,
  EngineStatus,
  EquityPoint,
  GuardrailsConfig,
  InstrumentType,
  MarketTickerSnapshot,
  MultiAgentBriefing,
  OrderSide,
  Position,
  RiskAuditEntry,
  SectorName,
  StaticIpInfo,
  StrategyConfig,
  StrategyId,
  TradeRecord,
} from '../shared/types.ts';
import { getCachedMultiAgentBriefing, runMultiAgentBriefing } from './aiAgents.ts';
import { executeLiveUpstoxOrder, getBrokerStatuses } from './brokers.ts';
import {
  calculateIndianTransactionCosts,
  getIstMarketSession,
  refreshNseOfficialHolidays,
  round2,
} from './indiaMarket.ts';
import { computeSurvivalFloor, evaluatePreTradeRisk } from './riskEngine.ts';
import { runAiMarketSupervisor } from './aiSupervisor.ts';
import {
  exchangeUpstoxAuthCode,
  fetchAffordableNiftyOption,
  fetchUpstoxFunds,
  fetchUpstoxHistoricalCandles,
  fetchUpstoxHoldings,
  fetchUpstoxIndexSnapshots,
  fetchUpstoxIntradayCandles,
  fetchUpstoxNseQuotes,
  fetchUpstoxPositions,
  fetchUpstoxSingleQuote,
  getUpstoxAccessToken,
  requestUpstoxAccessTokenViaNotifier,
  resolveUpstoxInstrumentKey,
  saveUpstoxAccessToken,
} from './upstoxClient.ts';
import { pollTelegramCommands, sendTelegramAlert } from './telegramBot.ts';
import { getCachedMarketNewsDigest, refreshMarketNewsDigest } from './newsFeed.ts';
import { NIFTY_SECTOR_PAIRS } from './niftyUniverse.ts';
import { SWING_UNIVERSE } from './swingUniverse.ts';
import {
  analyzeDailyTechnicalStructure,
  fetchDailySwingCandles,
  getCachedDossier,
  getCachedTechnicalStructure,
  runInstitutionalResearch,
  type DailyCandle,
} from './screenerResearch.ts';
import { runTimeMachineGate } from './timeMachine.ts';

const NSE_UNIVERSE = SWING_UNIVERSE;

const DEFAULT_GUARDRAILS: GuardrailsConfig = {
  allocatedCapitalInr: 0,
  maxDailyLossPct: 100.0,
  maxTotalDrawdownPct: 25.0,
  riskPerTradePct: 12.0,
  maxOpenPositions: 2,
  maxSingleStockWeightPct: 90,
  maxSectorPositions: 1,
  maxOrdersPerMinute: 6,
  consecutiveLossCooldownCount: 3,
  cooldownMinutes: 30,
  vixThrottleThreshold: 18.0,
  autoSquareoffIst: '15:00',
  slippageBps: 5,
  productType: 'CNC',
  allowIndexOptions: false,
  ddpiEnabled: false,
};

const DEFAULT_STRATEGIES: StrategyConfig[] = [
  {
    id: 'SWING_BREAKOUT',
    name: 'Institutional Swing Breakout (CNC)',
    description:
      'Screener.in 20Y Analyst Dossier (>=7.0/10 BUY) + Stage-2 Daily 20-Day High Volume Breakout (optional toggle; off by default in favor of higher-win-rate Pullback).',
    enabled: false,
    capitalWeightPct: 40,
    minConfidence: 74,
    stopLossAtrMult: 2.2,
    targetAtrMult: 6.0,
    tradesCount: 0,
    winCount: 0,
    netPnlInr: 0,
  },
  {
    id: 'SWING_PULLBACK',
    name: 'Institutional Pullback to 20-EMA (CNC)',
    description:
      'Screener.in Institutional BUY (>=7.0/10) pulling back cleanly to rising Daily 20-EMA above 50/200-DMA (+20% runner target, trailing stop from +8.5%).',
    enabled: true,
    capitalWeightPct: 100,
    minConfidence: 66,
    stopLossAtrMult: 2.0,
    targetAtrMult: 6.0,
    tradesCount: 0,
    winCount: 0,
    netPnlInr: 0,
  },
  {
    id: 'ORB_VWAP',
    name: '5m ORB + VWAP Momentum (Intraday)',
    description:
      'True 15-min Opening Range breakout confirmed by closed 5-min candle & VWAP (MIS intraday only).',
    enabled: false,
    capitalWeightPct: 30,
    minConfidence: 64,
    stopLossAtrMult: 1.15,
    targetAtrMult: 2.2,
    tradesCount: 0,
    winCount: 0,
    netPnlInr: 0,
  },
  {
    id: 'MEAN_REVERSION',
    name: 'Bollinger Z-Score Reversion (Intraday)',
    description:
      'Fades intraday oversold Z-score (-1.25σ) & RSI exhaustion snapping off intraday low.',
    enabled: false,
    capitalWeightPct: 20,
    minConfidence: 62,
    stopLossAtrMult: 1.0,
    targetAtrMult: 1.85,
    tradesCount: 0,
    winCount: 0,
    netPnlInr: 0,
  },
  {
    id: 'PAIRS_SPREAD',
    name: 'Sector Pairs Spread (Intraday)',
    description:
      'Market-neutral relative-value catch-up across correlated sector leaders (HDFC/ICICI, INFY/TCS).',
    enabled: false,
    capitalWeightPct: 20,
    minConfidence: 65,
    stopLossAtrMult: 1.1,
    targetAtrMult: 2.0,
    tradesCount: 0,
    winCount: 0,
    netPnlInr: 0,
  },
];

interface PersistedState {
  status: EngineStatus;
  statusReason: string;
  cooldownUntil: string | null;
  tickCount: number;
  lastTickAt: string;
  initialCapitalInr: number;
  peakEquityInr: number;
  realizedPnlInr: number;
  dailyPnlInr: number;
  totalChargesPaidInr: number;
  consecutiveLosses: number;
  maxDrawdownSeenPct: number;
  nifty50: number;
  niftyBase: number;
  indiaVix: number;
  upstoxLiveBalanceInr: number | null;
  upstoxLastSyncAt: string | null;
  upstoxAccountError: string | null;
  guardrails: GuardrailsConfig;
  strategies: StrategyConfig[];
  tickers: MarketTickerSnapshot[];
  positions: Position[];
  trades: TradeRecord[];
  riskAudit: RiskAuditEntry[];
  equityCurve: EquityPoint[];
  aiSupervisor: AiSupervisorReport | null;
  aiThrottleMultiplier: number;
  aiAutoApply: boolean;
  lastSessionIstDate?: string | null;
  lastNotifierPromptAtMs?: number;
  tokenApprovedAfterResetIstDate?: string | null;
  tokenPromptsSentIstDate?: string | null;
  tokenPromptSlotsSent?: string[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'bot-state.json');
const TRADE_HISTORY_FILE = path.join(DATA_DIR, 'trade-history.jsonl');
const AVG_VOLUME_CACHE_FILE = path.join(DATA_DIR, 'avg-volume-cache.json');

interface FiveMinBar {
  bucketMin: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface OpeningRange {
  istDate: string;
  orHigh: number;
  orLow: number;
  orMid: number;
}

export class TradingEngine {
  private state: PersistedState;
  private priceHistories: Map<string, number[]> = new Map();
  private lastBarPushMs: Map<string, number> = new Map();
  private fiveMinClosedBars: Map<string, FiveMinBar[]> = new Map();
  private fiveMinCurrentBar: Map<string, FiveMinBar> = new Map();
  private openingRanges: Map<string, OpeningRange> = new Map();
  private avgDailyVolumes: Map<string, number> = new Map();
  private dailyCandlesMap: Map<string, DailyCandle[]> = new Map();
  private heldDematSymbols: Set<string> = new Set();
  private lastHoldingsSyncMs = 0;
  private lastScreenerWarmMs = 0;
  private screenerCursorIdx = 0;
  private warmedUpIstDate: string | null = null;
  private isWarmingUp = false;
  private recentOrderTimestamps: number[] = [];
  private orderRejectedUntilMs: Map<string, number> = new Map();
  private lastSupVetoAuditMs: Map<string, number> = new Map();
  private marginCooldownUntilMs = 0;
  private timer: NodeJS.Timeout | null = null;
  private isStepping = false;
  private lastStepStartedAtMs = 0;
  private lastAiRunMs = 0;
  private lastAiAuditKey = '';
  private lastAiAuditAtMs = 0;
  private lastNotifierPromptMs = 0;
  private consecutiveZeroFundsReadings = 0;
  private lastDeadmanNoticeIstDate: string | null = null;
  private staticIp: StaticIpInfo = {
    serverOutboundIp: null,
    checkedAt: null,
    sebiWhitelistReady: false,
    webhookEndpoint: '/api/market-data/tick',
    notes:
      'SEBI algo regulations require whitelisting your AWS static IP in your Upstox Developer Console.',
  };
  private justAutoLaunchedFromPreLaunch = false;

  constructor() {
    this.state = this.loadOrCreateState();
    this.lastNotifierPromptMs = this.state.lastNotifierPromptAtMs ?? 0;
    for (const ticker of this.state.tickers) {
      if (ticker.ltp > 0) {
        this.priceHistories.set(ticker.symbol, [ticker.prevClose || ticker.ltp, ticker.ltp]);
      }
    }
    void refreshNseOfficialHolidays();
    // Autonomous startup: immediately verify Upstox account & start the live daemon
    void this.bootstrapAutonomousEngine();
  }

  private createInitialState(): PersistedState {
    const nowIso = new Date().toISOString();
    const initialCapital = DEFAULT_GUARDRAILS.allocatedCapitalInr;
    const hasToken = Boolean(getUpstoxAccessToken());

    const tickers: MarketTickerSnapshot[] = NSE_UNIVERSE.map((s) => ({
      symbol: s.symbol,
      name: s.name,
      sector: s.sector,
      instrumentKey: resolveUpstoxInstrumentKey(s.symbol),
      ltp: 0,
      open: 0,
      high: 0,
      low: 0,
      prevClose: 0,
      changePct: 0,
      vwap: 0,
      atr14: 0,
      rsi14: 50,
      zScore: 0,
      rvol: 1.0,
      ema9: 0,
      ema21: 0,
      signal: null,
      signalSide: null,
      signalConfidence: 0,
      lastQuoteAt: null,
    }));

    return {
      status: hasToken ? 'AWAITING_MARKET_OPEN' : 'AWAITING_UPSTOX_TOKEN',
      statusReason: hasToken
        ? 'Upstox token detected; verifying account margin and NSE session schedule.'
        : 'Waiting for UPSTOX_ACCESS_TOKEN in server environment (.env / Secrets). Zero paper trades will run.',
      cooldownUntil: null,
      tickCount: 0,
      lastTickAt: nowIso,
      initialCapitalInr: initialCapital,
      peakEquityInr: initialCapital,
      realizedPnlInr: 0,
      dailyPnlInr: 0,
      totalChargesPaidInr: 0,
      consecutiveLosses: 0,
      maxDrawdownSeenPct: 0,
      nifty50: 0,
      niftyBase: 0,
      indiaVix: 14.0,
      upstoxLiveBalanceInr: null,
      upstoxLastSyncAt: null,
      upstoxAccountError: null,
      guardrails: { ...DEFAULT_GUARDRAILS },
      strategies: DEFAULT_STRATEGIES.map((s) => ({ ...s })),
      tickers,
      positions: [],
      trades: [],
      riskAudit: [],
      equityCurve: [
        {
          timestamp: nowIso,
          label: 'Start',
          equityInr: initialCapital,
          drawdownPct: 0,
          survivalFloorInr: computeSurvivalFloor(
            initialCapital,
            DEFAULT_GUARDRAILS.maxTotalDrawdownPct,
            initialCapital
          ),
        },
      ],
      aiSupervisor: null,
      aiThrottleMultiplier: 1.0,
      aiAutoApply: true,
      lastSessionIstDate: null,
    };
  }

  private loadOrCreateState(): PersistedState {
    try {
      if (fs.existsSync(STATE_FILE)) {
        const raw = fs.readFileSync(STATE_FILE, 'utf-8');
        const parsed = JSON.parse(raw) as PersistedState;
        if (parsed && parsed.guardrails && Array.isArray(parsed.tickers)) {
          const existingMap = new Map(parsed.tickers.map((t) => [t.symbol, t]));
          parsed.tickers = NSE_UNIVERSE.map((s) => {
            const existing = existingMap.get(s.symbol);
            if (existing) {
              return { ...existing, instrumentKey: resolveUpstoxInstrumentKey(s.symbol) };
            }
            return {
              symbol: s.symbol,
              name: s.name,
              sector: s.sector,
              instrumentKey: resolveUpstoxInstrumentKey(s.symbol),
              ltp: 0,
              open: 0,
              high: 0,
              low: 0,
              prevClose: 0,
              changePct: 0,
              vwap: 0,
              atr14: 0,
              rsi14: 50,
              zScore: 0,
              rvol: 1.0,
              ema9: 0,
              ema21: 0,
              signal: null,
              signalSide: null,
              signalConfidence: 0,
              lastQuoteAt: null,
            };
          });
          if (
            parsed.guardrails.autoSquareoffIst === '15:15' ||
            parsed.guardrails.autoSquareoffIst === '15:05'
          ) {
            parsed.guardrails.autoSquareoffIst = '15:00';
          }
          // Migrate v1 intraday MIS state cleanly to Institutional CNC Swing v2 (preserving status/PAUSED & history)
          const hasSwingStrategies = parsed.strategies.some((s) => s.id === 'SWING_BREAKOUT');
          if (!hasSwingStrategies) {
            const existingMap = new Map(parsed.strategies.map((s) => [s.id, s]));
            parsed.strategies = DEFAULT_STRATEGIES.map((def) => {
              const prev = existingMap.get(def.id);
              if (!prev) return { ...def };
              return {
                ...def,
                tradesCount: prev.tradesCount,
                winCount: prev.winCount,
                netPnlInr: prev.netPnlInr,
              };
            });
            if (parsed.positions.length === 0) {
              parsed.guardrails = {
                ...parsed.guardrails,
                productType: 'CNC',
                ddpiEnabled: false,
                allowIndexOptions: false,
                maxOpenPositions: 2,
                maxSingleStockWeightPct: 90,
                maxSectorPositions: 1,
                riskPerTradePct: 12.0,
                maxTotalDrawdownPct: 25.0,
                maxDailyLossPct: 100.0,
              };
            }
          }
          if (parsed.guardrails.ddpiEnabled === undefined) {
            parsed.guardrails.ddpiEnabled = false;
          }
          if (
            parsed.status === 'DEADMAN_LOCK' &&
            typeof parsed.statusReason === 'string' &&
            parsed.statusReason.includes('Equity ₹0 <=') &&
            Array.isArray(parsed.positions) &&
            parsed.positions.length === 0
          ) {
            const recoveredCap = Math.max(
              0,
              round2((parsed.peakEquityInr || 0) + (parsed.realizedPnlInr || 0))
            );
            parsed.upstoxLiveBalanceInr = null;
            parsed.guardrails.allocatedCapitalInr = recoveredCap;
            parsed.initialCapitalInr = round2(recoveredCap - (parsed.realizedPnlInr || 0));
            parsed.status = getUpstoxAccessToken()
              ? 'AWAITING_MARKET_OPEN'
              : 'AWAITING_UPSTOX_TOKEN';
            parsed.statusReason =
              'Recovered from EOD ₹0 margin glitch; syncing live Upstox balance & WhatsApp approval.';
            parsed.tokenPromptSlotsSent = [];
          }
          if (
            parsed.status === 'PAUSED' &&
            typeof parsed.statusReason === 'string' &&
            (parsed.statusReason.includes('pre-launch') ||
              parsed.statusReason.includes('Available Margin is ₹0'))
          ) {
            parsed.status = getUpstoxAccessToken()
              ? 'AWAITING_MARKET_OPEN'
              : 'AWAITING_UPSTOX_TOKEN';
            parsed.statusReason =
              'CNC Swing + Screener Engine ARMED! Waiting for next NSE trading day (03:35 AM IST Upstox prompt & 09:15 AM IST open).';
            parsed.tokenPromptSlotsSent = [];
            if (parsed.statusReason.includes('pre-launch')) {
              this.justAutoLaunchedFromPreLaunch = true;
            }
          }
          return parsed;
        }
      }
    } catch {
      // Fallback to fresh state
    }
    const fresh = this.createInitialState();
    this.persistState(fresh);
    return fresh;
  }

  private persistState(target: PersistedState = this.state): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(STATE_FILE, JSON.stringify(target, null, 2), 'utf-8');
    } catch {
      // Ignore transient disk write failures
    }
  }

  private async bootstrapAutonomousEngine(): Promise<void> {
    if (this.justAutoLaunchedFromPreLaunch) {
      this.justAutoLaunchedFromPreLaunch = false;
      this.persistState();
      const promptRes = await requestUpstoxAccessTokenViaNotifier();
      const promptNote = promptRes.ok
        ? `Upstox WhatsApp/App prompt sent OK (${promptRes.message || 'Check WhatsApp/Upstox App'}).`
        : `Upstox WhatsApp Prompt check: ${promptRes.error} (you can also use /login anytime).`;
      void sendTelegramAlert(
        `🚀 ARTHA QUANT LIVE & UNPAUSED!\nCNC Swing + Screener Engine is ARMED (${this.state.status}).\n${promptNote}\nOfficial post-reset approval also fires automatically at 03:35 AM, 05:00 AM & 08:45 AM IST.`
      );
    }
    try {
      if (getUpstoxAccessToken()) {
        const session = getIstMarketSession(
          this.state.guardrails.autoSquareoffIst,
          this.state.nifty50,
          0,
          this.state.indiaVix,
          this.state.guardrails.vixThrottleThreshold
        );
        const syncRes = await this.syncUpstoxAccountAndQuotes();
        if (syncRes.ok) {
          await this.warmUpUniverseIfNeeded(session.istDateStr);
        }
      }
    } catch {
      // Self-healing: continue starting timer even if initial sync encounters transient error
    }
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.autonomousTick();
      }, 3000);
    }
  }

  private getIstSessionFraction(): number {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const map: Record<string, string> = {};
    for (const p of parts) map[p.type] = p.value;
    if (map.weekday === 'Sat' || map.weekday === 'Sun') return 1.0;
    const totalMins = Number(map.hour || '0') * 60 + Number(map.minute || '0');
    if (totalMins < 9 * 60 + 15 || totalMins >= 15 * 60 + 30) {
      return 1.0; // Full-day volume on closing/pre-open quotes
    }
    const elapsed = totalMins - (9 * 60 + 15);
    return Math.min(1, Math.max(0.08, elapsed / 375));
  }

  private getIstClock(): {
    istDateStr: string;
    hour: number;
    minute: number;
    totalMins: number;
  } {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const map: Record<string, string> = {};
    for (const p of parts) map[p.type] = p.value;
    const hour = Number(map.hour || '0');
    const minute = Number(map.minute || '0');
    return {
      istDateStr: `${map.year}-${map.month}-${map.day}`,
      hour,
      minute,
      totalMins: hour * 60 + minute,
    };
  }

  public markTokenApprovedToday(): void {
    const clock = this.getIstClock();
    this.state.upstoxAccountError = null;
    // Upstox invalidates yesterday's token at 03:30 IST. Any approval after 03:30 IST locks prompts for the rest of today.
    if (clock.totalMins >= 3 * 60 + 30) {
      this.state.tokenApprovedAfterResetIstDate = clock.istDateStr;
    }
    this.state.tokenPromptsSentIstDate = clock.istDateStr;
    this.state.tokenPromptSlotsSent = ['APPROVED'];
    this.persistState();
  }

  private parseIstDateAndMin(tsIso: string): { istDate: string; minOfDay: number } | null {
    const ms = Date.parse(tsIso);
    if (!Number.isFinite(ms)) return null;
    const ist = new Date(ms + 330 * 60_000);
    const y = ist.getUTCFullYear();
    const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
    const d = String(ist.getUTCDate()).padStart(2, '0');
    return {
      istDate: `${y}-${m}-${d}`,
      minOfDay: ist.getUTCHours() * 60 + ist.getUTCMinutes(),
    };
  }

  private hydrateIntradayBarsFromCandles(
    symbol: string,
    istDateStr: string,
    rawCandles: Array<[string, number, number, number, number, number, number]>
  ): void {
    const parsedBars: FiveMinBar[] = [];
    for (const c of rawCandles) {
      const parsed = this.parseIstDateAndMin(String(c[0]));
      if (!parsed || parsed.istDate !== istDateStr) continue;
      if (parsed.minOfDay < 555 || parsed.minOfDay > 925) continue;
      const o = Number(c[1]);
      const h = Number(c[2]);
      const l = Number(c[3]);
      const cl = Number(c[4]);
      if (o <= 0 || h <= 0 || l <= 0 || cl <= 0) continue;
      parsedBars.push({
        bucketMin: Math.floor(parsed.minOfDay / 5) * 5,
        open: o,
        high: h,
        low: l,
        close: cl,
      });
    }
    if (parsedBars.length === 0) return;
    parsedBars.sort((a, b) => a.bucketMin - b.bucketMin);

    // Upstox intraday endpoint returns completed + current forming bar; exclude current incomplete bucket from closed bars
    const currentBucketMin = Math.floor(this.getIstClock().totalMins / 5) * 5;
    const closed = parsedBars.filter((b) => b.bucketMin < currentBucketMin).slice(-78);
    if (closed.length > 0) {
      this.fiveMinClosedBars.set(symbol, closed);
    }
    const forming = parsedBars.find((b) => b.bucketMin === currentBucketMin);
    if (forming) {
      this.fiveMinCurrentBar.set(symbol, forming);
    }

    const orBars = parsedBars.filter((b) => b.bucketMin >= 555 && b.bucketMin < 570);
    if (orBars.length > 0) {
      const orHigh = round2(Math.max(...orBars.map((b) => b.high)));
      const orLow = round2(Math.min(...orBars.map((b) => b.low)));
      this.openingRanges.set(symbol, {
        istDate: istDateStr,
        orHigh,
        orLow,
        orMid: round2((orHigh + orLow) / 2),
      });
    }
  }

  private async warmUpUniverseIfNeeded(istDateStr: string): Promise<void> {
    if (this.warmedUpIstDate === istDateStr || this.isWarmingUp || !getUpstoxAccessToken()) {
      return;
    }
    this.isWarmingUp = true;
    try {
      const cacheVersionTag = `${istDateStr}-med`;
      let cachedVolumesHit = false;
      try {
        if (fs.existsSync(AVG_VOLUME_CACHE_FILE)) {
          const parsed = JSON.parse(fs.readFileSync(AVG_VOLUME_CACHE_FILE, 'utf-8')) as {
            istDate?: string;
            volumes?: Record<string, number>;
          };
          if (parsed?.istDate === cacheVersionTag && parsed.volumes) {
            for (const [sym, vol] of Object.entries(parsed.volumes)) {
              if (Number(vol) > 0) this.avgDailyVolumes.set(sym, Number(vol));
            }
            if (this.avgDailyVolumes.size >= 35) {
              cachedVolumesHit = true;
            }
          }
        }
      } catch {
        // Ignore corrupt volume cache
      }

      const toDate = istDateStr;
      const fromDt = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
      const fromDate = fromDt.toISOString().slice(0, 10);
      const clock = this.getIstClock();
      const inIntradayHours = clock.totalMins >= 9 * 60 + 15 && clock.totalMins <= 15 * 60 + 35;
      const useIntradayOrb = this.state.strategies.some(
        (s) => (s.id === 'ORB_VWAP' || s.id === 'MEAN_REVERSION') && s.enabled
      );

      let warmedCount = 0;
      let tokenAborted = false;
      const batchSize = 5;

      for (let i = 0; i < NSE_UNIVERSE.length; i += batchSize) {
        if (tokenAborted) break;
        const batch = NSE_UNIVERSE.slice(i, i + batchSize);
        await Promise.all(
          batch.map(async (meta) => {
            if (tokenAborted) return;
            if (!this.dailyCandlesMap.has(meta.symbol)) {
              const daily = await fetchUpstoxHistoricalCandles(
                meta.symbol,
                'days',
                1,
                fromDate,
                toDate
              );
              if (!daily.ok && daily.error && /401|token|unauthorized/i.test(daily.error)) {
                tokenAborted = true;
                return;
              }
              if (daily.ok && daily.candles.length > 0) {
                const ordered: DailyCandle[] = [...daily.candles]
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
                if (ordered.length > 0) {
                  this.dailyCandlesMap.set(meta.symbol, ordered);
                }

                const recentVols = daily.candles
                  .slice(0, 10)
                  .map((c) => Number(c[5] ?? 0))
                  .filter((v) => v > 0)
                  .sort((a, b) => a - b);
                if (recentVols.length > 0) {
                  const medVol = recentVols[Math.floor(recentVols.length / 2)];
                  this.avgDailyVolumes.set(meta.symbol, medVol);
                }
                if (!this.priceHistories.has(meta.symbol)) {
                  const dailyCloses = daily.candles
                    .slice(0, 25)
                    .reverse()
                    .map((c) => Number(c[4] ?? 0))
                    .filter((c) => c > 0);
                  if (dailyCloses.length > 0) {
                    this.priceHistories.set(meta.symbol, dailyCloses);
                  }
                }
                warmedCount += 1;
              }
            } else {
              warmedCount += 1;
            }

            if (inIntradayHours && useIntradayOrb) {
              const intraday = await fetchUpstoxIntradayCandles(meta.symbol, 'minutes', 5);
              if (intraday.ok && intraday.candles.length > 0) {
                this.hydrateIntradayBarsFromCandles(meta.symbol, istDateStr, intraday.candles);
                const closes = intraday.candles
                  .slice(0, 40)
                  .reverse()
                  .map((c) => Number(c[4] ?? 0))
                  .filter((c) => c > 0);
                if (closes.length > 0) {
                  this.priceHistories.set(meta.symbol, closes);
                  this.lastBarPushMs.set(meta.symbol, Date.now());
                }
              }
            }
          })
        );
        if (i + batchSize < NSE_UNIVERSE.length) {
          await new Promise((r) => setTimeout(r, 120));
        }
      }

      if (this.avgDailyVolumes.size >= 25) {
        try {
          if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
          fs.writeFileSync(
            AVG_VOLUME_CACHE_FILE,
            JSON.stringify({
              istDate: cacheVersionTag,
              volumes: Object.fromEntries(this.avgDailyVolumes.entries()),
            }),
            'utf-8'
          );
        } catch {
          // Non-fatal cache write
        }
      }

      if (warmedCount >= 40 && !tokenAborted) {
        this.warmedUpIstDate = istDateStr;
      }
    } catch {
      // Transient warmup errors will be retried on next session check
    } finally {
      this.isWarmingUp = false;
    }
  }

  private async warmNextScreenerDossierBatch(): Promise<void> {
    if (Date.now() - this.lastScreenerWarmMs < 12_000) return;
    this.lastScreenerWarmMs = Date.now();
    if (this.state.tickers.length === 0) return;

    const eq = this.computeEquityMetrics();
    const budgetCap =
      this.state.upstoxLiveBalanceInr !== null
        ? Math.max(eq.currentEquity, this.state.upstoxLiveBalanceInr)
        : eq.currentEquity > 0
          ? eq.currentEquity
          : 15000;

    // Scan up to 2 affordable Markup/Accumulation candidates per batch without blocking RAM
    let checked = 0;
    for (let step = 0; step < this.state.tickers.length && checked < 2; step++) {
      const idx = (this.screenerCursorIdx + step) % this.state.tickers.length;
      const t = this.state.tickers[idx];
      if (!t || t.ltp <= 0 || t.ltp > budgetCap * 1.05) continue;
      if (getCachedDossier(t.symbol)) continue;

      const candles = this.dailyCandlesMap.get(t.symbol);
      const tech = candles ? analyzeDailyTechnicalStructure(candles, t.ltp) : null;
      if (tech && (tech.phase === 'MARKUP' || tech.phase === 'ACCUMULATION')) {
        this.screenerCursorIdx = (idx + 1) % this.state.tickers.length;
        checked++;
        const dossier = await runInstitutionalResearch(t.symbol, t.ltp, false);
        if (dossier) {
          this.state.tickers[idx] = this.evaluateSignalForTicker({
            ...this.state.tickers[idx],
            institutionalScore: dossier.convictionScore,
            institutionalVerdict: dossier.verdict,
            institutionalSummary: dossier.summaryLine,
          });
        }
      }
    }
    if (checked === 0) {
      this.screenerCursorIdx = (this.screenerCursorIdx + 10) % this.state.tickers.length;
    }
  }

  private maybeSendScheduledTokenPrompt(): void {
    const redirectHint = `${process.env.APP_URL || ''} ${process.env.UPSTOX_REDIRECT_URI || ''}`;
    const behindAiStudioProxy = redirectHint.includes('ais-dev-');
    const allowAutoWhatsApp =
      process.env.UPSTOX_PUBLIC_WEBHOOK === 'true' || !behindAiStudioProxy;

    if (!allowAutoWhatsApp || !process.env.UPSTOX_API_KEY || !process.env.UPSTOX_API_SECRET) {
      return;
    }

    const session = getIstMarketSession(
      this.state.guardrails.autoSquareoffIst,
      this.state.nifty50,
      0,
      this.state.indiaVix,
      this.state.guardrails.vixThrottleThreshold
    );
    if (session.isWeekend || session.isHoliday) {
      return;
    }

    const clock = this.getIstClock();
    // Already approved after today's 03:30 IST reset -> zero repeat messages!
    if (this.state.tokenApprovedAfterResetIstDate === clock.istDateStr) {
      return;
    }

    if (this.state.tokenPromptsSentIstDate !== clock.istDateStr) {
      this.state.tokenPromptsSentIstDate = clock.istDateStr;
      this.state.tokenPromptSlotsSent = [];
    }
    const sentSlots = this.state.tokenPromptSlotsSent ?? [];
    if (sentSlots.includes('APPROVED')) {
      return;
    }

    // Wait quietly after 03:30 AM reset until 03:35 AM IST; send 1 prompt at 03:35, optional 1 nudge at 05:00 if unapproved, and 1 pre-market fallback at >=08:45 ONLY if still unapproved.
    let slot: string | null = null;
    if (clock.totalMins >= 215 && clock.totalMins < 300) {
      slot = '0335';
    } else if (clock.totalMins >= 300 && clock.totalMins < 525) {
      slot = '0500';
    } else if (clock.totalMins >= 525 && clock.totalMins <= 930) {
      slot = '0845';
    }

    if (!slot || sentSlots.includes(slot)) {
      return;
    }

    this.state.tokenPromptSlotsSent = [...sentSlots, slot];
    this.lastNotifierPromptMs = Date.now();
    this.state.lastNotifierPromptAtMs = this.lastNotifierPromptMs;
    this.persistState();

    const label =
      slot === '0335'
        ? '03:35 AM IST Daily Approval'
        : slot === '0500'
          ? '05:00 AM IST Reminder (Still Unapproved)'
          : 'Pre-Market Token Approval Needed';

    void requestUpstoxAccessTokenViaNotifier().then((res) => {
      if (res.ok) {
        void sendTelegramAlert(
          `${label}: Upstox 24h token reset at 03:30 AM. Tap Approve on your Upstox WhatsApp/App notification once—zero repeat alerts after approval.`
        );
      } else {
        void sendTelegramAlert(
          `🚨 ${label} FAILED (${res.error || 'Upstox Notifier error'}). Send /prompt to retry or /login for 1-Tap link.`
        );
      }
    });
  }

  private handleExpiredUpstoxToken(errMsg: string): void {
    this.state.upstoxAccountError = errMsg;
    const redirectHint = `${process.env.APP_URL || ''} ${process.env.UPSTOX_REDIRECT_URI || ''}`;
    const behindAiStudioProxy = redirectHint.includes('ais-dev-');
    const allowAutoWhatsApp =
      process.env.UPSTOX_PUBLIC_WEBHOOK === 'true' || !behindAiStudioProxy;

    if (this.state.status !== 'DEADMAN_LOCK' && this.state.status !== 'HALTED_DAILY_LOSS') {
      this.state.status = 'AWAITING_UPSTOX_TOKEN';
      this.state.statusReason = allowAutoWhatsApp
        ? 'Upstox 24h token expired; scheduled 04:00–05:00 IST WhatsApp/Upstox prompt arms automatically (or send /prompt).'
        : 'Upstox 24h token expired; click 1-Tap Upstox Login (opens Upstox login in a new tab to connect instantly).';
    }

    this.maybeSendScheduledTokenPrompt();
    this.persistState();
  }

  public async syncUpstoxAccountAndQuotes(): Promise<{
    ok: boolean;
    updatedCount: number;
    error?: string;
  }> {
    const token = getUpstoxAccessToken();
    if (!token) {
      this.handleExpiredUpstoxToken('Upstox daily access token not active on server.');
      return { ok: false, updatedCount: 0, error: this.state.upstoxAccountError ?? undefined };
    }

    // 1. Check live ₹ balance in Upstox SEC equity segment (Upstox Funds API sleeps 00:00–05:30 IST)
    let fundsMaintenance = false;
    let syncedFundsAvail: number | null = null;
    let syncedFundsTotal: number | null = null;
    const funds = await fetchUpstoxFunds();
    if (funds.ok && typeof funds.availableMarginInr === 'number') {
      const prevAvail = this.state.upstoxLiveBalanceInr;
      const liveAvail = round2(funds.availableMarginInr);
      const liveUsed = round2(funds.usedMarginInr ?? 0);
      const liveTotal = round2(liveAvail + liveUsed);
      const clock = this.getIstClock();
      const isEodRmsWindow = clock.totalMins >= 15 * 60 + 5 || clock.totalMins < 5 * 60 + 30;
      const suspectZeroDrop = liveTotal <= 0 && prevAvail !== null && prevAvail > 100;

      if (suspectZeroDrop) {
        this.consecutiveZeroFundsReadings += 1;
      } else {
        this.consecutiveZeroFundsReadings = 0;
      }

      if (suspectZeroDrop && (isEodRmsWindow || this.consecutiveZeroFundsReadings < 5)) {
        // Ignore transient/EOD Upstox RMS zero-margin sweeps so capital/equity is never falsified to ₹0
        this.state.upstoxAccountError = null;
        this.state.upstoxLastSyncAt = new Date().toISOString();
      } else {
        syncedFundsAvail = liveAvail;
        syncedFundsTotal = liveTotal;
        this.state.upstoxLiveBalanceInr = liveAvail;
        this.state.upstoxAccountError = null;
        this.state.upstoxLastSyncAt = new Date().toISOString();

        if (
          this.state.status === 'PAUSED' &&
          typeof this.state.statusReason === 'string' &&
          this.state.statusReason.includes('Available Margin is ₹0') &&
          (liveTotal > 0 || this.state.positions.length > 0 || this.heldDematSymbols.size > 0)
        ) {
          this.state.status = 'AWAITING_MARKET_OPEN';
          this.state.statusReason =
            'Recovered Upstox balance / holdings automatically; engine armed for NSE open.';
        }

        if (prevAvail === null || Math.abs(liveAvail - prevAvail) >= 1) {
          void sendTelegramAlert(
            `Upstox Live Balance Synced: Available ₹${liveAvail.toLocaleString('en-IN')} | Day Start ₹${liveTotal.toLocaleString('en-IN')}`
          );
        }
      }
    } else if (!funds.ok) {
      const errMsg = funds.error || 'Upstox funds check failed.';
      if (
        errMsg.includes('401') ||
        errMsg.toLowerCase().includes('token') ||
        errMsg.toLowerCase().includes('unauthorized')
      ) {
        this.handleExpiredUpstoxToken(errMsg);
        return { ok: false, updatedCount: 0, error: errMsg };
      }
      fundsMaintenance =
        errMsg.toLowerCase().includes('service hours') || errMsg.includes('5:30 AM');
      if (!fundsMaintenance) {
        this.state.upstoxAccountError = errMsg;
      }
    }

    // 2. Fetch live NSE_EQ quotes from Upstox
    const symbols = this.state.tickers.map((t) => t.symbol);
    const quoteRes = await fetchUpstoxNseQuotes(symbols);
    if (!quoteRes.ok) {
      const qErr = quoteRes.error || 'Upstox quote sync failed.';
      if (
        qErr.includes('401') ||
        qErr.toLowerCase().includes('token') ||
        qErr.toLowerCase().includes('unauthorized')
      ) {
        this.handleExpiredUpstoxToken(qErr);
        return { ok: false, updatedCount: 0, error: qErr };
      }
      this.state.upstoxAccountError = qErr;
      this.persistState();
      return { ok: false, updatedCount: 0, error: quoteRes.error };
    }

    // Quotes succeeded -> Upstox token & live market feed are confirmed active (clear any transient network error)
    if (quoteRes.quotes.length > 0) {
      if (funds.ok || fundsMaintenance || this.state.upstoxLiveBalanceInr !== null) {
        this.state.upstoxAccountError = null;
      }
      const clock = this.getIstClock();
      if (clock.totalMins >= 3 * 60 + 30) {
        this.state.tokenApprovedAfterResetIstDate = clock.istDateStr;
      }
    }

    for (const q of quoteRes.quotes) {
      await this.ingestExternalTick({
        symbol: q.symbol,
        ltp: q.ltp,
        open: q.open,
        high: q.high,
        low: q.low,
        prevClose: q.prevClose,
        vwap: q.vwap,
        volume: q.volume,
        skipPersist: true,
      });
    }

    // 2b. Sync real NIFTY 50 & India VIX from Upstox
    const idxSnap = await fetchUpstoxIndexSnapshots();
    if (idxSnap.ok) {
      if (idxSnap.nifty50) this.state.nifty50 = round2(idxSnap.nifty50);
      if (idxSnap.niftyPrevClose) this.state.niftyBase = round2(idxSnap.niftyPrevClose);
      if (idxSnap.indiaVix) this.state.indiaVix = round2(idxSnap.indiaVix);
    }

    // 2c. Update mark-to-market for options AND any equity position not in this.state.tickers (e.g. direct Portfolio holdings)
    for (let i = 0; i < this.state.positions.length; i++) {
      const pos = this.state.positions[i];
      if (!pos.instrumentKey) continue;
      const isOpt = pos.instrumentType === 'OPTION_CE' || pos.instrumentType === 'OPTION_PE';
      const inUniverse = this.state.tickers.some(
        (t) => t.symbol.toUpperCase() === pos.symbol.toUpperCase() && t.ltp > 0
      );
      if (isOpt) {
        const optQ = await fetchUpstoxSingleQuote(pos.instrumentKey);
        if (optQ.ok && optQ.ltp && optQ.ltp > 0) {
          this.updateOptionPositionMarkToMarket(pos.id, optQ.ltp);
        }
      } else if (!inUniverse) {
        const eqQ = await fetchUpstoxSingleQuote(pos.instrumentKey);
        if (eqQ.ok && eqQ.ltp && eqQ.ltp > 0) {
          this.state.positions[i] = this.applyEquityPositionMtm(pos, eqQ.ltp);
        }
      }
    }

    // 3. Broker-authoritative live Upstox positions + Demat holdings adoption & closed-trade reconciliation
    const [livePosRes, holdingsRes] = await Promise.all([
      fetchUpstoxPositions(),
      Date.now() - this.lastHoldingsSyncMs >= 12_000
        ? fetchUpstoxHoldings().then((r) => {
            this.lastHoldingsSyncMs = Date.now();
            return r;
          })
        : Promise.resolve(null),
    ]);

    const activeKeys = new Set<string>();

    // Track settled + T+1 Demat holdings even if short-term-positions fails on a holiday
    if (holdingsRes?.ok) {
      this.heldDematSymbols.clear();
      for (const h of holdingsRes.holdings) {
        if (h.totalQty <= 0) continue;
        const symUpper = h.symbol.toUpperCase();
        this.heldDematSymbols.add(symUpper);
        activeKeys.add(symUpper);
        if (h.instrumentToken) activeKeys.add(h.instrumentToken);

        const existingIdx = this.state.positions.findIndex(
          (p) =>
            p.symbol.toUpperCase() === symUpper ||
            (h.instrumentToken && p.instrumentKey === h.instrumentToken)
        );
        const ticker = this.state.tickers.find((t) => t.symbol.toUpperCase() === symUpper);
        const curPx = round2(
          ticker && ticker.ltp > 0
            ? ticker.ltp
            : h.lastPrice > 0
              ? h.lastPrice
              : h.averagePrice
        );
        if (existingIdx !== -1) {
          const existing = { ...this.state.positions[existingIdx] };
          if (existing.productType === 'CNC' && existing.qty !== h.totalQty && h.totalQty > 0) {
            existing.qty = h.totalQty;
          }
          this.state.positions[existingIdx] =
            curPx > 0 ? this.applyEquityPositionMtm(existing, curPx) : existing;
        } else if (h.averagePrice > 0) {
          const meta = NSE_UNIVERSE.find((u) => u.symbol === symUpper);
          const tech = this.dailyCandlesMap.get(symUpper)
            ? analyzeDailyTechnicalStructure(this.dailyCandlesMap.get(symUpper)!, curPx)
            : null;
          const dAtr = tech?.dailyAtr14 ?? round2(h.averagePrice * 0.025);
          const stopDist = Math.min(
            h.averagePrice * 0.075,
            Math.max(dAtr * 2.2, h.averagePrice * 0.055)
          );
          const stopLoss = round2(Math.max(1, h.averagePrice - stopDist));
          const takeProfit = round2(h.averagePrice + Math.max(dAtr * 6.0, h.averagePrice * 0.2));
          const entryCharges = calculateIndianTransactionCosts(
            h.averagePrice,
            h.totalQty,
            'BUY',
            'CNC',
            'EQUITY'
          ).totalChargesInr;
          const mtmInr = round2((curPx - h.averagePrice) * h.totalQty - entryCharges);
          this.state.positions.push({
            id: `UPX-HOLD-${symUpper}`,
            symbol: symUpper,
            instrumentKey: h.instrumentToken || resolveUpstoxInstrumentKey(symUpper),
            instrumentType: 'EQUITY',
            sector: meta?.sector || 'Banking',
            side: 'BUY',
            qty: h.totalQty,
            entryPrice: round2(h.averagePrice),
            currentPrice: curPx,
            stopLoss,
            trailingStop: null,
            takeProfit,
            strategyId: 'SWING_BREAKOUT',
            productType: 'CNC',
            entryChargesInr: entryCharges,
            unrealizedPnlInr: mtmInr,
            riskAmountInr: round2(stopDist * h.totalQty),
            highestPriceSeen: Math.max(round2(h.averagePrice), curPx),
            openedAt: new Date().toISOString(),
          });
          this.addRiskAudit({
            symbol: symUpper,
            side: 'BUY',
            requestedQty: h.totalQty,
            approvedQty: h.totalQty,
            strategyId: 'SWING_BREAKOUT',
            decision: 'APPROVED',
            rule: 'UPSTOX_DEMAT_HOLDING_SYNCED',
            reason: `Adopted settled/T+1 Upstox CNC holding: ${h.totalQty} ${symUpper} @ ₹${h.averagePrice.toFixed(2)} (SL ₹${stopLoss.toFixed(1)}, TP ₹${takeProfit.toFixed(1)}).`,
          });
          void sendTelegramAlert(
            `PORTFOLIO HOLDING TRACKED (${symUpper})\n${h.totalQty} shares (CNC) | Avg ₹${h.averagePrice.toFixed(2)} -> LTP ₹${curPx.toFixed(2)}\nEst Net P&L: ${mtmInr >= 0 ? '+' : ''}₹${mtmInr.toFixed(0)}\nStop Loss: ₹${stopLoss.toFixed(2)} | Trail Arms: ₹${(h.averagePrice * 1.085).toFixed(2)} (+8.5%) | TP Target: ₹${takeProfit.toFixed(2)}`
          );
        }
      }
    } else {
      for (const sym of this.heldDematSymbols) {
        activeKeys.add(sym);
      }
    }

    if (livePosRes.ok) {
      const dayList = livePosRes.dayPositions ?? livePosRes.positions;
      const syncClock = this.getIstClock();
      const todayIst = syncClock.istDateStr;

      // 3a. Adopt or qty-sync any open intraday/CNC positions currently live on Upstox short-term book
      for (const lp of livePosRes.positions) {
        if (lp.quantity <= 0) continue;
        const symUpper = lp.symbol.toUpperCase();
        if (symUpper) activeKeys.add(symUpper);
        if (lp.instrumentToken) activeKeys.add(lp.instrumentToken);

        const existing = this.state.positions.find(
          (p) =>
            p.symbol.toUpperCase() === symUpper ||
            (lp.instrumentToken && p.instrumentKey === lp.instrumentToken)
        );
        const liveEntry = round2(
          lp.averagePrice > 0 ? lp.averagePrice : lp.dayBuyPrice > 0 ? lp.dayBuyPrice : lp.lastPrice
        );
        const liveCur = round2(lp.lastPrice > 0 ? lp.lastPrice : liveEntry);

        if (existing) {
          const idx = this.state.positions.findIndex((p) => p.id === existing.id);
          if (existing.qty !== lp.quantity && liveEntry > 0) {
            existing.qty = lp.quantity;
            existing.entryPrice = liveEntry;
          }
          if (idx !== -1) {
            this.state.positions[idx] =
              liveCur > 0 ? this.applyEquityPositionMtm(existing, liveCur) : existing;
          }
        } else if (liveEntry > 0) {
          const ticker = this.state.tickers.find((t) => t.symbol.toUpperCase() === symUpper);
          const meta = NSE_UNIVERSE.find((u) => u.symbol === symUpper);
          const isOpt = lp.instrumentToken.startsWith('NSE_FO|');
          const prod: 'MIS' | 'CNC' = lp.product.toUpperCase() === 'D' ? 'CNC' : 'MIS';
          const tech =
            prod === 'CNC' && this.dailyCandlesMap.get(symUpper)
              ? analyzeDailyTechnicalStructure(this.dailyCandlesMap.get(symUpper)!, liveCur)
              : null;
          const atr =
            prod === 'CNC'
              ? tech?.dailyAtr14 ?? round2(liveEntry * 0.025)
              : ticker?.atr14 && ticker.atr14 > 0
                ? ticker.atr14
                : round2(liveEntry * 0.01);
          const stopDist =
            prod === 'CNC'
              ? Math.min(liveEntry * 0.075, Math.max(atr * 2.2, liveEntry * 0.055))
              : round2(Math.max(atr * 1.15, liveEntry * 0.008));
          const stopLoss = round2(Math.max(1, liveEntry - stopDist));
          const takeProfit =
            prod === 'CNC'
              ? round2(liveEntry + Math.max(atr * 6.0, liveEntry * 0.2))
              : round2(liveEntry + Math.max(atr * 2.2, stopDist * 1.8));
          const instType: InstrumentType = isOpt ? 'OPTION_CE' : 'EQUITY';
          const entryCharges = calculateIndianTransactionCosts(
            liveEntry,
            lp.quantity,
            'BUY',
            prod,
            instType
          ).totalChargesInr;

          this.state.positions.push({
            id: `UPX-ADOPT-${Date.now()}-${symUpper}`,
            symbol: symUpper,
            instrumentKey: lp.instrumentToken || resolveUpstoxInstrumentKey(symUpper),
            instrumentType: instType,
            sector: meta?.sector || 'Banking',
            side: 'BUY',
            qty: lp.quantity,
            entryPrice: liveEntry,
            currentPrice: liveCur,
            stopLoss,
            trailingStop: null,
            takeProfit,
            strategyId: prod === 'CNC' ? 'SWING_BREAKOUT' : 'ORB_VWAP',
            productType: prod,
            entryChargesInr: entryCharges,
            unrealizedPnlInr: round2((liveCur - liveEntry) * lp.quantity - entryCharges),
            riskAmountInr: round2(stopDist * lp.quantity),
            highestPriceSeen: Math.max(liveEntry, liveCur),
            openedAt: new Date().toISOString(),
          });
          this.addRiskAudit({
            symbol: symUpper,
            side: 'BUY',
            requestedQty: lp.quantity,
            approvedQty: lp.quantity,
            strategyId: prod === 'CNC' ? 'SWING_BREAKOUT' : 'ORB_VWAP',
            decision: 'APPROVED',
            rule: 'UPSTOX_POSITION_ADOPTED',
            reason: `Synced live Upstox ${prod} position: ${lp.quantity} ${symUpper} @ ₹${liveEntry.toFixed(2)} (SL ₹${stopLoss.toFixed(1)}, Target ₹${takeProfit.toFixed(1)}).`,
          });
          void sendTelegramAlert(
            `SYNCED LIVE UPSTOX ${prod} POSITION: ${symUpper} x ${lp.quantity} @ ₹${liveEntry.toFixed(2)}\nSL ₹${stopLoss.toFixed(1)} | Target ₹${takeProfit.toFixed(1)}`
          );
        }
      }

      // 3b. Reconcile any bot-tracked position that is no longer open on Upstox (manual exit / RMS)
      // Protect T+0->T+1 CNC rollover by only reconciling CNC exits during regular NSE hours when holdingsRes succeeded
      const allowCncReconcile =
        Boolean(holdingsRes?.ok) && syncClock.totalMins >= 9 * 60 + 16 && syncClock.totalMins <= 15 * 60 + 30;
      const orphanPositions = this.state.positions.filter((p) => {
        const missingFromBroker =
          !activeKeys.has(p.symbol.toUpperCase()) &&
          !(p.instrumentKey && activeKeys.has(p.instrumentKey));
        if (!missingFromBroker) return false;
        if (p.productType === 'CNC') {
          return allowCncReconcile;
        }
        return true;
      });
      for (const orphan of orphanPositions) {
        const closedMatch = dayList.find(
          (d) =>
            d.quantity === 0 &&
            (d.symbol.toUpperCase() === orphan.symbol.toUpperCase() ||
              (orphan.instrumentKey && d.instrumentToken === orphan.instrumentKey))
        );
        const exitWhy = orphan.pendingManualSell
          ? (orphan.manualSellReason as TradeRecord['exitReason']) || 'SIGNAL_EXIT'
          : 'SIGNAL_EXIT';
        this.reconcileClosedPosition(orphan.id, exitWhy, closedMatch);
        if (orphan.pendingManualSell) {
          void sendTelegramAlert(
            `SELL CONFIRMED IN UPSTOX: ${orphan.symbol} x ${orphan.qty} closed (${exitWhy}).`
          );
        }
      }

      // 3c. Backfill today's closed Upstox intraday trades not yet recorded in state.trades
      if (syncClock.totalMins >= 9 * 60 + 15) {
        for (const dp of dayList) {
          if (dp.quantity !== 0 || dp.dayBuyQty <= 0 || dp.daySellQty <= 0) continue;
          const symUpper = dp.symbol.toUpperCase();
          const entryPx = round2(dp.dayBuyPrice > 0 ? dp.dayBuyPrice : dp.lastPrice);
          const exitPx = round2(dp.daySellPrice > 0 ? dp.daySellPrice : dp.lastPrice);
          const qty = Math.min(dp.dayBuyQty, dp.daySellQty);

          const alreadyLogged = this.state.trades.some((tr) => {
            if (tr.symbol.toUpperCase() !== symUpper) return false;
            const trIst = new Intl.DateTimeFormat('en-CA', {
              timeZone: 'Asia/Kolkata',
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            }).format(new Date(tr.closedAt));
            if (trIst === todayIst) return true;
            const ageMs = Date.now() - new Date(tr.closedAt).getTime();
            return (
              ageMs < 18 * 60 * 60 * 1000 &&
              tr.qty === qty &&
              Math.abs(tr.entryPrice - entryPx) <= 0.05 &&
              Math.abs(tr.exitPrice - exitPx) <= 0.05
            );
          });
          if (alreadyLogged) continue;

          const meta = NSE_UNIVERSE.find((u) => u.symbol === symUpper);
          const prod: 'MIS' | 'CNC' = dp.product.toUpperCase() === 'D' ? 'CNC' : 'MIS';
          const isOpt = dp.instrumentToken.startsWith('NSE_FO|');
          const instType: InstrumentType = isOpt ? 'OPTION_CE' : 'EQUITY';
          const entryChg = calculateIndianTransactionCosts(entryPx, qty, 'BUY', prod, instType).totalChargesInr;
          const exitChg = calculateIndianTransactionCosts(exitPx, qty, 'SELL', prod, instType).totalChargesInr;
          const totalCharges = round2(entryChg + exitChg);
          const grossPnlInr = round2((exitPx - entryPx) * qty);
          const netPnlInr =
            dp.realizedPnl !== 0 ? round2(dp.realizedPnl - totalCharges) : round2(grossPnlInr - totalCharges);

          this.state.realizedPnlInr = round2(this.state.realizedPnlInr + netPnlInr);
          this.state.dailyPnlInr = round2(this.state.dailyPnlInr + netPnlInr);
          this.state.totalChargesPaidInr = round2(this.state.totalChargesPaidInr + totalCharges);

          const syncedTrade: TradeRecord = {
            id: `TRD-UPX-${todayIst}-${symUpper}`,
            symbol: symUpper,
            instrumentType: instType,
            sector: meta?.sector || 'Banking',
            side: 'BUY',
            qty,
            entryPrice: entryPx,
            exitPrice: exitPx,
            strategyId: prod === 'CNC' ? 'SWING_BREAKOUT' : 'ORB_VWAP',
            productType: prod,
            grossPnlInr,
            chargesInr: totalCharges,
            netPnlInr,
            exitReason: 'SIGNAL_EXIT',
            openedAt: new Date().toISOString(),
            closedAt: new Date().toISOString(),
          };
          this.state.trades.unshift(syncedTrade);
          this.appendTradeHistoryLog(syncedTrade);
        }
      }

      // Only rebase initialCapitalInr from fresh non-zero Upstox funds when bot positions, short-term positions, AND Demat holdings are all empty
      const noDematHoldings = holdingsRes?.ok ? holdingsRes.holdings.length === 0 : this.heldDematSymbols.size === 0;
      if (
        this.state.positions.length === 0 &&
        livePosRes.positions.length === 0 &&
        noDematHoldings &&
        syncedFundsAvail !== null
      ) {
        const liveAvail = syncedFundsAvail;
        const liveTotal = syncedFundsTotal ?? liveAvail;
        const effectiveCapital = liveTotal > 0 ? liveTotal : liveAvail;
        this.state.guardrails.allocatedCapitalInr = liveAvail;
        this.state.initialCapitalInr = round2(effectiveCapital - this.state.realizedPnlInr);
        if (this.state.trades.length === 0 || liveTotal > this.state.peakEquityInr) {
          this.state.peakEquityInr = Math.max(this.state.peakEquityInr, liveAvail, liveTotal);
        }
        if (this.state.equityCurve.length <= 1) {
          this.state.equityCurve = [
            {
              timestamp: this.state.upstoxLastSyncAt || new Date().toISOString(),
              label: 'Live',
              equityInr: liveAvail,
              drawdownPct: 0,
              survivalFloorInr: computeSurvivalFloor(
                this.state.peakEquityInr,
                this.state.guardrails.maxTotalDrawdownPct
              ),
            },
          ];
        }
      }
    }

    if (holdingsRes && !holdingsRes.ok && holdingsRes.error) {
      if (!this.state.upstoxAccountError) {
        this.state.upstoxAccountError = holdingsRes.error;
      }
    }

    // Background warm-up of daily charts & Screener dossiers (memory-capped 2/tick)
    void this.warmNextScreenerDossierBatch();

    this.state.upstoxLastSyncAt = new Date().toISOString();
    this.persistState();

    const accountFailure =
      (!funds.ok && !fundsMaintenance ? funds.error : null) ||
      (holdingsRes && !holdingsRes.ok ? holdingsRes.error : null) ||
      this.state.upstoxAccountError;
    if (accountFailure) {
      return { ok: false, updatedCount: quoteRes.quotes.length, error: accountFailure };
    }
    return { ok: true, updatedCount: quoteRes.quotes.length };
  }

  private computeEquityMetrics() {
    const unrealizedPnl = round2(
      this.state.positions.reduce((acc, p) => acc + p.unrealizedPnlInr, 0)
    );
    const currentEquity = round2(
      this.state.initialCapitalInr + this.state.realizedPnlInr + unrealizedPnl
    );
    const usedMargin = round2(
      this.state.positions.reduce((acc, p) => acc + p.entryPrice * p.qty, 0)
    );
    const availableMargin = round2(Math.max(0, currentEquity - usedMargin));
    const survivalFloor = computeSurvivalFloor(
      this.state.peakEquityInr,
      this.state.guardrails.maxTotalDrawdownPct,
      this.state.initialCapitalInr
    );
    const survivalBuffer = round2(currentEquity - survivalFloor);
    const survivalBufferPct =
      currentEquity > 0 ? round2((survivalBuffer / currentEquity) * 100) : 0;

    return {
      unrealizedPnl,
      currentEquity,
      usedMargin,
      availableMargin,
      survivalFloor,
      survivalBuffer,
      survivalBufferPct,
    };
  }

  public getSnapshot(): BotStateSnapshot {
    const brokers = getBrokerStatuses();
    const niftyChangePct =
      this.state.niftyBase > 0
        ? ((this.state.nifty50 - this.state.niftyBase) / this.state.niftyBase) * 100
        : 0;

    const session = getIstMarketSession(
      this.state.guardrails.autoSquareoffIst,
      this.state.nifty50,
      niftyChangePct,
      this.state.indiaVix,
      this.state.guardrails.vixThrottleThreshold
    );

    const eq = this.computeEquityMetrics();
    const wins = this.state.trades.filter((t) => t.netPnlInr > 0);
    const losses = this.state.trades.filter((t) => t.netPnlInr <= 0);
    const grossWin = wins.reduce((acc, t) => acc + t.netPnlInr, 0);
    const grossLoss = losses.reduce((acc, t) => acc + Math.abs(t.netPnlInr), 0);
    const profitFactor =
      grossLoss > 0 ? round2(grossWin / grossLoss) : grossWin > 0 ? 9.99 : 0;
    const winRatePct =
      this.state.trades.length > 0
        ? round2((wins.length / this.state.trades.length) * 100)
        : 0;

    return {
      status: this.state.status,
      activeBroker: 'upstox',
      tradingMode: 'live',
      upstoxConnected: Boolean(getUpstoxAccessToken()) && !this.state.upstoxAccountError,
      upstoxOAuthConfigured: Boolean(
        process.env.UPSTOX_API_KEY && process.env.UPSTOX_API_SECRET
      ),
      upstoxLiveBalanceInr: this.state.upstoxLiveBalanceInr,
      upstoxLastSyncAt: this.state.upstoxLastSyncAt,
      upstoxAccountError: this.state.upstoxAccountError,
      statusReason: this.state.statusReason,
      cooldownUntil: this.state.cooldownUntil,
      tickCount: this.state.tickCount,
      lastTickAt: this.state.lastTickAt,
      initialCapitalInr: this.state.initialCapitalInr,
      peakEquityInr: this.state.peakEquityInr,
      currentEquityInr: eq.currentEquity,
      availableMarginInr: eq.availableMargin,
      usedMarginInr: eq.usedMargin,
      survivalFloorInr: eq.survivalFloor,
      survivalBufferInr: eq.survivalBuffer,
      survivalBufferPct: eq.survivalBufferPct,
      dailyPnlInr: round2(this.state.dailyPnlInr + eq.unrealizedPnl),
      dailyPnlPct:
        this.state.initialCapitalInr > 0
          ? round2(
              ((this.state.dailyPnlInr + eq.unrealizedPnl) / this.state.initialCapitalInr) * 100
            )
          : 0,
      totalRealizedPnlInr: round2(this.state.realizedPnlInr),
      totalUnrealizedPnlInr: eq.unrealizedPnl,
      totalChargesPaidInr: round2(this.state.totalChargesPaidInr),
      consecutiveLosses: this.state.consecutiveLosses,
      winRatePct,
      profitFactor,
      maxDrawdownSeenPct: round2(this.state.maxDrawdownSeenPct),
      guardrails: this.state.guardrails,
      strategies: this.state.strategies,
      session,
      tickers: this.state.tickers,
      positions: this.state.positions,
      trades: this.state.trades.slice(0, 60),
      riskAudit: this.state.riskAudit.slice(0, 80),
      equityCurve: this.state.equityCurve.slice(-120),
      brokers,
      aiSupervisor: this.state.aiSupervisor,
      aiThrottleMultiplier: this.state.aiThrottleMultiplier,
      staticIp: this.staticIp,
      newsDigest: getCachedMarketNewsDigest(),
    };
  }

  public resumeAutonomous(): void {
    if (this.state.status === 'DEADMAN_LOCK' || this.state.status === 'HALTED_DAILY_LOSS') {
      return;
    }
    this.state.status = getUpstoxAccessToken()
      ? 'AWAITING_MARKET_OPEN'
      : 'AWAITING_UPSTOX_TOKEN';
    this.state.statusReason = 'Autonomous supervisor resumed.';
    this.persistState();
    void this.autonomousTick();
  }

  public pauseAutonomous(): void {
    if (
      this.state.status !== 'DEADMAN_LOCK' &&
      this.state.status !== 'HALTED_DAILY_LOSS'
    ) {
      this.state.status = 'PAUSED';
      this.state.statusReason = 'Autonomous entries paused by operator.';
      this.persistState();
    }
  }

  public async killSwitch(
    reason = 'Operator triggered Emergency Kill-Switch & flattened all live Upstox positions.'
  ): Promise<void> {
    await this.flattenAllPositions('KILL_SWITCH');
    this.state.status = 'DEADMAN_LOCK';
    this.state.statusReason = reason;
    this.addRiskAudit({
      symbol: 'PORTFOLIO',
      side: 'SELL',
      requestedQty: 0,
      approvedQty: 0,
      strategyId: 'ORB_VWAP',
      decision: 'CIRCUIT_BREAKER',
      rule: 'EMERGENCY_KILL_SWITCH',
      reason,
    });
    this.persistState();
  }

  public getLivePortfolioSummaryText(): string {
    if (this.state.positions.length === 0) {
      return 'Portfolio: No open Demat/CNC holdings in Upstox.';
    }
    const lines = [`Portfolio Holdings Tracked (${this.state.positions.length}):`];
    for (const p of this.state.positions) {
      const pct = p.entryPrice > 0 ? ((p.currentPrice - p.entryPrice) / p.entryPrice) * 100 : 0;
      const activeSl = p.trailingStop ?? p.stopLoss;
      const slTag = p.trailingStop !== null ? 'Trail SL' : 'SL';
      lines.push(
        `• ${p.symbol} x${p.qty} (${p.productType}) | Avg ₹${p.entryPrice.toFixed(2)} -> LTP ₹${p.currentPrice.toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}% | Net ${p.unrealizedPnlInr >= 0 ? '+' : ''}₹${p.unrealizedPnlInr.toFixed(0)})\n  ${slTag}: ₹${activeSl.toFixed(2)} | TP Target: ₹${p.takeProfit.toFixed(2)}${p.pendingManualSell ? ` [🚨 SELL NOW: ${p.manualSellReason}]` : ''}`
      );
    }
    return lines.join('\n');
  }

  public resetEngine(newCapitalInr?: number): void {
    const prevPositions = this.state.positions.map((p) => ({ ...p }));
    const prevBal = this.state.upstoxLiveBalanceInr;
    const prevApprovedDate = this.state.tokenApprovedAfterResetIstDate;
    const fresh = this.createInitialState();
    const targetCap =
      newCapitalInr !== undefined && newCapitalInr >= 0
        ? round2(newCapitalInr)
        : this.state.guardrails.allocatedCapitalInr;
    fresh.guardrails = { ...this.state.guardrails, allocatedCapitalInr: targetCap };
    fresh.initialCapitalInr = targetCap;
    fresh.peakEquityInr = targetCap;
    fresh.positions = prevPositions;
    fresh.upstoxLiveBalanceInr = prevBal;
    fresh.tokenApprovedAfterResetIstDate = prevApprovedDate;
    fresh.equityCurve[0].equityInr = targetCap;
    fresh.equityCurve[0].survivalFloorInr = computeSurvivalFloor(
      targetCap,
      fresh.guardrails.maxTotalDrawdownPct,
      targetCap
    );
    this.state = fresh;
    this.priceHistories.clear();
    this.recentOrderTimestamps = [];
    this.persistState();
    void this.syncUpstoxAccountAndQuotes();
  }

  public updateGuardrails(partial: Partial<GuardrailsConfig>): void {
    const prevCap = this.state.guardrails.allocatedCapitalInr;
    this.state.guardrails = {
      ...this.state.guardrails,
      ...partial,
      allocatedCapitalInr: Math.max(0, Number(partial.allocatedCapitalInr ?? prevCap)),
      maxDailyLossPct: Math.min(
        100,
        Math.max(0.5, Number(partial.maxDailyLossPct ?? this.state.guardrails.maxDailyLossPct))
      ),
      maxTotalDrawdownPct: Math.min(
        100,
        Math.max(
          1.0,
          Number(partial.maxTotalDrawdownPct ?? this.state.guardrails.maxTotalDrawdownPct)
        )
      ),
      riskPerTradePct: Math.min(
        25.0,
        Math.max(0.5, Number(partial.riskPerTradePct ?? this.state.guardrails.riskPerTradePct))
      ),
      maxOpenPositions: Math.min(
        12,
        Math.max(1, Math.round(Number(partial.maxOpenPositions ?? this.state.guardrails.maxOpenPositions)))
      ),
      maxSingleStockWeightPct: Math.min(
        100,
        Math.max(
          10,
          Number(
            partial.maxSingleStockWeightPct ?? this.state.guardrails.maxSingleStockWeightPct
          )
        )
      ),
      maxSectorPositions: Math.min(
        6,
        Math.max(
          1,
          Math.round(Number(partial.maxSectorPositions ?? this.state.guardrails.maxSectorPositions))
        )
      ),
      maxOrdersPerMinute: Math.min(
        30,
        Math.max(
          1,
          Math.round(Number(partial.maxOrdersPerMinute ?? this.state.guardrails.maxOrdersPerMinute))
        )
      ),
      vixThrottleThreshold: Math.min(
        35,
        Math.max(
          11,
          Number(partial.vixThrottleThreshold ?? this.state.guardrails.vixThrottleThreshold)
        )
      ),
    };

    if (this.state.trades.length === 0 && this.state.positions.length === 0) {
      this.state.initialCapitalInr = this.state.guardrails.allocatedCapitalInr;
      this.state.peakEquityInr = this.state.guardrails.allocatedCapitalInr;
      if (this.state.equityCurve.length > 0) {
        this.state.equityCurve[0].equityInr = this.state.guardrails.allocatedCapitalInr;
        this.state.equityCurve[0].survivalFloorInr = computeSurvivalFloor(
          this.state.peakEquityInr,
          this.state.guardrails.maxTotalDrawdownPct,
          this.state.initialCapitalInr
        );
      }
    }
    this.persistState();
  }

  public updateStrategy(
    id: StrategyId,
    updates: Partial<
      Pick<
        StrategyConfig,
        'enabled' | 'capitalWeightPct' | 'minConfidence' | 'stopLossAtrMult' | 'targetAtrMult'
      >
    >
  ): void {
    this.state.strategies = this.state.strategies.map((s) =>
      s.id === id ? { ...s, ...updates } : s
    );
    this.persistState();
  }

  public setAiAutoApply(enabled: boolean): void {
    this.state.aiAutoApply = enabled;
    if (this.state.aiSupervisor) {
      this.state.aiSupervisor.autoApplyEnabled = enabled;
    }
    if (!enabled) {
      this.state.aiThrottleMultiplier = 1.0;
    } else if (this.state.aiSupervisor) {
      this.state.aiThrottleMultiplier = this.state.aiSupervisor.recommendedThrottle;
    }
    this.persistState();
  }

  public async triggerAiSupervisor(): Promise<AiSupervisorReport> {
    const snapshot = this.getSnapshot();
    const report = await runAiMarketSupervisor(snapshot, this.state.aiAutoApply);
    this.state.aiSupervisor = report;
    this.lastAiRunMs = Date.now();
    if (this.state.aiAutoApply) {
      this.state.aiThrottleMultiplier =
        report.regimeAssessment === 'STAND_DOWN' ? 0.25 : report.recommendedThrottle;
    }
    const auditKey = `${report.regimeAssessment}|${report.recommendedThrottle}|${report.vetoedSymbols.join(',')}`;
    if (auditKey !== this.lastAiAuditKey || Date.now() - this.lastAiAuditAtMs >= 15 * 60_000) {
      this.lastAiAuditKey = auditKey;
      this.lastAiAuditAtMs = Date.now();
      this.addRiskAudit({
        symbol: 'AI_SUPERVISOR',
        side: 'BUY',
        requestedQty: 0,
        approvedQty: 0,
        strategyId: 'ORB_VWAP',
        decision: report.regimeAssessment === 'STAND_DOWN' ? 'THROTTLED' : 'APPROVED',
        rule: `SUPERVISOR_${report.regimeAssessment}`,
        reason: `${report.model}: regime=${report.regimeAssessment}, throttle=${report.recommendedThrottle}x, vetoed=[${report.vetoedSymbols.join(', ') || 'none'}]`,
      });
    }
    this.persistState();
    return report;
  }

  public getMultiAgentBriefing(): MultiAgentBriefing | null {
    return getCachedMultiAgentBriefing();
  }

  public async triggerMultiAgentBriefing(forceRefresh = false): Promise<MultiAgentBriefing> {
    return runMultiAgentBriefing(this.getSnapshot(), this.heldDematSymbols, forceRefresh);
  }

  public async refreshStaticIp(): Promise<StaticIpInfo> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const resp = await fetch('https://api.ipify.org?format=json', {
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (resp.ok) {
        const data = (await resp.json()) as { ip?: string };
        this.staticIp = {
          serverOutboundIp: data.ip || null,
          checkedAt: new Date().toISOString(),
          sebiWhitelistReady: Boolean(data.ip),
          webhookEndpoint: '/api/market-data/tick',
          notes:
            'Whitelist this static outbound IP in your Upstox Developer Console under SEBI algo static-IP rules.',
        };
      }
    } catch {
      this.staticIp = {
        ...this.staticIp,
        checkedAt: new Date().toISOString(),
        notes:
          'Outbound IP lookup blocked in sandbox; deploy on your AWS Elastic IP VPS and run curl ifconfig.me.',
      };
    }
    return this.staticIp;
  }

  public async checkUpstoxFunds() {
    const res = await fetchUpstoxFunds();
    if (res.ok && typeof res.availableMarginInr === 'number') {
      const liveAvail = round2(res.availableMarginInr);
      const liveUsed = round2(res.usedMarginInr ?? 0);
      const liveTotal = round2(liveAvail + liveUsed);
      this.state.upstoxLiveBalanceInr = liveAvail;
      this.state.upstoxAccountError = null;
      this.state.upstoxLastSyncAt = new Date().toISOString();
      const livePosRes = this.state.positions.length === 0 ? await fetchUpstoxPositions() : null;
      if (
        this.state.positions.length === 0 &&
        livePosRes?.ok &&
        livePosRes.positions.length === 0
      ) {
        this.state.guardrails.allocatedCapitalInr = liveAvail;
        this.state.initialCapitalInr = round2(liveAvail - this.state.realizedPnlInr);
        if (this.state.trades.length === 0 || liveTotal > this.state.peakEquityInr) {
          this.state.peakEquityInr = Math.max(this.state.peakEquityInr, liveAvail, liveTotal);
        }
      }
      this.persistState();
    }
    return res;
  }

  public async syncNseCalendar() {
    return refreshNseOfficialHolidays();
  }

  public async ingestExternalTick(input: {
    symbol: string;
    ltp: number;
    open?: number;
    high?: number;
    low?: number;
    prevClose?: number;
    vwap?: number;
    rvol?: number;
    volume?: number;
    skipPersist?: boolean;
  }): Promise<{ ok: boolean; error?: string }> {
    const idx = this.state.tickers.findIndex(
      (t) => t.symbol.toUpperCase() === input.symbol.toUpperCase()
    );
    if (idx === -1) {
      return { ok: false, error: `Symbol ${input.symbol} not in configured NSE universe.` };
    }
    const ticker = this.state.tickers[idx];
    const nextLtp = round2(Number(input.ltp));
    if (!Number.isFinite(nextLtp) || nextLtp <= 0) {
      return { ok: false, error: 'Invalid LTP price.' };
    }

    const hist = this.priceHistories.get(ticker.symbol) || [
      input.prevClose && input.prevClose > 0 ? input.prevClose : nextLtp,
    ];
    const nowMs = Date.now();
    const lastPush = this.lastBarPushMs.get(ticker.symbol) ?? 0;
    // Sample candle history once per 60s so EMA9/EMA21/RSI reflect multi-minute structure, not 3s tick noise
    if (nowMs - lastPush >= 60_000 || hist.length < 2) {
      hist.push(nextLtp);
      if (hist.length > 40) hist.shift();
      this.lastBarPushMs.set(ticker.symbol, nowMs);
    }
    this.priceHistories.set(ticker.symbol, hist);

    const prevClose =
      input.prevClose && input.prevClose > 0
        ? round2(input.prevClose)
        : ticker.prevClose > 0
          ? ticker.prevClose
          : nextLtp;
    const open =
      input.open && input.open > 0
        ? round2(input.open)
        : ticker.open > 0
          ? ticker.open
          : nextLtp;
    const high = Math.max(ticker.high || nextLtp, input.high ?? nextLtp);
    const low = ticker.low > 0 ? Math.min(ticker.low, input.low ?? nextLtp) : input.low ?? nextLtp;

    // Intraday 5-min ATR-14 scaled for swing horizon (clamped 0.5%–1.35% so single opening spikes never produce 5% stops)
    const barsForAtr = this.fiveMinClosedBars.get(ticker.symbol) ?? [];
    let rawAtr = (high - low) * 0.35;
    if (barsForAtr.length >= 5) {
      const slice = barsForAtr.slice(-14);
      const avgBarRange =
        slice.reduce((acc, b) => acc + Math.max(0.05, b.high - b.low), 0) / slice.length;
      rawAtr = avgBarRange * 2.4;
    }
    const atr14 = round2(
      Math.min(nextLtp * 0.0135, Math.max(nextLtp * 0.005, rawAtr))
    );

    let computedRvol = ticker.rvol;
    if (input.rvol && input.rvol > 0) {
      computedRvol = round2(input.rvol);
    } else if (input.volume && input.volume > 0) {
      const avgVol = this.avgDailyVolumes.get(ticker.symbol);
      if (avgVol && avgVol > 0) {
        const sessionFrac = this.getIstSessionFraction();
        computedRvol = round2(
          Math.min(6.0, Math.max(0.25, input.volume / (avgVol * sessionFrac)))
        );
      } else {
        const rangePct = nextLtp > 0 ? ((high - low) / nextLtp) * 100 : 0;
        computedRvol = round2(Math.min(3.5, Math.max(0.8, rangePct / 1.1)));
      }
    }

    const evalSeries = hist.length > 0 ? [...hist.slice(0, -1), nextLtp] : [nextLtp];

    // Maintain live 5-minute OHLC bars & true 09:15–09:30 IST Opening Range
    const clock = this.getIstClock();
    if (clock.totalMins >= 9 * 60 + 15 && clock.totalMins <= 15 * 60 + 30) {
      const bucketMin = Math.floor(clock.totalMins / 5) * 5;
      const curBar = this.fiveMinCurrentBar.get(ticker.symbol);
      if (!curBar || curBar.bucketMin !== bucketMin) {
        if (curBar && curBar.bucketMin < bucketMin) {
          const closedList = this.fiveMinClosedBars.get(ticker.symbol) ?? [];
          closedList.push(curBar);
          if (closedList.length > 80) closedList.shift();
          this.fiveMinClosedBars.set(ticker.symbol, closedList);
        }
        this.fiveMinCurrentBar.set(ticker.symbol, {
          bucketMin,
          open: nextLtp,
          high: nextLtp,
          low: nextLtp,
          close: nextLtp,
        });
      } else {
        curBar.high = Math.max(curBar.high, nextLtp);
        curBar.low = Math.min(curBar.low, nextLtp);
        curBar.close = nextLtp;
      }

      if (bucketMin >= 9 * 60 + 15 && bucketMin < 9 * 60 + 30) {
        const existingOr = this.openingRanges.get(ticker.symbol);
        const orHigh =
          existingOr && existingOr.istDate === clock.istDateStr
            ? round2(Math.max(existingOr.orHigh, nextLtp))
            : nextLtp;
        const orLow =
          existingOr && existingOr.istDate === clock.istDateStr
            ? round2(Math.min(existingOr.orLow, nextLtp))
            : nextLtp;
        this.openingRanges.set(ticker.symbol, {
          istDate: clock.istDateStr,
          orHigh,
          orLow,
          orMid: round2((orHigh + orLow) / 2),
        });
      }
    }

    const activeOr = this.openingRanges.get(ticker.symbol);
    const updated = this.recomputeIndicators(
      {
        ...ticker,
        ltp: nextLtp,
        open,
        high,
        low,
        prevClose,
        atr14,
        vwap:
          input.vwap && input.vwap > 0
            ? round2(input.vwap)
            : ticker.vwap > 0
              ? round2(ticker.vwap * 0.85 + nextLtp * 0.15)
              : nextLtp,
        rvol: computedRvol,
        orHigh:
          activeOr && activeOr.istDate === clock.istDateStr ? activeOr.orHigh : ticker.orHigh,
        orLow:
          activeOr && activeOr.istDate === clock.istDateStr ? activeOr.orLow : ticker.orLow,
        lastQuoteAt: new Date().toISOString(),
      },
      evalSeries
    );

    this.state.tickers[idx] = this.evaluateSignalForTicker(updated);
    this.updatePositionsMarkToMarket();
    if (!input.skipPersist) {
      this.persistState();
    }
    return { ok: true };
  }

  private recomputeIndicators(
    ticker: MarketTickerSnapshot,
    hist: number[]
  ): MarketTickerSnapshot {
    const changePct =
      ticker.prevClose > 0
        ? round2(((ticker.ltp - ticker.prevClose) / ticker.prevClose) * 100)
        : 0;
    const n = hist.length;
    const mean = hist.reduce((a, b) => a + b, 0) / Math.max(1, n);
    const variance =
      hist.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / Math.max(1, n);
    const std = Math.max(0.01, Math.sqrt(variance));
    const zScore = round2((ticker.ltp - mean) / std);

    let ema9Val = hist[0] ?? ticker.ltp;
    let ema21Val = hist[0] ?? ticker.ltp;
    const k9 = 2 / (9 + 1);
    const k21 = 2 / (21 + 1);
    for (let i = 1; i < hist.length; i++) {
      ema9Val = hist[i] * k9 + ema9Val * (1 - k9);
      ema21Val = hist[i] * k21 + ema21Val * (1 - k21);
    }

    let gains = 0;
    let losses = 0;
    const rsiSlice = hist.slice(-15);
    for (let i = 1; i < rsiSlice.length; i++) {
      const diff = rsiSlice[i] - rsiSlice[i - 1];
      if (diff >= 0) gains += diff;
      else losses += Math.abs(diff);
    }
    const rs = losses > 0 ? gains / losses : gains > 0 ? 100 : 1;
    const rsi14 = round2(100 - 100 / (1 + rs));

    return {
      ...ticker,
      changePct,
      zScore,
      ema9: round2(ema9Val),
      ema21: round2(ema21Val),
      rsi14,
    };
  }

  private evaluateSignalForTicker(t: MarketTickerSnapshot): MarketTickerSnapshot {
    if (t.ltp <= 0 || t.vwap <= 0) return t;
    let signal: StrategyId | null = null;
    let signalSide: OrderSide | null = null;
    let signalConfidence = 0;

    const dossier = getCachedDossier(t.symbol);
    const candles = this.dailyCandlesMap.get(t.symbol);
    const tech = candles
      ? analyzeDailyTechnicalStructure(candles, t.ltp)
      : getCachedTechnicalStructure(t.symbol, t.ltp);

    const institutionalScore = dossier?.convictionScore ?? t.institutionalScore;
    const institutionalVerdict = dossier?.verdict ?? t.institutionalVerdict;
    const institutionalSummary = dossier?.summaryLine ?? t.institutionalSummary;

    const swingBreakoutStrat = this.state.strategies.find((s) => s.id === 'SWING_BREAKOUT');
    const swingPullbackStrat = this.state.strategies.find((s) => s.id === 'SWING_PULLBACK');
    const isSwingMode =
      this.state.guardrails.productType === 'CNC' ||
      Boolean(swingBreakoutStrat?.enabled) ||
      Boolean(swingPullbackStrat?.enabled);

    if (isSwingMode && tech && tech.swingSetup) {
      const wantBreakout = tech.swingSetup === 'SWING_BREAKOUT' && swingBreakoutStrat?.enabled !== false;
      const wantPullback = tech.swingSetup === 'SWING_PULLBACK' && swingPullbackStrat?.enabled !== false;
      if (wantBreakout || wantPullback) {
        signal = tech.swingSetup;
        signalSide = 'BUY';
        const baseScore = dossier
          ? Math.round(dossier.convictionScore * 10)
          : tech.swingSetup === 'SWING_BREAKOUT'
            ? Math.min(82, Math.round(67 + Math.max(0, tech.latestVolRatio - 1.1) * 10))
            : Math.min(78, Math.round(65 + Math.max(0, 60 - tech.rsi14) * 0.4));
        signalConfidence =
          dossier && dossier.verdict === 'AVOID' ? Math.min(48, baseScore) : baseScore;
      }
    }

    // Legacy intraday fallback only if MIS intraday strategies are explicitly enabled
    if (!signal) {
      const clock = this.getIstClock();
      const inLiveNseWindow = clock.totalMins >= 9 * 60 + 15 && clock.totalMins <= 15 * 60 + 30;
      const or = this.openingRanges.get(t.symbol);
      const closedBars = this.fiveMinClosedBars.get(t.symbol) ?? [];
      const lastClosedBar = closedBars.length > 0 ? closedBars[closedBars.length - 1] : null;
      const orbEnabled = this.state.strategies.find((s) => s.id === 'ORB_VWAP')?.enabled;
      const meanRevEnabled = this.state.strategies.find((s) => s.id === 'MEAN_REVERSION')?.enabled;
      const pairsEnabled = this.state.strategies.find((s) => s.id === 'PAIRS_SPREAD')?.enabled;

      const orbConfirmed = inLiveNseWindow
        ? clock.totalMins >= 9 * 60 + 30 &&
          Boolean(or && or.istDate === clock.istDateStr && or.orHigh > 0) &&
          Boolean(lastClosedBar && or && lastClosedBar.close > or.orHigh * 1.0003) &&
          Boolean(or && t.ltp >= or.orHigh)
        : t.ltp >= (t.open > 0 ? t.open * 0.999 : t.prevClose);

      if (
        orbEnabled &&
        orbConfirmed &&
        t.rvol >= 0.85 &&
        t.ltp > t.vwap &&
        t.ltp >= (t.open > 0 ? t.open * 0.999 : t.prevClose) &&
        t.ema9 >= t.ema21 &&
        t.rsi14 >= 50 &&
        t.rsi14 <= 76
      ) {
        signal = 'ORB_VWAP';
        signalSide = 'BUY';
        const orbBreakBonus =
          or && or.orHigh > 0 && t.ltp > or.orHigh
            ? Math.min(8, Math.round(((t.ltp - or.orHigh) / or.orHigh) * 1200))
            : 0;
        signalConfidence = Math.min(
          95,
          Math.round(63 + Math.max(0, t.rvol - 1.0) * 28 + orbBreakBonus)
        );
      } else if (
        meanRevEnabled &&
        (t.zScore <= -1.25 || (t.ltp < t.vwap * 0.992 && t.rsi14 <= 44)) &&
        t.rsi14 <= 46 &&
        (t.prevClose <= 0 || t.ltp >= t.prevClose * 0.96) &&
        (t.low <= 0 || t.ltp >= t.low * 1.001)
      ) {
        signal = 'MEAN_REVERSION';
        signalSide = 'BUY';
        signalConfidence = Math.min(92, Math.round(58 + Math.max(0.5, Math.abs(t.zScore)) * 15));
      } else if (pairsEnabled) {
        const peerSym = NIFTY_SECTOR_PAIRS[t.symbol];
        if (peerSym) {
          const peer = this.state.tickers.find((p) => p.symbol === peerSym);
          if (peer && peer.ltp > 0 && peer.changePct > -0.4 && t.rsi14 < 62) {
            const spreadPct = t.changePct - peer.changePct;
            if (spreadPct <= -0.35) {
              signal = 'PAIRS_SPREAD';
              signalSide = 'BUY';
              signalConfidence = Math.min(90, Math.round(60 + Math.abs(spreadPct) * 24));
            }
          }
        }
      }
    }

    if (signal && signalConfidence > 0) {
      const news = getCachedMarketNewsDigest();
      const symNews = news.symbolBias[t.symbol];
      if (symNews) {
        signalConfidence = Math.max(25, Math.min(96, signalConfidence + symNews.score * 2));
      } else if (news.macroScore >= 2) {
        signalConfidence = Math.min(96, signalConfidence + 2);
      } else if (news.macroScore <= -3) {
        signalConfidence = Math.max(30, signalConfidence - 3);
      }
    }

    return {
      ...t,
      institutionalScore,
      institutionalVerdict,
      institutionalSummary,
      signal,
      signalSide,
      signalConfidence,
    };
  }

  private updateOptionPositionMarkToMarket(positionId: string, optionLtp: number): void {
    this.state.positions = this.state.positions.map((pos) => {
      if (pos.id !== positionId) return pos;
      const unrealizedPnlInr = round2(
        (optionLtp - pos.entryPrice) * pos.qty - pos.entryChargesInr
      );
      let trailingStop = pos.trailingStop;
      const feeBufferPerUnit = (pos.entryChargesInr * 2.2) / Math.max(1, pos.qty);
      if (unrealizedPnlInr >= pos.riskAmountInr * 1.25 && optionLtp > pos.entryPrice) {
        const lockHalfGain = pos.entryPrice + (optionLtp - pos.entryPrice) * 0.5;
        const trailCandidate = round2(
          Math.max(pos.entryPrice + feeBufferPerUnit, lockHalfGain, optionLtp * 0.9)
        );
        trailingStop =
          trailingStop === null ? trailCandidate : Math.max(trailingStop, trailCandidate);
      } else if (unrealizedPnlInr >= pos.riskAmountInr * 0.6) {
        const trailCandidate = round2(
          Math.max(pos.entryPrice + feeBufferPerUnit, optionLtp * 0.88)
        );
        trailingStop =
          trailingStop === null ? trailCandidate : Math.max(trailingStop, trailCandidate);
      }
      return {
        ...pos,
        currentPrice: round2(optionLtp),
        unrealizedPnlInr,
        trailingStop,
      };
    });
  }

  private applyEquityPositionMtm(
    pos: Position,
    livePrice: number,
    atrHint = 0
  ): Position {
    if (livePrice <= 0) return pos;
    const curPx = round2(livePrice);
    const diff = pos.side === 'BUY' ? curPx - pos.entryPrice : pos.entryPrice - curPx;
    const unrealizedPnlInr = round2(diff * pos.qty - pos.entryChargesInr);
    const highestPriceSeen = Math.max(pos.highestPriceSeen ?? pos.entryPrice, curPx);

    let trailingStop = pos.trailingStop;
    if (pos.productType === 'CNC') {
      // Swing trailing stop: activates at +8.5% gain (locks +2.5% / Daily 50-DMA / 2.5x ATR), tightens at +15% (+9% lock)
      if (highestPriceSeen >= pos.entryPrice * 1.085) {
        const candles = this.dailyCandlesMap.get(pos.symbol);
        const tech = candles ? analyzeDailyTechnicalStructure(candles, curPx) : null;
        const dailyAtr = tech?.dailyAtr14 ?? round2(pos.entryPrice * 0.025);
        const isBigWinner = highestPriceSeen >= pos.entryPrice * 1.15;
        const sma50Floor = tech ? tech.sma50 * 0.988 : pos.entryPrice * 1.02;
        const atrMult = isBigWinner ? 2.0 : 2.5;
        const pctTrail = isBigWinner ? highestPriceSeen * 0.945 : highestPriceSeen * 0.935;
        const minLock = isBigWinner ? pos.entryPrice * 1.09 : pos.entryPrice * 1.025;
        const trailCandidate = round2(
          Math.max(minLock, Math.min(pctTrail, highestPriceSeen - dailyAtr * atrMult), sma50Floor)
        );
        trailingStop =
          trailingStop === null ? trailCandidate : Math.max(trailingStop, trailCandidate);
      }
    } else {
      const feeBufferPerUnit = (pos.entryChargesInr * 2.2) / Math.max(1, pos.qty);
      const effAtr = atrHint > 0 ? atrHint : round2(pos.entryPrice * 0.01);
      if (unrealizedPnlInr >= pos.riskAmountInr * 1.25 && pos.side === 'BUY' && curPx > pos.entryPrice) {
        const lockHalfGain = pos.entryPrice + (curPx - pos.entryPrice) * 0.55;
        const trailCandidate = round2(
          Math.max(pos.entryPrice + feeBufferPerUnit, lockHalfGain, curPx - effAtr * 0.55)
        );
        trailingStop =
          trailingStop === null ? trailCandidate : Math.max(trailingStop, trailCandidate);
      } else if (unrealizedPnlInr >= pos.riskAmountInr * 0.6) {
        const trailCandidate =
          pos.side === 'BUY'
            ? round2(Math.max(pos.entryPrice + feeBufferPerUnit, curPx - effAtr * 0.7))
            : round2(Math.min(pos.entryPrice - feeBufferPerUnit, curPx + effAtr * 0.7));
        if (trailingStop === null) {
          trailingStop = trailCandidate;
        } else {
          trailingStop =
            pos.side === 'BUY'
              ? Math.max(trailingStop, trailCandidate)
              : Math.min(trailingStop, trailCandidate);
        }
      }
    }

    return {
      ...pos,
      currentPrice: curPx,
      unrealizedPnlInr,
      trailingStop,
      highestPriceSeen,
    };
  }

  private updatePositionsMarkToMarket(): void {
    this.state.positions = this.state.positions.map((pos) => {
      if (pos.instrumentType === 'OPTION_CE' || pos.instrumentType === 'OPTION_PE') {
        return pos;
      }
      const ticker = this.state.tickers.find((t) => t.symbol === pos.symbol);
      if (!ticker || ticker.ltp <= 0) return pos;
      return this.applyEquityPositionMtm(pos, ticker.ltp, ticker.atr14);
    });
  }

  private async manageOpenPositionsAndBreakers(isSquareoffWindow: boolean): Promise<boolean> {
    const toClose: Array<{ pos: Position; reason: TradeRecord['exitReason'] }> = [];
    const ddpiEnabled = Boolean(this.state.guardrails.ddpiEnabled);
    const clock = this.getIstClock();
    const inNseHours = clock.totalMins >= 9 * 60 + 15 && clock.totalMins <= 15 * 60 + 30;

    for (const pos of this.state.positions) {
      if (isSquareoffWindow && pos.productType === 'MIS') {
        toClose.push({ pos, reason: 'SQUAREOFF_1515' });
        continue;
      }

      const activeStop = pos.trailingStop ?? pos.stopLoss;
      let hitReason: TradeRecord['exitReason'] | null = null;
      if (pos.side === 'BUY') {
        if (pos.currentPrice <= activeStop) {
          hitReason = pos.trailingStop !== null ? 'TRAILING_STOP' : 'STOP_LOSS';
        } else if (pos.currentPrice >= pos.takeProfit) {
          hitReason = 'TAKE_PROFIT';
        }
      }

      if (hitReason) {
        if (pos.productType === 'CNC' && !ddpiEnabled) {
          // NON-DDPI SEMI-AUTO MODE: Never call failing CDSL eDIS sell API; ping Priority-5 alerts every 2 mins live (or initial pre-open alert off-hours) until sold manually or /ack!
          pos.pendingManualSell = true;
          pos.manualSellReason = hitReason;
          const shouldAlertLive =
            inNseHours && (!pos.lastSellAlertAtMs || Date.now() - pos.lastSellAlertAtMs >= 120_000);
          const shouldAlertPreOpen = !inNseHours && !pos.lastSellAlertAtMs;
          if (shouldAlertLive || shouldAlertPreOpen) {
            pos.lastSellAlertAtMs = Date.now();
            const gainPct = round2(((pos.currentPrice - pos.entryPrice) / pos.entryPrice) * 100);
            const estNet = round2(
              (pos.currentPrice - pos.entryPrice) * pos.qty - pos.entryChargesInr * 2
            );
            this.addRiskAudit({
              symbol: pos.symbol,
              side: 'SELL',
              requestedQty: pos.qty,
              approvedQty: 0,
              strategyId: pos.strategyId,
              decision: 'THROTTLED',
              rule: 'NON_DDPI_MANUAL_SELL_ALERT',
              reason: `Urgent Priority-5 SELL NOW alert sent for CNC ${pos.symbol} (${hitReason} @ ₹${pos.currentPrice}).`,
            });
            void sendTelegramAlert(
              `🚨 ${inNseHours ? 'SELL NOW IN UPSTOX APP' : 'SELL TRIGGERED (FOR NEXT NSE OPEN)'} (${hitReason})\n${pos.symbol} x ${pos.qty} shares (CNC)\nEntry: ₹${pos.entryPrice.toFixed(2)} -> LTP: ₹${pos.currentPrice.toFixed(2)} (${gainPct >= 0 ? '+' : ''}${gainPct.toFixed(2)}% | Est Net ${estNet >= 0 ? '+' : ''}₹${estNet.toFixed(0)})\nTrigger Level: ₹${(hitReason === 'TAKE_PROFIT' ? pos.takeProfit : activeStop).toFixed(2)}\nDDPI is OFF: open Upstox app, authorize CDSL TPIN & SELL all ${pos.qty} shares now!\n(Repeats every 2m in live hours until sold or /ack ${pos.symbol})`
            );
          }
        } else {
          toClose.push({ pos, reason: hitReason });
        }
      }
    }

    for (const item of toClose) {
      await this.closePosition(item.pos.id, item.reason);
    }

    if (isSquareoffWindow) {
      await this.sweepLiveUpstoxMisPositions();
    }

    const eq = this.computeEquityMetrics();
    if (eq.currentEquity > this.state.peakEquityInr) {
      this.state.peakEquityInr = eq.currentEquity;
    }

    const ddPct =
      this.state.peakEquityInr > 0
        ? ((this.state.peakEquityInr - eq.currentEquity) / this.state.peakEquityInr) * 100
        : 0;
    if (ddPct > this.state.maxDrawdownSeenPct) {
      this.state.maxDrawdownSeenPct = round2(ddPct);
    }

    const hasSyncedCapital =
      this.state.upstoxLiveBalanceInr !== null || this.state.initialCapitalInr > 0;
    const marketSessionNow = getIstMarketSession(
      this.state.guardrails.autoSquareoffIst,
      this.state.nifty50,
      0,
      this.state.indiaVix,
      this.state.guardrails.vixThrottleThreshold
    );
    const confirmedZeroBalance =
      marketSessionNow.canExecuteOrders &&
      this.state.positions.length === 0 &&
      this.heldDematSymbols.size === 0 &&
      eq.usedMargin <= 0 &&
      eq.currentEquity <= 0 &&
      this.state.upstoxLiveBalanceInr === 0 &&
      this.consecutiveZeroFundsReadings >= 5;
    if (confirmedZeroBalance) {
      if (this.state.status !== 'PAUSED') {
        this.state.status = 'PAUSED';
        this.state.statusReason =
          'Upstox Available Margin is ₹0 (no open positions). Add funds & send /resume to trade.';
        void sendTelegramAlert(
          'ARTHA QUANT PAUSED: Upstox Available Margin reads ₹0. Add funds & send /resume when ready.'
        );
      }
      return false;
    }
    if (
      hasSyncedCapital &&
      ((this.state.positions.length > 0 && eq.currentEquity <= 0) ||
        (eq.currentEquity > 0 && eq.survivalFloor > 0 && eq.currentEquity <= eq.survivalFloor))
    ) {
      await this.flattenAllPositions('KILL_SWITCH');
      this.state.status = 'DEADMAN_LOCK';
      this.state.statusReason = `SURVIVAL FLOOR BREACHED: Equity ₹${eq.currentEquity.toFixed(0)} <= ₹${eq.survivalFloor.toFixed(0)}. Engine locked.`;
      this.addRiskAudit({
        symbol: 'PORTFOLIO',
        side: 'SELL',
        requestedQty: 0,
        approvedQty: 0,
        strategyId: 'ORB_VWAP',
        decision: 'CIRCUIT_BREAKER',
        rule: 'SURVIVAL_FLOOR_DEADMAN_LOCK',
        reason: this.state.statusReason,
      });
      void sendTelegramAlert(`DEADMAN LOCK TRIGGERED: ${this.state.statusReason}`);
      return false;
    }

    if (this.state.guardrails.maxDailyLossPct < 100 && hasSyncedCapital) {
      const maxDailyLossInr =
        eq.currentEquity * (this.state.guardrails.maxDailyLossPct / 100);
      const totalDailyPnl = this.state.dailyPnlInr + eq.unrealizedPnl;
      if (totalDailyPnl <= -maxDailyLossInr) {
        await this.flattenAllPositions('KILL_SWITCH');
        this.state.status = 'HALTED_DAILY_LOSS';
        this.state.statusReason = `DAILY LOSS CAP HIT: ₹${totalDailyPnl.toFixed(0)} exceeded -${this.state.guardrails.maxDailyLossPct}% limit.`;
        this.addRiskAudit({
          symbol: 'PORTFOLIO',
          side: 'SELL',
          requestedQty: 0,
          approvedQty: 0,
          strategyId: 'ORB_VWAP',
          decision: 'CIRCUIT_BREAKER',
          rule: 'DAILY_LOSS_LIMIT_HALT',
          reason: this.state.statusReason,
        });
        void sendTelegramAlert(`DAILY LOSS HALT: ${this.state.statusReason}`);
        return false;
      }
    }

    return true;
  }

  private reconcileClosedPosition(
    positionId: string,
    exitReason: TradeRecord['exitReason'],
    brokerClosed?: { daySellPrice: number; realizedPnl: number }
  ): void {
    const idx = this.state.positions.findIndex((p) => p.id === positionId);
    if (idx === -1) return;
    const pos = this.state.positions[idx];
    const exitPrice =
      brokerClosed && brokerClosed.daySellPrice > 0
        ? round2(brokerClosed.daySellPrice)
        : pos.currentPrice;
    const instType: InstrumentType = pos.instrumentType || 'EQUITY';
    const exitCharges = calculateIndianTransactionCosts(
      exitPrice,
      pos.qty,
      'SELL',
      pos.productType,
      instType
    ).totalChargesInr;

    const grossPnlInr =
      brokerClosed && brokerClosed.realizedPnl !== 0
        ? round2(brokerClosed.realizedPnl)
        : round2((exitPrice - pos.entryPrice) * pos.qty);
    const totalCharges = round2(pos.entryChargesInr + exitCharges);
    const netPnlInr = round2(grossPnlInr - totalCharges);

    this.state.positions.splice(idx, 1);
    this.state.realizedPnlInr = round2(this.state.realizedPnlInr + netPnlInr);
    this.state.dailyPnlInr = round2(this.state.dailyPnlInr + netPnlInr);
    this.state.totalChargesPaidInr = round2(this.state.totalChargesPaidInr + totalCharges);

    const recTrade: TradeRecord = {
      id: `TRD-REC-${Date.now()}`,
      symbol: pos.symbol,
      instrumentType: instType,
      sector: pos.sector,
      side: pos.side,
      qty: pos.qty,
      entryPrice: pos.entryPrice,
      exitPrice,
      strategyId: pos.strategyId,
      productType: pos.productType,
      grossPnlInr,
      chargesInr: totalCharges,
      netPnlInr,
      exitReason,
      openedAt: pos.openedAt,
      closedAt: new Date().toISOString(),
    };
    this.state.trades.unshift(recTrade);
    this.appendTradeHistoryLog(recTrade);
    this.adaptStrategyFromClosedTrade(pos.strategyId);
  }

  private appendTradeHistoryLog(trade: TradeRecord): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.appendFileSync(TRADE_HISTORY_FILE, `${JSON.stringify(trade)}\n`, 'utf-8');
    } catch {
      // Non-fatal disk append
    }
  }

  public getTradeHistory(limit = 300): TradeRecord[] {
    const merged = new Map<string, TradeRecord>();
    try {
      if (fs.existsSync(TRADE_HISTORY_FILE)) {
        const lines = fs.readFileSync(TRADE_HISTORY_FILE, 'utf-8').split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed) as TradeRecord;
            if (parsed?.id) merged.set(parsed.id, parsed);
          } catch {
            // Skip malformed line
          }
        }
      }
    } catch {
      // Fallback to in-memory state
    }
    for (const tr of this.state.trades) {
      merged.set(tr.id, tr);
    }
    return Array.from(merged.values())
      .sort((a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime())
      .slice(0, limit);
  }

  private getTodayTradedSymbols(): string[] {
    const todayIst = this.getIstClock().istDateStr;
    const set = new Set<string>();
    for (const p of this.state.positions) {
      set.add(p.symbol);
    }
    for (const tr of this.state.trades) {
      const trIst = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(tr.closedAt));
      if (trIst === todayIst) {
        set.add(tr.symbol);
      }
    }
    return Array.from(set);
  }

  private adaptStrategyFromClosedTrade(strategyId: StrategyId): void {
    const strat = this.state.strategies.find((s) => s.id === strategyId);
    if (!strat || strat.tradesCount < 3) return;

    const recentForStrat = this.state.trades
      .filter((t) => t.strategyId === strategyId)
      .slice(0, 5);
    const recentNet = recentForStrat.reduce((acc, t) => acc + t.netPnlInr, 0);
    const winRate = strat.winCount / Math.max(1, strat.tradesCount);

    let nextConf = strat.minConfidence;
    let nextWeight = strat.capitalWeightPct;

    if (recentNet < 0 && winRate < 0.42) {
      nextConf = Math.min(82, strat.minConfidence + 2);
      nextWeight = Math.max(15, strat.capitalWeightPct - 4);
    } else if (recentNet > 0 && winRate >= 0.55) {
      nextConf = Math.max(54, strat.minConfidence - 1);
      nextWeight = Math.min(65, strat.capitalWeightPct + 4);
    }

    if (nextConf !== strat.minConfidence || nextWeight !== strat.capitalWeightPct) {
      this.state.strategies = this.state.strategies.map((s) =>
        s.id === strategyId
          ? { ...s, minConfidence: nextConf, capitalWeightPct: nextWeight }
          : s
      );
      this.addRiskAudit({
        symbol: strategyId,
        side: 'BUY',
        requestedQty: 0,
        approvedQty: 0,
        strategyId,
        decision: 'APPROVED',
        rule: 'SELF_LEARNING_TUNE',
        reason: `Self-learning updated ${strategyId}: minConf ${strat.minConfidence}->${nextConf}, weight ${strat.capitalWeightPct}%->${nextWeight}% (${strat.winCount}/${strat.tradesCount} wins).`,
      });
    }
  }

  private async closePosition(
    positionId: string,
    exitReason: TradeRecord['exitReason']
  ): Promise<void> {
    const idx = this.state.positions.findIndex((p) => p.id === positionId);
    if (idx === -1) return;
    const pos = this.state.positions[idx];
    const exitSide: OrderSide = pos.side === 'BUY' ? 'SELL' : 'BUY';
    const instType: InstrumentType = pos.instrumentType || 'EQUITY';

    const urgentExit =
      exitReason === 'STOP_LOSS' ||
      exitReason === 'TRAILING_STOP' ||
      exitReason === 'SQUAREOFF_1515' ||
      exitReason === 'KILL_SWITCH';

    const fill = await executeLiveUpstoxOrder({
      symbol: pos.symbol,
      instrumentToken: pos.instrumentKey,
      instrumentType: instType,
      exchange: 'NSE',
      side: exitSide,
      qty: pos.qty,
      referencePrice: pos.currentPrice,
      productType: pos.productType,
      urgentExit,
    });

    if (fill.status !== 'COMPLETE') {
      // Self-healing: record rejection & keep position active so next 3s tick retries exit automatically
      this.addRiskAudit({
        symbol: pos.symbol,
        side: exitSide,
        requestedQty: pos.qty,
        approvedQty: 0,
        strategyId: pos.strategyId,
        decision: 'REJECTED',
        rule: 'UPSTOX_EXIT_RETRY',
        reason: `Exit retry queued (${exitReason}): ${fill.message}`,
      });
      return;
    }

    const exitPrice = fill.executedPrice;
    const exitCharges = fill.chargesInr;

    const grossPnlInr = round2(
      (pos.side === 'BUY' ? exitPrice - pos.entryPrice : pos.entryPrice - exitPrice) * pos.qty
    );
    const totalCharges = round2(pos.entryChargesInr + exitCharges);
    const netPnlInr = round2(grossPnlInr - totalCharges);

    this.state.positions.splice(idx, 1);
    this.state.realizedPnlInr = round2(this.state.realizedPnlInr + netPnlInr);
    this.state.dailyPnlInr = round2(this.state.dailyPnlInr + netPnlInr);
    this.state.totalChargesPaidInr = round2(this.state.totalChargesPaidInr + totalCharges);

    if (netPnlInr > 0) {
      this.state.consecutiveLosses = 0;
    } else {
      this.state.consecutiveLosses += 1;
      if (
        this.state.consecutiveLosses >= this.state.guardrails.consecutiveLossCooldownCount &&
        this.state.status === 'RUNNING'
      ) {
        const until = new Date(
          Date.now() + this.state.guardrails.cooldownMinutes * 60_000
        ).toISOString();
        this.state.status = 'COOLDOWN';
        this.state.cooldownUntil = until;
        this.state.statusReason = `Cooldown active after ${this.state.consecutiveLosses} consecutive losses.`;
      }
    }

    this.state.strategies = this.state.strategies.map((s) =>
      s.id === pos.strategyId
        ? {
            ...s,
            tradesCount: s.tradesCount + 1,
            winCount: s.winCount + (netPnlInr > 0 ? 1 : 0),
            netPnlInr: round2(s.netPnlInr + netPnlInr),
          }
        : s
    );

    const closedTrade: TradeRecord = {
      id: `TRD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      symbol: pos.symbol,
      instrumentType: instType,
      sector: pos.sector,
      side: pos.side,
      qty: pos.qty,
      entryPrice: pos.entryPrice,
      exitPrice,
      strategyId: pos.strategyId,
      productType: pos.productType,
      grossPnlInr,
      chargesInr: totalCharges,
      netPnlInr,
      exitReason,
      openedAt: pos.openedAt,
      closedAt: new Date().toISOString(),
    };
    this.state.trades.unshift(closedTrade);
    this.appendTradeHistoryLog(closedTrade);
    if (this.state.trades.length > 100) this.state.trades.pop();
    this.adaptStrategyFromClosedTrade(pos.strategyId);
    this.recentOrderTimestamps.push(Date.now());
    void sendTelegramAlert(
      `TRADE CLOSED: ${pos.symbol} (${exitReason})\nQty: ${pos.qty} | Entry ₹${pos.entryPrice.toFixed(2)} -> Exit ₹${exitPrice.toFixed(2)}\nNet PnL: ${netPnlInr >= 0 ? '+' : ''}₹${netPnlInr.toFixed(2)} (Upstox Fees: ₹${totalCharges.toFixed(2)})`
    );
  }

  private async sweepLiveUpstoxMisPositions(): Promise<void> {
    const livePosRes = await fetchUpstoxPositions();
    if (!livePosRes.ok) return;
    for (const lp of livePosRes.positions) {
      if (lp.quantity > 0 && lp.product.toUpperCase() === 'I' && lp.instrumentToken) {
        const fill = await executeLiveUpstoxOrder({
          symbol: lp.symbol || lp.instrumentToken,
          instrumentToken: lp.instrumentToken,
          instrumentType: lp.instrumentToken.startsWith('NSE_FO|') ? 'OPTION_CE' : 'EQUITY',
          exchange: 'NSE',
          side: 'SELL',
          qty: lp.quantity,
          referencePrice: lp.lastPrice > 0 ? lp.lastPrice : lp.averagePrice,
          productType: 'MIS',
          urgentExit: true,
        });
        this.addRiskAudit({
          symbol: lp.symbol || lp.instrumentToken,
          side: 'SELL',
          requestedQty: lp.quantity,
          approvedQty: fill.status === 'COMPLETE' ? fill.qty : 0,
          strategyId: 'ORB_VWAP',
          decision: fill.status === 'COMPLETE' ? 'APPROVED' : 'REJECTED',
          rule: 'UPSTOX_MIS_BROKER_SWEEP',
          reason: fill.message,
        });
        if (fill.status === 'COMPLETE') {
          void sendTelegramAlert(
            `MIS BROKER SWEEP CLOSED: ${lp.symbol || lp.instrumentToken} x ${fill.qty} @ ₹${fill.executedPrice.toFixed(2)}`
          );
        }
      }
    }
  }

  public async flattenAllPositions(reason: TradeRecord['exitReason']): Promise<void> {
    const ddpiEnabled = Boolean(this.state.guardrails.ddpiEnabled);
    const ids = this.state.positions.map((p) => p.id);
    for (const id of ids) {
      const pos = this.state.positions.find((p) => p.id === id);
      if (pos && pos.productType === 'CNC' && !ddpiEnabled) {
        pos.pendingManualSell = true;
        pos.manualSellReason = reason;
        void sendTelegramAlert(
          `🚨 SELL NOW IN UPSTOX APP (${reason})\n${pos.symbol} x ${pos.qty} shares (CNC) — DDPI is OFF; sell manually in Upstox app.`
        );
        continue;
      }
      await this.closePosition(id, reason);
    }
    await this.sweepLiveUpstoxMisPositions();
  }

  private addRiskAudit(entry: Omit<RiskAuditEntry, 'id' | 'timestamp'>): void {
    this.state.riskAudit.unshift({
      id: `AUD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    });
    if (this.state.riskAudit.length > 120) this.state.riskAudit.pop();
  }

  public getSystemHealth() {
    const mem = process.memoryUsage();
    const cpuCount = Math.max(1, os.cpus().length);
    const load1m = os.loadavg()[0] ?? 0;
    const cpuLoadPct = round2(Math.min(100, (load1m / cpuCount) * 100));
    return {
      ok: true,
      status: this.state.status,
      upstoxConnected: Boolean(getUpstoxAccessToken()) && !this.state.upstoxAccountError,
      rssMb: Math.round(mem.rss / 1024 / 1024),
      heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
      systemTotalMb: Math.round(os.totalmem() / 1024 / 1024),
      systemFreeMb: Math.round(os.freemem() / 1024 / 1024),
      cpuCount,
      loadAvg1m: round2(load1m),
      cpuLoadPct,
      uptimeSec: Math.round(process.uptime()),
    };
  }

  private async handleTelegramCommand(cmd: string, argsText: string): Promise<string> {
    if (cmd === '/balance' || cmd === '/holdings') {
      await this.syncUpstoxAccountAndQuotes();
    }
    const snap = this.getSnapshot();
    const health = this.getSystemHealth();

    if (cmd === '/health') {
      return [
        `SERVER HEALTH [${snap.status}]`,
        `Process RAM: ${health.rssMb} MB RSS (${health.heapUsedMb} MB heap)`,
        `Host RAM Free: ${health.systemFreeMb} / ${health.systemTotalMb} MB`,
        `CPU Load: ${health.cpuLoadPct}% (1m avg ${health.loadAvg1m} / ${health.cpuCount} vCPU)`,
        `Uptime: ${Math.floor(health.uptimeSec / 60)}m`,
      ].join('\n');
    }

    if (cmd === '/research') {
      const sym = argsText.trim().split(/\s+/)[0]?.toUpperCase();
      if (!sym) return 'Usage: /research <NSE_SYMBOL> (e.g. /research CHENNPETRO)';
      const dossier = await runInstitutionalResearch(sym);
      if (!dossier) {
        return `Could not load Screener.in / Daily chart data for ${sym}.`;
      }
      const f = dossier.fundamentals;
      const t = dossier.technicals;
      return [
        `INSTITUTIONAL DOSSIER: ${dossier.symbol} (${dossier.sector})`,
        `Verdict: ${dossier.verdict} | Conviction: ${dossier.convictionScore}/10`,
        `Fundamentals (${dossier.fundamentalsScore}/3.5): ROE ${f.roePct}%, ROCE ${f.rocePct}%, Sales TTM ${f.salesGrowthTtmPct}%, Profit TTM ${f.profitGrowthTtmPct}%, CFO/PAT ${f.cfoToPatRatio ?? 'N/A'}x, D/E ${f.debtToEquity ?? 'N/A'}`,
        `Ownership (${dossier.managementScore}/2.0): Prom ${f.promoterPct ?? 'N/A'}% (4Q ${f.promoterDelta4q ?? 0}%), FII+DII 4Q ${f.instDelta4q ?? 0}%`,
        `Valuation (${dossier.valuationScore}/2.0): P/E ${f.pe} | BV ₹${f.bookValue}`,
        `Technicals (${dossier.technicalScore}/2.5): ${t?.phase ?? 'UNKNOWN'} | LTP ₹${t?.ltp ?? f.currentPrice} | RSI ${t?.rsi14 ?? '-'} | Setup ${t?.swingSetup ?? 'WAIT'}`,
        `Interesting Buy Level: ₹${dossier.interestingPriceInr}`,
        `Risks: ${dossier.redFlags.length > 0 ? dossier.redFlags.join('; ') : dossier.riskFactors.join('; ')}`,
      ].join('\n');
    }

    if (cmd === '/holdings') {
      const hRes = await fetchUpstoxHoldings();
      const lines = [
        `PORTFOLIO & DEMAT HOLDINGS (${snap.guardrails.productType}, DDPI=${snap.guardrails.ddpiEnabled ? 'ON' : 'OFF'})`,
        `Tracked Active (${snap.positions.length}/${snap.guardrails.maxOpenPositions}):`,
      ];
      if (snap.positions.length === 0) {
        lines.push('- None');
      } else {
        for (const p of snap.positions) {
          lines.push(
            `- ${p.symbol} x${p.qty} (${p.productType}) | ₹${p.entryPrice}->₹${p.currentPrice} | SL ₹${(p.trailingStop ?? p.stopLoss).toFixed(1)} | Tgt ₹${p.takeProfit.toFixed(1)}${p.pendingManualSell ? ' [SELL NOW!]' : ''}`
          );
        }
      }
      if (hRes.ok && hRes.holdings.length > 0) {
        lines.push('CDSL Demat Holdings:');
        for (const h of hRes.holdings) {
          lines.push(`- ${h.symbol}: qty=${h.quantity} (T1=${h.t1Quantity}), avg=₹${h.averagePrice.toFixed(1)}`);
        }
      }
      return lines.join('\n');
    }

    if (cmd === '/ack') {
      const sym = argsText.trim().split(/\s+/)[0]?.toUpperCase();
      if (!sym) return 'Usage: /ack <SYMBOL>';
      let acked = false;
      this.state.positions = this.state.positions.map((p) => {
        if (p.symbol.toUpperCase() === sym && p.pendingManualSell) {
          acked = true;
          return { ...p, pendingManualSell: false, lastSellAlertAtMs: Date.now() };
        }
        return p;
      });
      if (acked) this.persistState();
      return acked
        ? `Acknowledged manual sell alert for ${sym}. Priority-5 reminders paused (holding sync reconciles automatically on next Upstox refresh).`
        : `No pending manual sell alert active for ${sym}.`;
    }

    if (cmd === '/swingscan') {
      const eqCap =
        snap.upstoxLiveBalanceInr !== null && snap.upstoxLiveBalanceInr > 500
          ? snap.upstoxLiveBalanceInr
          : snap.currentEquityInr > 500
            ? snap.currentEquityInr
            : 9500;
      const sampleSyms = [
        'CHENNPETRO', 'RBLBANK', 'BEL', 'CDSL', 'FEDERALBNK', 'BANKBARODA',
        'PNB', 'CANBK', 'TATAPOWER', 'IRCTC', 'RVNL', 'RECLTD', 'PFC', 'SBIN', 'INFY',
      ];
      const matches: string[] = [];
      for (const s of sampleSyms) {
        if (this.heldDematSymbols.has(s) || snap.positions.some((p) => p.symbol === s)) continue;
        const d = getCachedDossier(s) || (await runInstitutionalResearch(s, undefined, false));
        if (!d || !d.technicals) continue;
        if (d.technicals.ltp <= eqCap && (d.verdict === 'BUY' || d.technicals.swingSetup)) {
          matches.push(
            `${d.symbol}: ${d.verdict} ${d.convictionScore}/10 | LTP ₹${d.technicals.ltp} | ${d.technicals.phase} ${d.technicals.swingSetup ?? ''}`
          );
        }
        if (matches.length >= 6) break;
      }
      return matches.length > 0
        ? `SWING SCAN (Budget ≤ ₹${Math.round(eqCap)}):\n${matches.join('\n')}`
        : `SWING SCAN (Budget ≤ ₹${Math.round(eqCap)}): No high-conviction Stage-2 BUY setups right now (strict quality filter active).`;
    }

    if (cmd === '/agents' || cmd === '/ai') {
      const briefing = await this.triggerMultiAgentBriefing(true);
      const votesText = briefing.committeeVotes
        .map((v) => `• ${v.agentName} [${v.status} ${v.score}/100]: ${v.summary}`)
        .join('\n');
      const picks = briefing.topConsensusPicks.slice(0, 4);
      const picksText =
        picks.length > 0
          ? picks
              .map(
                (p) =>
                  `- ${p.symbol} [${p.consensusVerdict} ${p.convictionScore}/10] LTP ₹${p.ltp} | SL ₹${p.stopLossInr} | Tgt ₹${p.targetInr} (${p.phase}${p.swingSetup ? ` · ${p.swingSetup}` : ''})`
              )
              .join('\n')
          : '- No affordable consensus picks right now.';
      return [
        `3-AGENT AI SWARM (${briefing.engineMode})`,
        `${briefing.marketSessionLabel} | Regime: ${briefing.macroRegime}`,
        votesText,
        'Top Monday Watchlist Consensus:',
        picksText,
        `Action Plan: ${briefing.executiveActionPlan}`,
      ].join('\n');
    }

    if (cmd === '/status' || cmd === '/balance' || cmd === '/start') {
      const balStr =
        snap.upstoxLiveBalanceInr !== null
          ? `₹${snap.upstoxLiveBalanceInr.toLocaleString('en-IN')}`
          : snap.upstoxConnected
            ? 'Funds Window Closed (00:00–05:30 IST)'
            : 'Token Expired (send /login or /prompt)';
      const posLine =
        snap.positions.length > 0
          ? snap.positions
              .map(
                (p) =>
                  `${p.symbol} ${p.qty}qty (${p.productType}) | ₹${p.entryPrice.toFixed(1)}->₹${p.currentPrice.toFixed(1)} | MTM ${p.unrealizedPnlInr >= 0 ? '+' : ''}₹${p.unrealizedPnlInr.toFixed(0)}${p.pendingManualSell ? ' [SELL NOW!]' : ''}`
              )
              .join('\n')
          : 'None';
      return [
        `ARTHA QUANT [${snap.status}] (${snap.guardrails.productType} Swing)`,
        `Upstox Live Balance: ${balStr} | DDPI=${snap.guardrails.ddpiEnabled ? 'ON' : 'OFF'}`,
        `Peak Equity: ₹${snap.peakEquityInr.toLocaleString('en-IN')} | Floor: ₹${snap.survivalFloorInr}`,
        `Realized Net PnL: ${snap.totalRealizedPnlInr >= 0 ? '+' : ''}₹${snap.totalRealizedPnlInr.toFixed(2)}`,
        `NIFTY 50: ${snap.session.nifty50 || '-'} | India VIX: ${snap.session.indiaVix.toFixed(1)} | ${snap.session.phase}`,
        `Open Slot (${snap.positions.length}/${snap.guardrails.maxOpenPositions}): ${posLine}`,
        `AWS Server: ${health.rssMb} MB RSS | CPU ${health.cpuLoadPct}%`,
      ].join('\n');
    }

    if (cmd === '/login') {
      const clientId = process.env.UPSTOX_API_KEY?.trim() || '';
      const redirectUri =
        process.env.UPSTOX_REDIRECT_URI?.trim() ||
        (process.env.APP_URL
          ? `${process.env.APP_URL.replace(/\/$/, '')}/api/upstox/callback`
          : '');
      if (!clientId || !redirectUri) {
        return 'UPSTOX_API_KEY or UPSTOX_REDIRECT_URI is not set on server.';
      }
      const loginUrl = `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${encodeURIComponent(
        clientId
      )}&redirect_uri=${encodeURIComponent(redirectUri)}`;
      return [
        'Tap this link on your phone to log into Upstox:',
        loginUrl,
        '',
        'If your redirect lands directly on the server, it auto-connects. Otherwise copy the redirected URL (with ?code=...) and send:',
        '/code <paste_url_or_code>',
      ].join('\n');
    }

    if (cmd === '/prompt') {
      const res = await requestUpstoxAccessTokenViaNotifier();
      return res.ok
        ? `WhatsApp/Upstox approval prompt sent: ${res.message}`
        : `Failed to send WhatsApp prompt: ${res.error}`;
    }

    if (cmd === '/code') {
      if (!argsText) {
        return 'Usage: /code <auth_code_or_redirected_url>';
      }
      let code = argsText.trim();
      try {
        if (code.includes('code=')) {
          const parsedUrl = new URL(code.startsWith('http') ? code : `https://dummy.local/?${code}`);
          code = parsedUrl.searchParams.get('code') || code;
        }
      } catch {
        const match = code.match(/[?&]code=([^&\s]+)/);
        if (match) code = decodeURIComponent(match[1]);
      }
      const ex = await exchangeUpstoxAuthCode(code);
      if (!ex.ok) {
        return `Upstox code exchange failed: ${ex.error}`;
      }
      const wasPaused = this.state.status === 'PAUSED';
      this.markTokenApprovedToday();
      await this.syncUpstoxAccountAndQuotes();
      if (!wasPaused) {
        this.resumeAutonomous();
      }
      const after = this.getSnapshot();
      return `TOKEN CONNECTED!\nLive Balance: ${
        after.upstoxLiveBalanceInr !== null
          ? `₹${after.upstoxLiveBalanceInr.toLocaleString('en-IN')}`
          : 'Synced'
      }\nStatus: ${after.status}\n${this.getLivePortfolioSummaryText()}`;
    }

    if (cmd === '/token') {
      const cleanToken = argsText.replace(/^Bearer\s+/i, '').trim();
      if (!cleanToken) {
        return 'Usage: /token <upstox_access_token>';
      }
      saveUpstoxAccessToken(cleanToken);
      const wasPaused = this.state.status === 'PAUSED';
      this.markTokenApprovedToday();
      const sync = await this.syncUpstoxAccountAndQuotes();
      if (!sync.ok) {
        return `Token saved, verify warning: ${sync.error}`;
      }
      if (!wasPaused) {
        this.resumeAutonomous();
      }
      const after = this.getSnapshot();
      return `TOKEN ACTIVE!\nLive Balance: ${
        after.upstoxLiveBalanceInr !== null
          ? `₹${after.upstoxLiveBalanceInr.toLocaleString('en-IN')}`
          : 'Synced'
      }\nStatus: ${after.status}\n${this.getLivePortfolioSummaryText()}`;
    }

    if (cmd === '/pause') {
      this.pauseAutonomous();
      return 'Autonomous trading PAUSED via mobile command. Existing positions remain monitored.';
    }
    if (cmd === '/resume') {
      this.resumeAutonomous();
      if (!getUpstoxAccessToken()) {
        const clk = this.getIstClock();
        if (clk.totalMins >= 215 && clk.totalMins <= 930) {
          const reqRes = await requestUpstoxAccessTokenViaNotifier();
          return reqRes.ok
            ? `Autonomous trading RESUMED (${this.state.status}) & WhatsApp/Upstox prompt sent now!`
            : `Autonomous trading RESUMED (${this.state.status}). Prompt status: ${reqRes.error}`;
        }
        return `Autonomous trading RESUMED (${this.state.status}). Upstox resets at 03:30 AM IST — WhatsApp/App 1-Tap approval prompt will arrive automatically at 03:35 AM IST (or send /prompt now to test).`;
      }
      return `Autonomous trading RESUMED (${this.state.status}).`;
    }
    if (cmd === '/kill') {
      await this.killSwitch('Emergency Kill-Switch activated from mobile command.');
      return 'EMERGENCY KILL-SWITCH EXECUTED. All eligible positions flattened / alerts fired & engine halted.';
    }

    return [
      'Artha Quant Phone Commands:',
      '/status | /balance | /holdings - Equity, Demat holdings & MTM',
      '/research <SYMBOL> - Full 20Y Screener + Technical institutional dossier',
      '/swingscan - Top affordable Screener BUY setups',
      '/agents - Run 3-Agent AI Swarm (Fundamental + Macro + Chart)',
      '/ack <SYMBOL> - Acknowledge manual CDSL sell alert',
      '/login | /prompt | /code <url> - Upstox daily approval',
      '/pause | /resume | /kill - Engine controls',
    ].join('\n');
  }

  public async autonomousTick(): Promise<void> {
    if (this.isStepping) {
      if (Date.now() - this.lastStepStartedAtMs < 25_000) {
        return;
      }
      console.warn('[ArthaQuant Self-Heal] Resetting stalled tick watchdog (>25s).');
    }
    this.isStepping = true;
    this.lastStepStartedAtMs = Date.now();

    try {
      this.state.tickCount += 1;
      this.state.lastTickAt = new Date().toISOString();

      const session = getIstMarketSession(
        this.state.guardrails.autoSquareoffIst,
        this.state.nifty50,
        0,
        this.state.indiaVix,
        this.state.guardrails.vixThrottleThreshold
      );

      // Self-healing daily rollover on new IST trading day (never overrides DEADMAN_LOCK)
      if (this.state.lastSessionIstDate && this.state.lastSessionIstDate !== session.istDateStr) {
        this.state.dailyPnlInr = 0;
        this.state.consecutiveLosses = 0;
        this.state.cooldownUntil = null;
        this.fiveMinClosedBars.clear();
        this.fiveMinCurrentBar.clear();
        this.openingRanges.clear();
        if (
          this.state.status === 'HALTED_DAILY_LOSS' ||
          this.state.status === 'COOLDOWN' ||
          (this.state.status === 'PAUSED' &&
            typeof this.state.statusReason === 'string' &&
            this.state.statusReason.includes('Available Margin is ₹0'))
        ) {
          this.state.status = getUpstoxAccessToken()
            ? 'AWAITING_MARKET_OPEN'
            : 'AWAITING_UPSTOX_TOKEN';
          this.state.statusReason = 'New IST trading session rollover completed automatically.';
        }
      }
      this.state.lastSessionIstDate = session.istDateStr;
      this.recentOrderTimestamps = this.recentOrderTimestamps.filter(
        (ts) => Date.now() - ts < 120_000
      );
      const memRssMb = process.memoryUsage().rss / 1024 / 1024;
      if (memRssMb > 360 && this.state.tickCount % 20 === 0) {
        console.warn(`[ArthaQuant] High RAM warning: ${Math.round(memRssMb)} MB RSS`);
      }

      if (this.state.tickCount % 3 === 1) {
        void pollTelegramCommands((cmd, argsText) => this.handleTelegramCommand(cmd, argsText));
      }
      if (this.state.tickCount % 20 === 1) {
        void refreshMarketNewsDigest();
      }

      if (this.state.status === 'DEADMAN_LOCK') {
        const clock = this.getIstClock();
        if (
          clock.totalMins >= 8 * 60 + 45 &&
          clock.totalMins <= 15 * 60 + 30 &&
          this.lastDeadmanNoticeIstDate !== clock.istDateStr
        ) {
          this.lastDeadmanNoticeIstDate = clock.istDateStr;
          void sendTelegramAlert(
            `BOT LOCKED (DEADMAN_LOCK): ${this.state.statusReason}. No trades or prompts will execute until unlocked.`
          );
        }
        return;
      }
      if (this.state.status === 'HALTED_DAILY_LOSS') {
        return;
      }
      if (this.state.status === 'PAUSED' && this.state.positions.length === 0) {
        if (!getUpstoxAccessToken()) {
          this.maybeSendScheduledTokenPrompt();
        }
        return;
      }

      if (!getUpstoxAccessToken()) {
        const prevStatus = this.state.status;
        if (session.isWeekend || session.isHoliday) {
          this.state.status = 'AWAITING_MARKET_OPEN';
          this.state.statusReason = session.isHoliday
            ? `NSE Holiday (${session.holidayName}) — AI Agents active 24/7 for watchlist prep; Upstox token & live CNC trading resume next trading morning (03:35 AM / 09:15 AM IST).`
            : 'Weekend Market Closure (Sat/Sun) — AI Agents active 24/7 for Monday watchlist prep; Upstox token & live CNC trading resume Monday (03:35 AM / 09:15 AM IST).';
        } else {
          this.state.status = 'AWAITING_UPSTOX_TOKEN';
          this.state.statusReason =
            'Waiting for daily Upstox token. Scheduled 03:35 AM / 05:00 AM / 08:45 AM IST WhatsApp approval active (zero repeat spam after approval).';
          this.maybeSendScheduledTokenPrompt();
        }
        if (prevStatus !== this.state.status || this.state.tickCount % 20 === 0) {
          this.persistState();
        }
        return;
      }

      if (this.state.status === 'AWAITING_UPSTOX_TOKEN') {
        this.maybeSendScheduledTokenPrompt();
      }

      // If market is closed (weekend, holiday, pre-open, post-close): sync every 15s so UPI deposits reflect quickly
      if (!session.canExecuteOrders && session.phase !== 'SQUAREOFF_WINDOW') {
        if (this.state.upstoxLiveBalanceInr === null || this.state.tickCount % 5 === 1) {
          const syncRes = await this.syncUpstoxAccountAndQuotes();
          if (!syncRes.ok && this.state.status === 'AWAITING_UPSTOX_TOKEN') {
            return;
          }
          if (syncRes.ok) {
            await this.warmUpUniverseIfNeeded(session.istDateStr);
          }
        }
        if (this.state.positions.length > 0) {
          await this.manageOpenPositionsAndBreakers(false);
        }
        const prevStatus = this.state.status;
        if (this.state.status !== 'PAUSED' && this.state.status !== 'AWAITING_UPSTOX_TOKEN') {
          this.state.status = 'AWAITING_MARKET_OPEN';
          this.state.statusReason = session.isHoliday
            ? `NSE Holiday (${session.holidayName}). Live trading resumes next NSE trading day at 09:15 IST.`
            : session.isWeekend
              ? 'Weekend market closure (Sat/Sun). Live trading resumes Monday 09:15 IST.'
              : `Market ${session.phase}. Live Upstox orders armed for 09:15–${this.state.guardrails.autoSquareoffIst} IST.`;
        }
        if (prevStatus !== this.state.status || this.state.tickCount % 20 === 0) {
          this.persistState();
        }
        return;
      }

      // Pull live quotes & warm up daily/intraday candle history during active NSE market hours
      const liveSyncRes = await this.syncUpstoxAccountAndQuotes();
      if (!liveSyncRes.ok && this.state.status === 'AWAITING_UPSTOX_TOKEN') {
        this.persistState();
        return;
      }
      if (liveSyncRes.ok) {
        await this.warmUpUniverseIfNeeded(session.istDateStr);
      }

      if (this.state.status === 'PAUSED') {
        // Keep entries paused while still monitoring stops/targets/15:05 squareoff below
      } else if (session.phase === 'SQUAREOFF_WINDOW') {
        this.state.status = 'SQUAREOFF_WINDOW';
        this.state.statusReason = `${this.state.guardrails.autoSquareoffIst} IST MIS auto-squareoff window active (exiting before broker RMS cutoff).`;
      } else if (
        this.state.status === 'COOLDOWN' &&
        this.state.cooldownUntil &&
        Date.now() >= new Date(this.state.cooldownUntil).getTime()
      ) {
        this.state.status = 'RUNNING';
        this.state.cooldownUntil = null;
        this.state.consecutiveLosses = 0;
        this.state.statusReason = 'Cooldown elapsed; autonomous Upstox execution active.';
      } else if (
        this.state.status === 'AWAITING_UPSTOX_TOKEN' ||
        this.state.status === 'AWAITING_MARKET_OPEN' ||
        this.state.status === 'SQUAREOFF_WINDOW'
      ) {
        this.state.status = 'RUNNING';
        this.state.statusReason = 'Live NSE session active — autonomous Upstox execution running.';
      }

      // Prioritize exit stops, targets, and 15:00 IST squareoff BEFORE any AI supervisor call
      const safeToTrade = await this.manageOpenPositionsAndBreakers(
        session.phase === 'SQUAREOFF_WINDOW'
      );

      // Automatically run Quant Regime Supervisor every 60s (built-in deterministic engine needs zero API keys; optional Gemini upgrade if key present)
      if (
        safeToTrade &&
        this.state.status === 'RUNNING' &&
        Date.now() - this.lastAiRunMs >= 60_000
      ) {
        try {
          await this.triggerAiSupervisor();
        } catch {
          // Non-fatal; 11-gate risk firewall still guards capital
        }
      }

      if (safeToTrade && this.state.status === 'RUNNING') {
        await this.evaluateNewEntries(session.canExecuteOrders, session.indiaVix);
      }

      if (this.state.tickCount % 10 === 0 || this.state.equityCurve.length <= 1) {
        const eq = this.computeEquityMetrics();
        const ddNow =
          this.state.peakEquityInr > 0
            ? round2(
                ((this.state.peakEquityInr - eq.currentEquity) / this.state.peakEquityInr) * 100
              )
            : 0;
        this.state.equityCurve.push({
          timestamp: this.state.lastTickAt,
          label: session.istTimeStr.slice(0, 5),
          equityInr: eq.currentEquity,
          drawdownPct: ddNow,
          survivalFloorInr: eq.survivalFloor,
        });
        if (this.state.equityCurve.length > 160) {
          this.state.equityCurve.shift();
        }
      }

      this.persistState();
    } catch (err) {
      // Self-healing: record transient runtime error and keep the autonomous 3s daemon alive
      this.state.upstoxAccountError =
        err instanceof Error ? err.message : 'Transient engine tick error recovered.';
      this.persistState();
    } finally {
      this.isStepping = false;
    }
  }

  private async evaluateNewEntries(
    canExecuteOrders: boolean,
    indiaVix: number
  ): Promise<void> {
    if (this.state.positions.length >= this.state.guardrails.maxOpenPositions) {
      return;
    }
    const isCncSwingMode = this.state.guardrails.productType === 'CNC';

    // Timing gate: avoid 09:15–09:19 opening noise; CNC swings can enter up to 15:24 IST, MIS cuts off 10m before autoSquareoffIst
    const istParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const hh = Number(istParts.find((p) => p.type === 'hour')?.value || '0');
    const mm = Number(istParts.find((p) => p.type === 'minute')?.value || '0');
    const nowMins = hh * 60 + mm;
    const [sqH, sqM] = this.state.guardrails.autoSquareoffIst.split(':').map(Number);
    const sqMins = (Number.isFinite(sqH) ? sqH : 15) * 60 + (Number.isFinite(sqM) ? sqM : 0);
    const entryCutoffMins = isCncSwingMode ? 15 * 60 + 24 : sqMins - 10;
    if (canExecuteOrders && (nowMins < 9 * 60 + 20 || nowMins >= entryCutoffMins)) {
      return;
    }

    const eq = this.computeEquityMetrics();
    const aiScalar = this.state.aiAutoApply ? this.state.aiThrottleMultiplier : 1.0;
    const niftyChg =
      this.state.niftyBase > 0
        ? ((this.state.nifty50 - this.state.niftyBase) / this.state.niftyBase) * 100
        : 0;

    // 1. Optional NIFTY Index Option Buying (disabled by default in CNC swing mode)
    if (!isCncSwingMode && this.state.guardrails.allowIndexOptions === true) {
      const liveTickersTotal = Math.max(12, this.state.tickers.filter((t) => t.ltp > 0).length);
      const minBreadth = Math.max(5, Math.round(liveTickersTotal * 0.42));
      const strongBreadth = Math.max(7, Math.round(liveTickersTotal * 0.58));

      const bearishBreadth = this.state.tickers.filter(
        (t) => t.ltp > 0 && t.ltp < t.vwap && t.ema9 < t.ema21
      ).length;
      const bullishBreadth = this.state.tickers.filter(
        (t) => t.ltp > 0 && t.ltp > t.vwap && t.ema9 > t.ema21
      ).length;

      let optionBias: 'CE' | 'PE' | null = null;
      if (niftyChg <= -0.45 && bearishBreadth >= minBreadth) {
        optionBias = 'PE';
      } else if (niftyChg >= 0.45 && bullishBreadth >= minBreadth) {
        optionBias = 'CE';
      }

      if (optionBias) {
        const maxBudget = eq.currentEquity * (this.state.guardrails.maxSingleStockWeightPct / 100);
        const optRes = await fetchAffordableNiftyOption(optionBias, maxBudget);
        if (optRes.ok && optRes.option) {
          const opt = optRes.option;
          const stopDistance = round2(Math.max(opt.ltp * 0.18, 5));
          const targetDistance = round2(stopDistance * 2.0);
          const stopLoss = round2(Math.max(1, opt.ltp - stopDistance));
          const takeProfit = round2(opt.ltp + targetDistance);
          const instType: InstrumentType = optionBias === 'CE' ? 'OPTION_CE' : 'OPTION_PE';
          const optConfidence = Math.min(
            94,
            Math.round(
              76 +
                (Math.abs(niftyChg) >= 0.65 ? 8 : 0) +
                (optionBias === 'CE' && bullishBreadth >= strongBreadth ? 6 : 0) +
                (optionBias === 'PE' && bearishBreadth >= strongBreadth ? 6 : 0)
            )
          );
          const optConvictionBudget =
            eq.availableMargin *
            (optConfidence >= 82 ? 1.0 : Math.min(0.9, 0.45 + (optConfidence - 65) * 0.02)) *
            aiScalar;
          const requestedLots = Math.max(
            1,
            Math.floor(optConvictionBudget / Math.max(1, opt.ltp * opt.lotSize))
          );
          const optRequestedQty = requestedLots * opt.lotSize;

          const optTicker: MarketTickerSnapshot = {
            symbol: opt.tradingSymbol,
            name: opt.tradingSymbol,
            sector: 'Banking',
            instrumentKey: opt.instrumentKey,
            ltp: opt.ltp,
            open: opt.ltp,
            high: opt.ltp,
            low: opt.ltp,
            prevClose: opt.ltp,
            changePct: niftyChg,
            vwap: opt.ltp,
            atr14: stopDistance,
            rsi14: 50,
            zScore: 0,
            rvol: 1.5,
            ema9: opt.ltp,
            ema21: opt.ltp,
            signal: 'ORB_VWAP',
            signalSide: 'BUY',
            signalConfidence: optConfidence,
            lastQuoteAt: new Date().toISOString(),
          };

          const riskResult = evaluatePreTradeRisk({
            engineStatus: this.state.status,
            guardrails: this.state.guardrails,
            ticker: optTicker,
            instrumentType: instType,
            lotSize: opt.lotSize,
            side: 'BUY',
            requestedQty: optRequestedQty,
            stopLossPrice: stopLoss,
            takeProfitPrice: takeProfit,
            strategyId: 'ORB_VWAP',
            currentEquityInr: eq.currentEquity,
            peakEquityInr: this.state.peakEquityInr,
            availableMarginInr: eq.availableMargin,
            dailyPnlInr: this.state.dailyPnlInr + eq.unrealizedPnl,
            openPositions: this.state.positions,
            recentOrderTimestamps: this.recentOrderTimestamps,
            indiaVix,
            canExecuteOrders,
            signalConfidence: optConfidence,
            tradedTodaySymbols: this.getTodayTradedSymbols(),
            heldDematSymbols: Array.from(this.heldDematSymbols),
          });

          this.addRiskAudit({
            symbol: opt.tradingSymbol,
            side: 'BUY',
            requestedQty: optRequestedQty,
            approvedQty: riskResult.approvedQty,
            strategyId: 'ORB_VWAP',
            decision: riskResult.decision,
            rule: riskResult.rule,
            reason: riskResult.reason,
          });

          if (riskResult.approved && riskResult.approvedQty >= opt.lotSize) {
            const fill = await executeLiveUpstoxOrder({
              symbol: opt.tradingSymbol,
              instrumentToken: opt.instrumentKey,
              instrumentType: instType,
              exchange: 'NSE',
              side: 'BUY',
              qty: riskResult.approvedQty,
              referencePrice: opt.ltp,
              productType: this.state.guardrails.productType,
            });

            if (fill.status === 'COMPLETE') {
              this.recentOrderTimestamps.push(Date.now());
              this.state.positions.push({
                id: fill.orderId,
                symbol: opt.tradingSymbol,
                instrumentKey: opt.instrumentKey,
                instrumentType: instType,
                lotSize: opt.lotSize,
                sector: 'Banking',
                side: 'BUY',
                qty: fill.qty,
                entryPrice: fill.executedPrice,
                currentPrice: fill.executedPrice,
                stopLoss,
                trailingStop: null,
                takeProfit,
                strategyId: 'ORB_VWAP',
                productType: this.state.guardrails.productType,
                entryChargesInr: fill.chargesInr,
                unrealizedPnlInr: round2(-fill.chargesInr),
                riskAmountInr: round2(Math.abs(fill.executedPrice - stopLoss) * fill.qty),
                openedAt: new Date().toISOString(),
              });
              void sendTelegramAlert(
                `BUY FILLED (${instType}): ${fill.qty} ${opt.tradingSymbol} @ ₹${fill.executedPrice.toFixed(2)} | SL ₹${stopLoss.toFixed(1)} | Target ₹${takeProfit.toFixed(1)}`
              );
              return;
            }
          }
        }
      }
    }

    // 2. Evaluate Long-Only Equity BUY signals (CNC Institutional Swing OR MIS Intraday; zero short-selling, zero duplicate Demat holdings)
    if (Date.now() < this.marginCooldownUntilMs) return;

    const liveEq = this.computeEquityMetrics();
    const effectiveAvailNow =
      this.state.upstoxLiveBalanceInr !== null
        ? Math.min(liveEq.availableMargin, this.state.upstoxLiveBalanceInr)
        : liveEq.availableMargin;

    const candidates = this.state.tickers
      .filter(
        (t) =>
          t.ltp > 0 &&
          t.ltp <= effectiveAvailNow * 0.98 &&
          t.signal !== null &&
          t.signalSide === 'BUY' &&
          !this.heldDematSymbols.has(t.symbol.toUpperCase())
      )
      .sort((a, b) => b.signalConfidence - a.signalConfidence);

    if (candidates.length === 0) return;

    // Fetch live Demat holdings one extra time right before placing any buy order to guarantee zero cross-day duplicates
    if (isCncSwingMode) {
      const freshHoldings = await fetchUpstoxHoldings();
      if (freshHoldings.ok) {
        this.heldDematSymbols.clear();
        for (const h of freshHoldings.holdings) {
          if (h.totalQty > 0) this.heldDematSymbols.add(h.symbol.toUpperCase());
        }
      }
    }

    for (const top of candidates.slice(0, 12)) {
      if (this.state.positions.length >= this.state.guardrails.maxOpenPositions) {
        break;
      }
      if (this.heldDematSymbols.has(top.symbol.toUpperCase())) {
        continue;
      }
      if (Date.now() < (this.orderRejectedUntilMs.get(top.symbol) ?? 0)) {
        continue;
      }

      const eqNow = this.computeEquityMetrics();
      const effectiveAvailableMargin =
        this.state.upstoxLiveBalanceInr !== null
          ? Math.min(eqNow.availableMargin, this.state.upstoxLiveBalanceInr)
          : eqNow.availableMargin;
      if (effectiveAvailableMargin < top.ltp) {
        continue;
      }

      const strat = this.state.strategies.find((s) => s.id === top.signal);
      if (!strat || !strat.enabled || top.signalConfidence < strat.minConfidence) {
        continue;
      }

      if (niftyChg <= -1.2 && strat.id !== 'MEAN_REVERSION') {
        this.addRiskAudit({
          symbol: top.symbol,
          side: 'BUY',
          requestedQty: 0,
          approvedQty: 0,
          strategyId: strat.id,
          decision: 'THROTTLED',
          rule: 'NIFTY_SELLOFF_GUARD',
          reason: `Blocked LONG ${top.symbol} (${strat.id}) because NIFTY 50 is down ${niftyChg.toFixed(2)}%.`,
        });
        continue;
      }

      if (
        this.state.aiAutoApply &&
        this.state.aiSupervisor &&
        this.state.aiSupervisor.vetoedSymbols.includes(top.symbol)
      ) {
        const lastVetoMs = this.lastSupVetoAuditMs.get(top.symbol) ?? 0;
        if (Date.now() - lastVetoMs >= 180_000) {
          this.lastSupVetoAuditMs.set(top.symbol, Date.now());
          this.addRiskAudit({
            symbol: top.symbol,
            side: 'BUY',
            requestedQty: 0,
            approvedQty: 0,
            strategyId: strat.id,
            decision: 'THROTTLED',
            rule: 'SUPERVISOR_VETO',
            reason: `Quant Regime Supervisor vetoed ${top.symbol} under ${this.state.aiSupervisor.regimeAssessment} regime.`,
          });
        }
        continue;
      }

      const symNews = getCachedMarketNewsDigest().symbolBias[top.symbol];
      if (symNews && symNews.score <= -2) {
        this.addRiskAudit({
          symbol: top.symbol,
          side: 'BUY',
          requestedQty: 0,
          approvedQty: 0,
          strategyId: strat.id,
          decision: 'THROTTLED',
          rule: 'NEWS_BEARISH_VETO',
          reason: `Bearish headline vetoed LONG ${top.symbol}: "${symNews.headline}"`,
        });
        continue;
      }

      // Mandatory Screener.in 20Y Institutional Research Gate for Swing Entries
      let dossierSummary = top.institutionalSummary;
      let dossierScore = top.institutionalScore;
      let dailyCandles = this.dailyCandlesMap.get(top.symbol);
      if (strat.id === 'SWING_BREAKOUT' || strat.id === 'SWING_PULLBACK' || isCncSwingMode) {
        if (!dailyCandles || dailyCandles.length < 60) {
          dailyCandles = await fetchDailySwingCandles(top.symbol);
          if (dailyCandles.length > 0) this.dailyCandlesMap.set(top.symbol, dailyCandles);
        }
        const dossier = await runInstitutionalResearch(top.symbol, top.ltp, true);
        if (!dossier || dossier.verdict !== 'BUY' || dossier.convictionScore < 7.0) {
          this.orderRejectedUntilMs.set(top.symbol, Date.now() + 300_000);
          this.addRiskAudit({
            symbol: top.symbol,
            side: 'BUY',
            requestedQty: 0,
            approvedQty: 0,
            strategyId: strat.id,
            decision: 'REJECTED',
            rule: 'SCREENER_INSTITUTIONAL_GATE',
            reason: dossier
              ? `Blocked ${top.symbol}: ${dossier.summaryLine}`
              : `Blocked ${top.symbol}: Screener.in fundamental dossier unavailable.`,
          });
          continue;
        }
        dossierScore = dossier.convictionScore;
        dossierSummary = dossier.summaryLine;
      }

      const side: OrderSide = 'BUY';
      const entryClock = this.getIstClock();
      let stopDistance: number;
      let targetDistance: number;

      if (strat.id === 'SWING_BREAKOUT' || strat.id === 'SWING_PULLBACK' || isCncSwingMode) {
        const tech = dailyCandles ? analyzeDailyTechnicalStructure(dailyCandles, top.ltp) : null;
        const dailyAtr = tech?.dailyAtr14 ?? Math.max(top.atr14 * 2, top.ltp * 0.024);
        stopDistance = Math.min(
          top.ltp * 0.075,
          Math.max(dailyAtr * strat.stopLossAtrMult, top.ltp * 0.055)
        );
        targetDistance = Math.max(dailyAtr * strat.targetAtrMult, top.ltp * 0.2);
      } else {
        const atrStopDistance = Math.max(top.atr14 * strat.stopLossAtrMult, top.ltp * 0.005);
        const or = this.openingRanges.get(top.symbol);
        stopDistance = atrStopDistance;
        if (
          strat.id === 'ORB_VWAP' &&
          or &&
          or.istDate === entryClock.istDateStr &&
          or.orMid > 0 &&
          or.orMid < top.ltp
        ) {
          const orMidDist = top.ltp - or.orMid;
          const maxBoundedOrStop = Math.max(atrStopDistance * 1.35, top.ltp * 0.02);
          const minBoundedOrStop = top.ltp * 0.004;
          if (orMidDist >= minBoundedOrStop) {
            stopDistance = Math.min(maxBoundedOrStop, orMidDist);
          }
        }
        targetDistance = Math.max(top.atr14 * strat.targetAtrMult, stopDistance * 1.85);
      }

      const stopLoss = round2(Math.max(1, top.ltp - stopDistance));
      const takeProfit = round2(top.ltp + targetDistance);

      let requestedQty: number;
      if (isCncSwingMode) {
        const slotShare =
          this.state.guardrails.maxOpenPositions > 1 && this.state.positions.length === 0
            ? 0.55
            : 0.92;
        const swingBudget = Math.min(
          effectiveAvailableMargin * 0.96,
          eqNow.currentEquity * slotShare * aiScalar
        );
        requestedQty = Math.max(1, Math.floor(swingBudget / top.ltp));
      } else {
        const pctRiskInr = eqNow.currentEquity * (this.state.guardrails.riskPerTradePct / 100);
        const clampedRiskInr =
          eqNow.currentEquity >= 4000
            ? Math.min(2000, Math.max(1000, pctRiskInr))
            : Math.max(250, pctRiskInr);
        const rawTargetRiskInr = clampedRiskInr * (strat.capitalWeightPct / 35) * aiScalar;
        const riskBasedQty = Math.max(1, Math.floor(rawTargetRiskInr / stopDistance));
        requestedQty = riskBasedQty;
        if (top.signalConfidence >= 80 && indiaVix < this.state.guardrails.vixThrottleThreshold) {
          const cashShare =
            Math.min(1.0, 0.55 + ((top.signalConfidence - 80) / 15) * 0.45) * aiScalar;
          const convictionQty = Math.floor((effectiveAvailableMargin * cashShare) / top.ltp);
          requestedQty = Math.max(riskBasedQty, convictionQty);
        }
      }

      const riskResult = evaluatePreTradeRisk({
        engineStatus: this.state.status,
        guardrails: this.state.guardrails,
        ticker: top,
        instrumentType: 'EQUITY',
        side,
        requestedQty,
        stopLossPrice: stopLoss,
        takeProfitPrice: takeProfit,
        strategyId: strat.id,
        currentEquityInr: eqNow.currentEquity,
        peakEquityInr: this.state.peakEquityInr,
        availableMarginInr: effectiveAvailableMargin,
        dailyPnlInr: this.state.dailyPnlInr + eqNow.unrealizedPnl,
        openPositions: this.state.positions,
        recentOrderTimestamps: this.recentOrderTimestamps,
        indiaVix,
        canExecuteOrders,
        signalConfidence: top.signalConfidence,
        tradedTodaySymbols: this.getTodayTradedSymbols(),
        heldDematSymbols: Array.from(this.heldDematSymbols),
      });

      this.addRiskAudit({
        symbol: top.symbol,
        side,
        requestedQty,
        approvedQty: riskResult.approvedQty,
        strategyId: strat.id,
        decision: riskResult.decision,
        rule: riskResult.rule,
        reason: riskResult.reason,
      });

      if (!riskResult.approved || riskResult.approvedQty < 1) {
        continue;
      }

      const tm = await runTimeMachineGate({
        symbol: top.symbol,
        strategyId: strat.id,
        entryPrice: top.ltp,
        stopLoss,
        takeProfit,
        qty: riskResult.approvedQty,
        productType: this.state.guardrails.productType,
        instrumentType: 'EQUITY',
        istDateStr: entryClock.istDateStr,
        istMinutesNow: entryClock.totalMins,
        squareoffMins: sqMins,
        dailyCandles,
      });

      if (!tm.allowed) {
        this.orderRejectedUntilMs.set(top.symbol, Date.now() + 180_000);
        this.addRiskAudit({
          symbol: top.symbol,
          side,
          requestedQty: riskResult.approvedQty,
          approvedQty: 0,
          strategyId: strat.id,
          decision: 'REJECTED',
          rule: 'TIME_MACHINE_ODDS_GATE',
          reason: tm.reason,
        });
        continue;
      }

      if (tm.checked) {
        this.addRiskAudit({
          symbol: top.symbol,
          side,
          requestedQty: riskResult.approvedQty,
          approvedQty: riskResult.approvedQty,
          strategyId: strat.id,
          decision: 'APPROVED',
          rule: 'TIME_MACHINE_PASSED',
          reason: tm.reason,
        });
      }

      const fill = await executeLiveUpstoxOrder({
        symbol: top.symbol,
        instrumentType: 'EQUITY',
        exchange: 'NSE',
        side,
        qty: riskResult.approvedQty,
        referencePrice: top.ltp,
        productType: this.state.guardrails.productType,
      });

      if (fill.status !== 'COMPLETE') {
        this.orderRejectedUntilMs.set(top.symbol, Date.now() + 180_000);
        if (/need to add|insufficient|margin/i.test(fill.message)) {
          this.marginCooldownUntilMs = Date.now() + 60_000;
        }
        this.addRiskAudit({
          symbol: top.symbol,
          side,
          requestedQty: riskResult.approvedQty,
          approvedQty: 0,
          strategyId: strat.id,
          decision: 'REJECTED',
          rule: 'UPSTOX_EXECUTION_REJECTED',
          reason: fill.message,
        });
        continue;
      }

      this.recentOrderTimestamps.push(Date.now());
      this.heldDematSymbols.add(top.symbol.toUpperCase());
      this.state.positions.push({
        id: fill.orderId,
        symbol: top.symbol,
        instrumentKey: top.instrumentKey,
        instrumentType: 'EQUITY',
        sector: top.sector,
        side,
        qty: fill.qty,
        entryPrice: fill.executedPrice,
        currentPrice: fill.executedPrice,
        stopLoss,
        trailingStop: null,
        takeProfit,
        strategyId: strat.id,
        productType: this.state.guardrails.productType,
        entryChargesInr: fill.chargesInr,
        unrealizedPnlInr: round2(-fill.chargesInr),
        riskAmountInr: round2(Math.abs(fill.executedPrice - stopLoss) * fill.qty),
        highestPriceSeen: fill.executedPrice,
        institutionalScore: dossierScore,
        institutionalSummary: dossierSummary,
        openedAt: new Date().toISOString(),
      });
      void sendTelegramAlert(
        `AUTO-BUY ${this.state.guardrails.productType} EXECUTED (${strat.id})\n${top.symbol} x ${fill.qty} shares @ ₹${fill.executedPrice.toFixed(2)}\nStop Loss: ₹${stopLoss.toFixed(1)} | Swing Target: ₹${takeProfit.toFixed(1)}${
          dossierScore ? `\nScreener Conviction: ${dossierScore}/10 BUY` : ''
        }\n${this.state.guardrails.ddpiEnabled ? 'DDPI ON: Auto-sell armed.' : 'DDPI OFF: Bot will ping SELL NOW when target/stop hits.'}`
      );
    }
  }
}
