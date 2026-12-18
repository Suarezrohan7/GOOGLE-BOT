import type {
  BacktestResult,
  EquityPoint,
  GuardrailsConfig,
  StrategyConfig,
  StrategyId,
} from '../shared/types.ts';
import { calculateIndianTransactionCosts, round2 } from './indiaMarket.ts';
import { computeSurvivalFloor } from './riskEngine.ts';
import {
  analyzeDailyTechnicalStructure,
  evaluateDeterministicInstitutionalDossier,
  fetchDailySwingCandles,
  fetchScreenerFundamentals,
  type DailyCandle,
  type ScreenerFundamentalSnapshot,
} from './screenerResearch.ts';
import { lookupSwingSector, SWING_UNIVERSE } from './swingUniverse.ts';

export interface SwingPickPreview {
  symbol: string;
  sector: string;
  ltp: number;
  convictionScore: number;
  verdict: 'BUY' | 'HOLD' | 'AVOID';
  phase: string;
  swingSetup: 'SWING_BREAKOUT' | 'SWING_PULLBACK' | null;
  stopLossInr: number;
  targetInr: number;
  summaryLine: string;
}

export interface SwingBacktestReport extends BacktestResult {
  topCurrentPicks: SwingPickPreview[];
  sampleTrades: Array<{
    symbol: string;
    strategyId: StrategyId;
    entryDate: string;
    exitDate: string;
    qty: number;
    entryPrice: number;
    exitPrice: number;
    netPnlInr: number;
    returnPct: number;
    exitReason: string;
    convictionScore: number;
  }>;
}

const DEFAULT_SWING_TEST_SYMBOLS = [
  'CHENNPETRO',
  'RBLBANK',
  'CDSL',
  'BEL',
  'HAL',
  'SUZLON',
  'IRCTC',
  'RVNL',
  'IRFC',
  'RECLTD',
  'PFC',
  'TATAPOWER',
  'JSWENERGY',
  'FEDERALBNK',
  'BANKBARODA',
  'PNB',
  'CANBK',
  'ASHOKLEY',
  'EXIDEIND',
  'KPITTECH',
  'NMDC',
  'NATIONALUM',
  'VEDL',
  'SBIN',
  'INFY',
  'AXISBANK',
  'ICICIBANK',
  'TMPV',
  'COALINDIA',
  'NTPC',
];

export async function runSwingBacktest(options: {
  days?: number;
  capitalInr?: number;
  symbols?: string[];
  guardrails: GuardrailsConfig;
  strategies: StrategyConfig[];
}): Promise<SwingBacktestReport> {
  const days = Math.min(250, Math.max(45, Math.round(options.days || 180)));
  const startingCapital = Math.max(
    1000,
    round2(options.capitalInr || options.guardrails.allocatedCapitalInr || 9500)
  );
  const symbolPool =
    options.symbols && options.symbols.length > 0
      ? options.symbols.map((s) => s.toUpperCase())
      : DEFAULT_SWING_TEST_SYMBOLS;

  const candlesMap = new Map<string, DailyCandle[]>();
  const fundamentalsMap = new Map<string, ScreenerFundamentalSnapshot>();

  // Fetch 1Y daily NSE candles + live Screener.in institutional snapshots in small batches of 5
  const batchSize = 5;
  for (let i = 0; i < symbolPool.length; i += batchSize) {
    const batch = symbolPool.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (sym) => {
        const [candles, fund] = await Promise.all([
          fetchDailySwingCandles(sym),
          fetchScreenerFundamentals(sym),
        ]);
        if (candles.length >= 90) {
          candlesMap.set(sym, candles);
        }
        if (fund) {
          fundamentalsMap.set(sym, fund);
        }
      })
    );
  }

  // Pick a symbol with complete calendar dates
  let referenceCandles: DailyCandle[] = [];
  for (const list of candlesMap.values()) {
    if (list.length > referenceCandles.length) referenceCandles = list;
  }
  if (referenceCandles.length < 70) {
    throw new Error('Insufficient 1-year daily NSE candles fetched for swing backtest.');
  }

  const startIdx = Math.max(60, referenceCandles.length - days);
  const referenceDates = referenceCandles.slice(startIdx).map((c) => c.date);

  // Build date -> bar lookup per symbol
  const dateIndexMap = new Map<string, Map<string, number>>();
  for (const [sym, list] of candlesMap.entries()) {
    const m = new Map<string, number>();
    list.forEach((c, idx) => m.set(c.date, idx));
    dateIndexMap.set(sym, m);
  }

  // Pre-compute top current institutional BUY picks affordable within startingCapital
  const topCurrentPicks: SwingPickPreview[] = [];
  for (const sym of symbolPool) {
    const candles = candlesMap.get(sym);
    const fund = fundamentalsMap.get(sym);
    if (!candles || !fund) continue;
    const tech = analyzeDailyTechnicalStructure(candles);
    if (!tech || tech.ltp <= 0 || tech.ltp > startingCapital * 0.96) continue;
    const sector = lookupSwingSector(sym);
    const dossier = evaluateDeterministicInstitutionalDossier(fund, tech, sector);
    if (dossier.verdict === 'BUY' || (tech.swingSetup && dossier.convictionScore >= 6.4)) {
      const stopDist = Math.min(
        tech.ltp * 0.075,
        Math.max(tech.dailyAtr14 * 2.2, tech.ltp * 0.055)
      );
      const targetDist = Math.max(tech.dailyAtr14 * 6.0, tech.ltp * 0.2);
      topCurrentPicks.push({
        symbol: sym,
        sector,
        ltp: tech.ltp,
        convictionScore: dossier.convictionScore,
        verdict: dossier.verdict,
        phase: tech.phase,
        swingSetup: tech.swingSetup,
        stopLossInr: round2(tech.ltp - stopDist),
        targetInr: round2(tech.ltp + targetDist),
        summaryLine: dossier.summaryLine,
      });
    }
  }
  topCurrentPicks.sort((a, b) => b.convictionScore - a.convictionScore);

  interface SimOpenPos {
    symbol: string;
    strategyId: StrategyId;
    entryDate: string;
    qty: number;
    entryPrice: number;
    stopLoss: number;
    trailingStop: number | null;
    takeProfit: number;
    highestHigh: number;
    entryChargesInr: number;
    dailyAtr: number;
    convictionScore: number;
  }

  let cashInr = startingCapital;
  let peakEquity = startingCapital;
  let maxDrawdownPct = 0;
  let totalCharges = 0;
  let totalTrades = 0;
  let wins = 0;
  let grossProfitSum = 0;
  let grossLossSum = 0;
  let rejectedByRiskCount = 0;
  let survived = true;
  let survivalStatusReason =
    'All multi-day CNC survival & Screener.in institutional gates held across real 1Y NSE daily candles.';

  const openPositions: SimOpenPos[] = [];
  const sampleTrades: SwingBacktestReport['sampleTrades'] = [];

  const stratStats: Record<
    StrategyId,
    { name: string; trades: number; wins: number; netPnl: number }
  > = {
    SWING_BREAKOUT: { name: 'Screener Swing Breakout (CNC)', trades: 0, wins: 0, netPnl: 0 },
    SWING_PULLBACK: { name: 'Screener Swing Pullback (CNC)', trades: 0, wins: 0, netPnl: 0 },
    ORB_VWAP: { name: 'ORB + VWAP Momentum', trades: 0, wins: 0, netPnl: 0 },
    MEAN_REVERSION: { name: 'Bollinger Z-Score Reversion', trades: 0, wins: 0, netPnl: 0 },
    PAIRS_SPREAD: { name: 'Sector Pairs Spread', trades: 0, wins: 0, netPnl: 0 },
  };

  const maxSlots = Math.max(1, Math.min(3, options.guardrails.maxOpenPositions || 2));
  const maxWeightPct = Math.max(40, Math.min(95, options.guardrails.maxSingleStockWeightPct || 90));
  const enabledSet = new Set(options.strategies.filter((s) => s.enabled).map((s) => s.id));
  const useBreakout = enabledSet.has('SWING_BREAKOUT') || enabledSet.size === 0;
  const usePullback = enabledSet.has('SWING_PULLBACK') || enabledSet.size === 0;

  const dailyReturns: number[] = [];
  const equityCurve: EquityPoint[] = [
    {
      timestamp: referenceDates[0],
      label: referenceDates[0].slice(5),
      equityInr: round2(startingCapital),
      drawdownPct: 0,
      survivalFloorInr: computeSurvivalFloor(
        peakEquity,
        options.guardrails.maxTotalDrawdownPct,
        startingCapital
      ),
    },
  ];

  const markPortfolioEquity = (date: string): number => {
    let holdingsVal = 0;
    for (const p of openPositions) {
      const candles = candlesMap.get(p.symbol);
      const idx = dateIndexMap.get(p.symbol)?.get(date);
      const closePx = idx !== undefined && candles ? candles[idx].close : p.entryPrice;
      holdingsVal += closePx * p.qty;
    }
    return round2(cashInr + holdingsVal);
  };

  for (let dIdx = 0; dIdx < referenceDates.length; dIdx++) {
    if (!survived) break;
    const date = referenceDates[dIdx];
    const prevEquity = markPortfolioEquity(dIdx > 0 ? referenceDates[dIdx - 1] : date);
    const survivalFloor = computeSurvivalFloor(
      peakEquity,
      options.guardrails.maxTotalDrawdownPct,
      startingCapital
    );

    // 1. Manage open CNC swing holdings first (Stops, Trailing Stops after +5%, Targets)
    for (let pIdx = openPositions.length - 1; pIdx >= 0; pIdx--) {
      const pos = openPositions[pIdx];
      const candles = candlesMap.get(pos.symbol);
      const idx = dateIndexMap.get(pos.symbol)?.get(date);
      if (!candles || idx === undefined) continue;

      const bar = candles[idx];
      pos.highestHigh = Math.max(pos.highestHigh, bar.high);

      // Trail stop up only once >= +8.5% unrealized so winners aren't choked at +5%
      if (pos.highestHigh >= pos.entryPrice * 1.085) {
        const techNow = analyzeDailyTechnicalStructure(candles.slice(0, idx + 1));
        const sma50Floor = techNow ? techNow.sma50 * 0.988 : pos.entryPrice * 1.02;
        const isBigWinner = pos.highestHigh >= pos.entryPrice * 1.15;
        const atrMult = isBigWinner ? 2.0 : 2.5;
        const pctTrail = isBigWinner ? pos.highestHigh * 0.945 : pos.highestHigh * 0.935;
        const minLock = isBigWinner ? pos.entryPrice * 1.09 : pos.entryPrice * 1.025;
        const atrTrail = pos.highestHigh - pos.dailyAtr * atrMult;
        const trail = round2(Math.max(minLock, Math.min(pctTrail, atrTrail), sma50Floor));
        pos.trailingStop = pos.trailingStop === null ? trail : Math.max(pos.trailingStop, trail);
      }

      const activeStop = pos.trailingStop ?? pos.stopLoss;
      let exitPx: number | null = null;
      let exitReason = '';

      if (bar.low <= activeStop) {
        exitPx = Math.min(bar.open, activeStop);
        exitReason = pos.trailingStop !== null ? 'TRAILING_STOP' : 'STOP_LOSS';
      } else if (bar.high >= pos.takeProfit) {
        exitPx = Math.max(bar.open, pos.takeProfit);
        exitReason = 'TAKE_PROFIT';
      }

      if (exitPx !== null) {
        const exitCost = calculateIndianTransactionCosts(
          exitPx,
          pos.qty,
          'SELL',
          'CNC',
          'EQUITY'
        ).totalChargesInr;
        const grossPnl = round2((exitPx - pos.entryPrice) * pos.qty);
        const roundFees = round2(pos.entryChargesInr + exitCost);
        const netPnl = round2(grossPnl - roundFees);

        cashInr = round2(cashInr + exitPx * pos.qty - exitCost);
        totalCharges = round2(totalCharges + exitCost);
        totalTrades++;

        stratStats[pos.strategyId].trades++;
        stratStats[pos.strategyId].netPnl = round2(stratStats[pos.strategyId].netPnl + netPnl);
        if (netPnl > 0) {
          wins++;
          stratStats[pos.strategyId].wins++;
          grossProfitSum += netPnl;
        } else {
          grossLossSum += Math.abs(netPnl);
        }

        sampleTrades.push({
          symbol: pos.symbol,
          strategyId: pos.strategyId,
          entryDate: pos.entryDate,
          exitDate: date,
          qty: pos.qty,
          entryPrice: round2(pos.entryPrice),
          exitPrice: round2(exitPx),
          netPnlInr: netPnl,
          returnPct: round2(((exitPx - pos.entryPrice) / pos.entryPrice) * 100),
          exitReason,
          convictionScore: pos.convictionScore,
        });

        openPositions.splice(pIdx, 1);
      }
    }

    // 2. Evaluate new Long-Only CNC entries on remaining slots (NEVER short-sell, NEVER duplicate open symbol)
    if (openPositions.length < maxSlots && cashInr >= 400) {
      const scoredEntries: Array<{
        symbol: string;
        strategyId: 'SWING_BREAKOUT' | 'SWING_PULLBACK';
        entryPrice: number;
        stopLoss: number;
        takeProfit: number;
        dailyAtr: number;
        convictionScore: number;
      }> = [];

      const totalEquityNow = markPortfolioEquity(date);

      for (const sym of symbolPool) {
        if (openPositions.some((p) => p.symbol === sym)) continue;
        const candles = candlesMap.get(sym);
        const fund = fundamentalsMap.get(sym);
        const idx = dateIndexMap.get(sym)?.get(date);
        if (!candles || !fund || idx === undefined || idx < 60) continue;

        const bar = candles[idx];
        if (bar.close <= 0 || bar.close > cashInr * 0.98) continue;

        const tech = analyzeDailyTechnicalStructure(candles.slice(0, idx + 1));
        if (!tech || !tech.swingSetup) continue;
        if (tech.swingSetup === 'SWING_BREAKOUT' && !useBreakout) continue;
        if (tech.swingSetup === 'SWING_PULLBACK' && !usePullback) continue;

        const sector = lookupSwingSector(sym);
        const dossier = evaluateDeterministicInstitutionalDossier(fund, tech, sector);
        if (dossier.verdict !== 'BUY' || dossier.convictionScore < 7.0) {
          rejectedByRiskCount++;
          continue;
        }

        const stopDist = Math.min(
          bar.close * 0.075,
          Math.max(tech.dailyAtr14 * 2.2, bar.close * 0.055)
        );
        const targetDist = Math.max(tech.dailyAtr14 * 6.0, bar.close * 0.2);

        scoredEntries.push({
          symbol: sym,
          strategyId: tech.swingSetup,
          entryPrice: bar.close,
          stopLoss: round2(bar.close - stopDist),
          takeProfit: round2(bar.close + targetDist),
          dailyAtr: tech.dailyAtr14,
          convictionScore: dossier.convictionScore,
        });
      }

      scoredEntries.sort((a, b) => b.convictionScore - a.convictionScore);

      for (const cand of scoredEntries) {
        if (openPositions.length >= maxSlots) break;
        const maxNotional = Math.min(cashInr * 0.97, totalEquityNow * (maxWeightPct / 100));
        const slotBudget =
          maxSlots > 1 && openPositions.length === 0
            ? Math.min(maxNotional, totalEquityNow * 0.55)
            : maxNotional;
        const qty = Math.floor(slotBudget / cand.entryPrice);
        if (qty < 1) {
          rejectedByRiskCount++;
          continue;
        }

        const entryCost = calculateIndianTransactionCosts(
          cand.entryPrice,
          qty,
          'BUY',
          'CNC',
          'EQUITY'
        ).totalChargesInr;
        if (cand.entryPrice * qty + entryCost > cashInr) {
          rejectedByRiskCount++;
          continue;
        }

        cashInr = round2(cashInr - (cand.entryPrice * qty + entryCost));
        totalCharges = round2(totalCharges + entryCost);
        openPositions.push({
          symbol: cand.symbol,
          strategyId: cand.strategyId,
          entryDate: date,
          qty,
          entryPrice: cand.entryPrice,
          stopLoss: cand.stopLoss,
          trailingStop: null,
          takeProfit: cand.takeProfit,
          highestHigh: cand.entryPrice,
          entryChargesInr: entryCost,
          dailyAtr: cand.dailyAtr,
          convictionScore: cand.convictionScore,
        });
      }
    }

    const eqNow = markPortfolioEquity(date);
    if (eqNow > peakEquity) peakEquity = eqNow;
    const ddNow = peakEquity > 0 ? ((peakEquity - eqNow) / peakEquity) * 100 : 0;
    if (ddNow > maxDrawdownPct) maxDrawdownPct = ddNow;

    const dayRet = prevEquity > 0 ? (eqNow - prevEquity) / prevEquity : 0;
    dailyReturns.push(dayRet);

    equityCurve.push({
      timestamp: date,
      label: date.slice(5),
      equityInr: round2(eqNow),
      drawdownPct: round2(ddNow),
      survivalFloorInr: computeSurvivalFloor(
        peakEquity,
        options.guardrails.maxTotalDrawdownPct,
        startingCapital
      ),
    });

    if (survivalFloor > 0 && eqNow <= survivalFloor) {
      survived = false;
      survivalStatusReason = `${date}: Equity ₹${eqNow.toFixed(0)} breached survival floor ₹${survivalFloor.toFixed(0)}.`;
      break;
    }
  }

  // Mark-to-market any remaining open CNC swing position at last simulated day close
  const lastDate = referenceDates[referenceDates.length - 1];
  for (const pos of openPositions) {
    const candles = candlesMap.get(pos.symbol);
    const idx = dateIndexMap.get(pos.symbol)?.get(lastDate);
    const closePx =
      idx !== undefined && candles
        ? candles[idx].close
        : candles?.[candles.length - 1]?.close ?? pos.entryPrice;
    const exitCost = calculateIndianTransactionCosts(
      closePx,
      pos.qty,
      'SELL',
      'CNC',
      'EQUITY'
    ).totalChargesInr;
    const netPnl = round2((closePx - pos.entryPrice) * pos.qty - pos.entryChargesInr - exitCost);
    cashInr = round2(cashInr + closePx * pos.qty - exitCost);
    totalCharges = round2(totalCharges + exitCost);
    totalTrades++;
    stratStats[pos.strategyId].trades++;
    stratStats[pos.strategyId].netPnl = round2(stratStats[pos.strategyId].netPnl + netPnl);
    if (netPnl > 0) {
      wins++;
      stratStats[pos.strategyId].wins++;
      grossProfitSum += netPnl;
    } else {
      grossLossSum += Math.abs(netPnl);
    }
    sampleTrades.push({
      symbol: pos.symbol,
      strategyId: pos.strategyId,
      entryDate: pos.entryDate,
      exitDate: `${lastDate} (OPEN_MTM)`,
      qty: pos.qty,
      entryPrice: round2(pos.entryPrice),
      exitPrice: round2(closePx),
      netPnlInr: netPnl,
      returnPct: round2(((closePx - pos.entryPrice) / pos.entryPrice) * 100),
      exitReason: 'OPEN_MTM',
      convictionScore: pos.convictionScore,
    });
  }

  const finalEquity = round2(cashInr);
  const avgDailyRet =
    dailyReturns.reduce((acc, r) => acc + r, 0) / Math.max(1, dailyReturns.length);
  const variance =
    dailyReturns.reduce((acc, r) => acc + Math.pow(r - avgDailyRet, 2), 0) /
    Math.max(1, dailyReturns.length);
  const stdDev = Math.sqrt(variance);
  const sharpeRatio = stdDev > 0 ? round2((avgDailyRet / stdDev) * Math.sqrt(252)) : 0;
  const profitFactor =
    grossLossSum > 0 ? round2(grossProfitSum / grossLossSum) : grossProfitSum > 0 ? 9.99 : 0;

  return {
    daysSimulated: referenceDates.length,
    dataSource: 'UPSTOX_V3_HISTORICAL_CANDLES',
    startingCapitalInr: round2(startingCapital),
    endingCapitalInr: finalEquity,
    netReturnPct: round2(((finalEquity - startingCapital) / startingCapital) * 100),
    maxDrawdownPct: round2(maxDrawdownPct),
    survivalFloorInr: computeSurvivalFloor(
      peakEquity,
      options.guardrails.maxTotalDrawdownPct,
      startingCapital
    ),
    survived,
    survivalStatusReason,
    sharpeRatio,
    profitFactor,
    winRatePct: totalTrades > 0 ? round2((wins / totalTrades) * 100) : 0,
    totalTrades,
    rejectedByRiskCount,
    totalStatutoryChargesInr: round2(totalCharges),
    equityCurve,
    strategyBreakdown: (['SWING_BREAKOUT', 'SWING_PULLBACK'] as StrategyId[]).map((id) => ({
      strategyId: id,
      name: stratStats[id].name,
      trades: stratStats[id].trades,
      winRatePct:
        stratStats[id].trades > 0
          ? round2((stratStats[id].wins / stratStats[id].trades) * 100)
          : 0,
      netPnlInr: round2(stratStats[id].netPnl),
    })),
    topCurrentPicks: topCurrentPicks.slice(0, 10),
    sampleTrades: sampleTrades.slice(-20).reverse(),
  };
}

export function getSwingUniverseCount(): number {
  return SWING_UNIVERSE.length;
}
