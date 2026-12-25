import { useEffect, useState } from 'react';
import { ArrowRight, Bot, Brain, Download, RefreshCw, ShieldAlert } from 'lucide-react';
import type { BotStateSnapshot, MultiAgentBriefing, TradeRecord } from '../shared/types';
import { formatInr, formatSignedInr, formatSignedPct, formatTimeShort } from '../utils/format';
import { AlphaScatterPlot } from './AlphaScatterPlot';
import { EquityCurveChart } from './EquityCurveChart';

interface OverviewViewProps {
  state: BotStateSnapshot;
  aiLoading: boolean;
  aiError: string | null;
  onRunAiSupervisor: () => void;
  onToggleAiAutoApply: (enabled: boolean) => void;
  onSyncUpstox: () => Promise<string | null>;
}

export function OverviewView({
  state,
  aiLoading,
  aiError,
  onRunAiSupervisor,
  onToggleAiAutoApply,
  onSyncUpstox,
}: OverviewViewProps) {
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [historyTrades, setHistoryTrades] = useState<TradeRecord[]>([]);
  const [tradeFilter, setTradeFilter] = useState<'ALL' | 'WINS' | 'LOSSES'>('ALL');
  const [tradeSearch, setTradeSearch] = useState('');
  const [briefing, setBriefing] = useState<MultiAgentBriefing | null>(null);
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [briefingError, setBriefingError] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState('');
  const [tokenConnecting, setTokenConnecting] = useState(false);
  const [tokenStatusMsg, setTokenStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/trades/history?limit=250')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { trades?: TradeRecord[] } | null) => {
        if (active && Array.isArray(data?.trades)) {
          setHistoryTrades(data.trades);
        }
      })
      .catch(() => {
        // Non-fatal fallback to state.trades
      });
    return () => {
      active = false;
    };
  }, [state.trades.length]);

  const handleRunAgentBriefing = async (forceRefresh: boolean) => {
    setBriefingLoading(true);
    setBriefingError(null);
    try {
      const resp = await fetch('/api/agents/briefing', {
        method: forceRefresh ? 'POST' : 'GET',
      });
      const json = (await resp.json()) as {
        briefing?: MultiAgentBriefing;
        error?: string;
      };
      if (!resp.ok || !json.briefing) {
        setBriefingError(json?.error || 'Failed to run 3-Agent Swarm.');
      } else {
        setBriefing(json.briefing);
      }
    } catch (err) {
      setBriefingError(err instanceof Error ? err.message : 'Agent request error.');
    } finally {
      setBriefingLoading(false);
    }
  };

  const handleConnectTokenInBanner = async () => {
    const val = tokenInput.trim();
    if (!val) return;
    setTokenConnecting(true);
    setTokenStatusMsg(null);
    try {
      const resp = await fetch('/api/upstox/connect-manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: val }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        summary?: string;
        error?: string;
      };
      if (!resp.ok || !json.ok || json.error) {
        setTokenStatusMsg(json.error || 'Failed to connect Upstox token.');
        await onSyncUpstox();
      } else {
        setTokenInput('');
        setTokenStatusMsg(json.summary || 'Upstox connected and holdings synced!');
        await onSyncUpstox();
      }
    } catch (err) {
      setTokenStatusMsg(err instanceof Error ? err.message : 'Connect error.');
    } finally {
      setTokenConnecting(false);
    }
  };

  const handleQuickSync = async () => {
    setSyncing(true);
    setSyncNote(null);
    const err = await onSyncUpstox();
    if (err) {
      setSyncNote(err);
    }
    setSyncing(false);
  };
  const netReturnPct =
    state.initialCapitalInr > 0
      ? ((state.currentEquityInr - state.initialCapitalInr) / state.initialCapitalInr) * 100
      : 0;
  const totalNetPnl = state.currentEquityInr - state.initialCapitalInr;
  const maxDailyLossInr =
    state.guardrails.allocatedCapitalInr * (state.guardrails.maxDailyLossPct / 100);
  const maxTicketInr =
    state.currentEquityInr * (state.guardrails.maxSingleStockWeightPct / 100);

  const liveTickersCount = state.tickers.filter((t) => t.ltp > 0).length;
  const activeSignalsCount = state.tickers.filter((t) => t.signal !== null).length;
  const approvedAudits = state.riskAudit.filter((r) => r.decision === 'APPROVED').length;
  const blockedAudits = state.riskAudit.filter(
    (r) => r.decision === 'REJECTED' || r.decision === 'THROTTLED'
  ).length;

  const pipelineStages = [
    {
      label: '01. Upstox Live Feed',
      metric: state.upstoxConnected
        ? `${liveTickersCount}/${state.tickers.length} NSE Synced`
        : 'Awaiting Token',
      sub:
        state.upstoxLiveBalanceInr !== null
          ? `Upstox Bal ${formatInr(state.upstoxLiveBalanceInr)}`
          : 'v2/v3 Nifty 50 Quotes',
      active: state.upstoxConnected,
    },
    {
      label: '02. Signal Scanner',
      metric: `${activeSignalsCount} Active / ${state.tickers.length} NSE`,
      sub:
        state.guardrails.productType === 'CNC'
          ? 'SWING · Screener · Daily'
          : '5m ORB · Z-Score · Pairs',
      active: activeSignalsCount > 0,
    },
    {
      label: '03. Risk + Time Machine',
      metric: `${approvedAudits} Pass · ${blockedAudits} Cut`,
      sub:
        state.guardrails.productType === 'CNC'
          ? `25D Replay · ${state.guardrails.riskPerTradePct}% Risk`
          : `2000x Replay · ${state.guardrails.riskPerTradePct}% Risk`,
      active: state.status === 'RUNNING',
    },
    {
      label: '04. Quant Regime Desk',
      metric: state.aiSupervisor
        ? `${state.aiSupervisor.regimeAssessment} (${state.aiThrottleMultiplier}x)`
        : 'Auto 60s Cadence',
      sub: state.aiSupervisor
        ? `${state.aiSupervisor.vetoedSymbols.length} Vetoed · News + AI`
        : 'Built-in + ET/Mint News',
      active: Boolean(state.aiSupervisor),
    },
    {
      label: '05. Upstox Router',
      metric: state.upstoxConnected
        ? state.guardrails.productType === 'CNC' && !state.guardrails.ddpiEnabled
          ? 'SEMI-AUTO CNC (ALERT SELL)'
          : 'LIVE MONEY ARMED'
        : 'LOCKED (NO TOKEN)',
      sub: `${state.positions.length}/${state.guardrails.maxOpenPositions} Concurrent Slots`,
      active: state.positions.length > 0,
    },
  ];

  const mergedTradeMap = new Map<string, TradeRecord>();
  for (const t of historyTrades) mergedTradeMap.set(t.id, t);
  for (const t of state.trades) mergedTradeMap.set(t.id, t);
  const allTrades = Array.from(mergedTradeMap.values()).sort(
    (a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime()
  );

  const filteredTrades = allTrades.filter((tr) => {
    if (tradeFilter === 'WINS' && tr.netPnlInr <= 0) return false;
    if (tradeFilter === 'LOSSES' && tr.netPnlInr > 0) return false;
    if (tradeSearch.trim()) {
      const q = tradeSearch.trim().toUpperCase();
      return tr.symbol.toUpperCase().includes(q) || tr.strategyId.toUpperCase().includes(q);
    }
    return true;
  });

  const exportTradesCsv = () => {
    const header = [
      'ID',
      'ClosedIST',
      'Symbol',
      'Strategy',
      'Side',
      'Qty',
      'EntryPrice',
      'ExitPrice',
      'GrossPnlInr',
      'ChargesInr',
      'NetPnlInr',
      'ExitReason',
    ].join(',');
    const rows = allTrades.map((t) =>
      [
        t.id,
        t.closedAt,
        t.symbol,
        t.strategyId,
        t.side,
        t.qty,
        t.entryPrice,
        t.exitPrice,
        t.grossPnlInr,
        t.chargesInr,
        t.netPnlInr,
        t.exitReason,
      ].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `artha-quant-trade-history-${state.session.istDateStr}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sectorRows = Array.from(new Set(state.tickers.map((t) => t.sector))).map((sector) => {
    const stocks = state.tickers.filter((t) => t.sector === sector);
    const avgChg = stocks.reduce((acc, s) => acc + s.changePct, 0) / stocks.length;
    const signals = stocks.filter((s) => s.signal !== null).length;
    const openPos = state.positions.filter((p) => p.sector === sector);
    const openPnl = openPos.reduce((acc, p) => acc + p.unrealizedPnlInr, 0);
    return { sector, count: stocks.length, avgChg, signals, openCount: openPos.length, openPnl };
  });

  return (
    <div className="space-y-4">
      {/* Status Banner for Token / Closed / Breaker States */}
      {(state.status !== 'RUNNING' || !state.upstoxConnected || Boolean(state.upstoxAccountError)) && (
        <div
          className={`rounded border px-4 py-3 space-y-3 ${
            state.status === 'DEADMAN_LOCK' || state.status === 'HALTED_DAILY_LOSS'
              ? 'bg-rose-950/60 border-rose-500/40 text-rose-200'
              : 'bg-amber-950/40 border-amber-500/30 text-amber-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="text-xs">
                <span className="font-semibold font-mono">{state.status}: </span>
                {state.statusReason}
              </div>
            </div>
            {!state.upstoxConnected && state.upstoxOAuthConfigured && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <a
                  href="/api/upstox/login"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded transition-colors whitespace-nowrap"
                >
                  1-Tap OAuth Login
                </a>
              </div>
            )}
          </div>

          {!state.upstoxConnected && (
            <div className="pt-2 border-t border-amber-500/20 flex flex-col gap-2">
              {state.upstoxAccountError && (
                <div className="p-2.5 rounded bg-rose-950/70 border border-rose-500/40 text-xs text-rose-200 space-y-1">
                  <div className="font-semibold font-mono">Upstox Sync Blocked: {state.upstoxAccountError}</div>
                  {state.upstoxAccountError.toLowerCase().includes('static ip') && (
                    <div className="text-[11px] text-rose-100/90">
                      The Analytics Token blocks Portfolio &amp; Funds unless requested from a registered Static IP. In Upstox My Apps, switch to the{' '}
                      <span className="font-mono text-white">Algo Trading</span> tab → open your app → generate/paste an Algo Trading access token below (or view live holdings from AWS via{' '}
                      <span className="font-mono text-white">/holdings</span> on ntfy).
                    </div>
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  placeholder="Paste Upstox Access Token (Algo Trading tab -> Generate Token) to view Holdings right here..."
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  className="flex-1 min-w-[240px] px-3 py-1.5 text-xs font-mono bg-[#070B12] border border-amber-500/40 rounded text-slate-100 placeholder:text-slate-500"
                />
                <button
                  type="button"
                  onClick={handleConnectTokenInBanner}
                  disabled={tokenConnecting || !tokenInput.trim()}
                  className="px-3.5 py-1.5 text-xs font-medium bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 text-slate-950 rounded transition-colors whitespace-nowrap cursor-pointer"
                >
                  {tokenConnecting ? 'Connecting...' : 'Connect & Show Holdings'}
                </button>
              </div>
              <div className="text-[11px] text-amber-200/80">
                Need a token? Open <span className="font-mono text-amber-100">account.upstox.com/developer/apps</span> →{' '}
                <span className="font-mono text-amber-100">Algo Trading</span> tab → generate Access Token and paste above (or add{' '}
                <span className="font-mono text-amber-100">
                  {typeof window !== 'undefined' ? `${window.location.origin}/api/upstox/callback` : '/api/upstox/callback'}
                </span>{' '}
                to Redirect URL for 1-Tap OAuth).
              </div>
              {tokenStatusMsg && (
                <div className="p-2 rounded bg-[#070B12] border border-slate-800 text-xs font-mono text-slate-200 whitespace-pre-line">
                  {tokenStatusMsg}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Row 1: 3-Column Terminal Hero Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Left: Capital & Survival Hero Card */}
        <div className="lg:col-span-3 bg-[#0C121D] border border-slate-800 rounded p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span className="font-medium text-slate-300">Upstox Live Capital</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleQuickSync}
                  disabled={syncing}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono bg-slate-800 hover:bg-slate-700 text-slate-200 rounded transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-2.5 h-2.5 ${syncing ? 'animate-spin' : ''}`} />
                  Sync
                </button>
                <span className="font-mono text-rose-400">LIVE · {state.guardrails.productType}</span>
              </div>
            </div>

            <div className="mt-3">
              {state.upstoxLiveBalanceInr === null ? (
                <>
                  <div className="text-2xl font-bold tracking-tight font-mono text-amber-300">
                    {state.upstoxConnected ? 'Funds Window Closed' : 'Token Required'}
                  </div>
                  <div className="mt-1.5 text-[11px] text-slate-400 leading-relaxed">
                    {state.upstoxConnected
                      ? 'Upstox Funds API sleeps 00:00–05:30 IST daily. Real ₹ balance auto-syncs at 05:30 IST (and every 3s live / 15s off-hours).'
                      : state.upstoxAccountError
                        ? state.upstoxAccountError
                        : 'Paste your Algo Trading Upstox token above to pull live ₹ balance & Demat holdings.'}
                  </div>
                </>
              ) : (
                <>
                  <div
                    className={`text-3xl font-bold tracking-tight font-mono tabular-nums ${
                      totalNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {formatInr(state.currentEquityInr)}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs font-mono tabular-nums">
                    <span className={totalNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      {formatSignedInr(totalNetPnl)} ({formatSignedPct(netReturnPct)})
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] font-mono text-sky-400">
                    Upstox SEC Live: {formatInr(state.upstoxLiveBalanceInr)}
                  </div>
                </>
              )}
              {syncNote && (
                <div className="mt-1.5 text-[10px] font-mono text-amber-300">{syncNote}</div>
              )}
            </div>

            <div className="mt-4 pt-3 border-t border-slate-800/80 space-y-2 text-xs">
              <div className="flex items-center justify-between font-mono tabular-nums">
                <span className="text-slate-400 font-sans">Buffer to Death Floor</span>
                <span
                  className={
                    state.upstoxLiveBalanceInr !== null &&
                    state.survivalFloorInr > 0 &&
                    state.survivalBufferPct <= 3
                      ? 'text-rose-400 font-semibold'
                      : 'text-emerald-400'
                  }
                >
                  {state.upstoxLiveBalanceInr === null
                    ? 'Floor ₹0'
                    : `${formatInr(state.survivalBufferInr)} (${state.survivalBufferPct.toFixed(0)}%)`}
                </span>
              </div>
              <div className="w-full h-1.5 bg-slate-800 rounded-sm overflow-hidden">
                <div
                  className={`h-full ${
                    state.upstoxLiveBalanceInr !== null &&
                    state.survivalFloorInr > 0 &&
                    state.survivalBufferPct <= 3
                      ? 'bg-rose-500'
                      : 'bg-emerald-500'
                  }`}
                  style={{
                    width:
                      state.survivalFloorInr === 0
                        ? '100%'
                        : `${Math.min(100, Math.max(4, (state.survivalBufferPct / 20) * 100))}%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                <span>
                  {state.survivalFloorInr === 0
                    ? 'Floor ₹0 (Zero Cutoff)'
                    : `Floor ${formatInr(state.survivalFloorInr, true)}`}
                </span>
                <span>Peak {formatInr(state.peakEquityInr, true)}</span>
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-800 grid grid-cols-2 gap-3 text-xs font-mono tabular-nums">
            <div>
              <div className="text-[11px] text-slate-400 font-sans">Daily Net PnL</div>
              <div
                className={`mt-0.5 font-semibold ${
                  state.dailyPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {formatSignedInr(state.dailyPnlInr)}
              </div>
              <div className="text-[10px] text-slate-500">
                {state.guardrails.maxDailyLossPct >= 100
                  ? 'Full Comeback Allowed'
                  : `Cap -${formatInr(maxDailyLossInr, true)}`}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-400 font-sans">Win Rate / PF</div>
              <div className="mt-0.5 font-semibold text-slate-100">
                {state.winRatePct.toFixed(0)}% / {state.profitFactor.toFixed(2)}
              </div>
              <div className="text-[10px] text-slate-500">{state.trades.length} closed</div>
            </div>

            <div>
              <div className="text-[11px] text-slate-400 font-sans">Used Margin</div>
              <div className="mt-0.5 font-semibold text-slate-100">
                {formatInr(state.usedMarginInr, true)}
              </div>
              <div className="text-[10px] text-slate-500">
                Free {formatInr(state.availableMarginInr, true)}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-400 font-sans">Upstox Fees Paid</div>
              <div className="mt-0.5 font-semibold text-amber-400">
                {formatInr(state.totalChargesPaidInr)}
              </div>
              <div className="text-[10px] text-slate-500">STT + Brok + GST</div>
            </div>
          </div>
        </div>

        {/* Center: Equity Curve & Market Tape Chart */}
        <div className="lg:col-span-5 bg-[#0C121D] border border-slate-800 rounded p-4 flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Equity Curve &amp; Drawdown Floor
              </h2>
              <p className="text-[11px] font-mono tabular-nums text-slate-400 mt-0.5">
                {state.session.istDateStr} · {state.session.istTimeStr} ·{' '}
                {state.session.isHoliday
                  ? `HOLIDAY (${state.session.holidayName})`
                  : state.session.isWeekend
                    ? 'WEEKEND CLOSED'
                    : state.session.phase}
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              Regime {state.session.regime}
            </span>
          </div>

          <EquityCurveChart points={state.equityCurve} trades={allTrades} height={225} />
        </div>

        {/* Right: Gemini AI Risk Supervisor */}
        <div className="lg:col-span-4 bg-[#0C121D] border border-slate-800 rounded p-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <Brain className="w-4 h-4 text-sky-400" />
                <h2 className="text-sm font-semibold text-slate-100">Quant Regime Risk Desk</h2>
              </div>
              <button
                type="button"
                onClick={onRunAiSupervisor}
                disabled={aiLoading}
                className="px-2.5 py-1 text-xs font-medium text-slate-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {aiLoading ? 'Evaluating...' : 'Run Audit'}
              </button>
            </div>

            <div className="flex items-center justify-between py-1.5 border-y border-slate-800 text-[11px] text-slate-400 mb-3">
              <span>Autonomous Regime Throttle (every 60s live)</span>
              <button
                type="button"
                onClick={() =>
                  onToggleAiAutoApply(!(state.aiSupervisor?.autoApplyEnabled ?? true))
                }
                className={`px-2 py-0.5 rounded font-mono text-[11px] transition-colors whitespace-nowrap cursor-pointer ${
                  state.aiSupervisor?.autoApplyEnabled !== false
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {state.aiSupervisor?.autoApplyEnabled !== false ? 'ENFORCED' : 'ADVISORY'}
              </button>
            </div>

            {aiError && (
              <div className="mb-2.5 p-2.5 bg-rose-950/60 border border-rose-500/40 rounded text-[11px] text-rose-200">
                {aiError}
              </div>
            )}

            {state.aiSupervisor ? (
              <div className="space-y-2.5 text-xs">
                <div className="grid grid-cols-3 gap-2 pb-2 border-b border-slate-800 font-mono tabular-nums">
                  <div>
                    <div className="text-[10px] text-slate-400 font-sans">Regime</div>
                    <div className="font-semibold text-sky-300">
                      {state.aiSupervisor.regimeAssessment}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400 font-sans">Throttle</div>
                    <div className="font-semibold text-slate-100">
                      {state.aiSupervisor.recommendedThrottle.toFixed(2)}x
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400 font-sans">Conviction</div>
                    <div className="font-semibold text-emerald-400">
                      {state.aiSupervisor.convictionScore}/100
                    </div>
                  </div>
                </div>

                <p className="text-[11px] text-slate-300 leading-relaxed">
                  {state.aiSupervisor.deskSummary}
                </p>

                <div className="text-[11px] text-slate-400 leading-relaxed">
                  <span className="text-amber-300 font-medium">Fee Check: </span>
                  {state.aiSupervisor.taxDragAssessment}
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] font-mono">
                  <div>
                    <span className="text-slate-500 font-sans">Cleared: </span>
                    <span className="text-emerald-400">
                      {state.aiSupervisor.approvedSymbols.join(', ') || 'None'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 font-sans">Vetoed: </span>
                    <span className="text-rose-400">
                      {state.aiSupervisor.vetoedSymbols.join(', ') || 'None'}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="py-6 text-center text-xs text-slate-400 leading-relaxed">
                Runs automatically every 60s during live NSE hours using the built-in Quant Regime
                Engine (no Gemini API key required). Click <span className="font-mono text-slate-200">Run Audit</span> anytime.
              </div>
            )}
          </div>

          <div className="mt-3 pt-2.5 border-t border-slate-800 flex items-center justify-between text-[11px] font-mono text-slate-500">
            <span>
              {state.aiSupervisor ? state.aiSupervisor.model : 'artha-quant-deterministic-v1'}
            </span>
            <span>
              {state.aiSupervisor
                ? `${formatTimeShort(state.aiSupervisor.timestamp)} IST`
                : 'Auto-armed'}
            </span>
          </div>
        </div>
      </div>

      {/* Row 2: 5-Stage Horizontal Execution Pipeline */}
      <div className="bg-[#0C121D] border border-slate-800 rounded p-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {pipelineStages.map((stage, idx) => (
            <div
              key={stage.label}
              className="flex items-center justify-between gap-2 bg-[#090E17] border border-slate-800/90 rounded px-3 py-2"
            >
              <div className="min-w-0">
                <div className="text-[11px] text-slate-400 truncate">{stage.label}</div>
                <div
                  className={`text-xs font-mono font-semibold mt-0.5 truncate ${
                    stage.active ? 'text-emerald-400' : 'text-slate-200'
                  }`}
                >
                  {stage.metric}
                </div>
                <div className="text-[10px] font-mono text-slate-500 truncate">{stage.sub}</div>
              </div>
              {idx < pipelineStages.length - 1 && (
                <ArrowRight className="w-3.5 h-3.5 text-slate-600 shrink-0 hidden lg:block" />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Row 2B: 3-Agent AI Swarm (24/7 Screener + Macro + Chart Consensus Desk) */}
      <div className="bg-[#0C121D] border border-slate-800 rounded p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div className="flex items-center gap-2.5">
            <Bot className="w-4 h-4 text-emerald-400 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                3-Agent AI Swarm · 24/7 Institutional Watchlist
              </h2>
              <p className="text-[11px] text-slate-400">
                Runs anytime (including weekends &amp; NSE holidays) to rank affordable Monday CNC swing candidates. Phone command:{' '}
                <span className="font-mono text-slate-300">/agents</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {briefing && (
              <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-mono text-sky-300">
                {briefing.engineMode}
              </span>
            )}
            <button
              type="button"
              onClick={() => handleRunAgentBriefing(true)}
              disabled={briefingLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${briefingLoading ? 'animate-spin' : ''}`} />
              {briefingLoading ? 'Agents Scanning Screener...' : 'Run 3-Agent Briefing'}
            </button>
          </div>
        </div>

        {briefingError && (
          <div className="mb-3 p-2.5 bg-rose-950/60 border border-rose-500/40 rounded text-xs text-rose-200">
            {briefingError}
          </div>
        )}

        {briefing ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {briefing.committeeVotes.map((vote) => (
                <div
                  key={vote.agentName}
                  className="bg-[#090E17] border border-slate-800 rounded p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-100">{vote.agentName}</span>
                    <span
                      className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded ${
                        vote.status === 'BULLISH'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : vote.status === 'SELECTIVE'
                            ? 'bg-sky-500/20 text-sky-300'
                            : 'bg-amber-500/20 text-amber-300'
                      }`}
                    >
                      {vote.status} · {vote.score}/100
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">{vote.role}</div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">{vote.summary}</p>
                </div>
              ))}
            </div>

            <div className="bg-[#090E17] border border-emerald-500/25 rounded p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-200 leading-relaxed">
                <span className="font-semibold text-emerald-400">Executive Action Plan: </span>
                {briefing.executiveActionPlan}
              </div>
              <span className="text-[10px] font-mono text-slate-500">
                {briefing.marketSessionLabel} · {formatTimeShort(briefing.generatedAt)} IST
              </span>
            </div>

            {briefing.topConsensusPicks.length > 0 && (
              <div className="overflow-x-auto border border-slate-800 rounded">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-[#090E17] text-slate-400 font-medium">
                      <th className="py-2 px-3">Stock</th>
                      <th className="py-2 px-2">Verdict</th>
                      <th className="py-2 px-2 text-right">LTP</th>
                      <th className="py-2 px-2 text-right">Conviction</th>
                      <th className="py-2 px-2 text-right">SL / Target (+20%)</th>
                      <th className="py-2 px-3">3-Agent Consensus Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {briefing.topConsensusPicks.slice(0, 6).map((pick) => (
                      <tr key={pick.symbol} className="hover:bg-slate-800/30">
                        <td className="py-2 px-3 font-semibold text-slate-100 whitespace-nowrap">
                          {pick.symbol}{' '}
                          <span className="text-[10px] font-mono font-normal text-slate-400">
                            {pick.sector}
                          </span>
                        </td>
                        <td className="py-2 px-2 font-mono text-[11px] whitespace-nowrap">
                          <span
                            className={`px-1.5 py-0.5 rounded font-semibold ${
                              pick.consensusVerdict === 'STRONG_BUY'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : pick.consensusVerdict === 'WATCHLIST'
                                  ? 'bg-sky-500/20 text-sky-300'
                                  : 'bg-rose-500/20 text-rose-300'
                            }`}
                          >
                            {pick.consensusVerdict}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-200">
                          {formatInr(pick.ltp)}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-emerald-400">
                          {pick.convictionScore.toFixed(1)}/10
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-[11px] whitespace-nowrap">
                          <span className="text-rose-400">₹{pick.stopLossInr.toFixed(0)}</span>
                          <span className="text-slate-600"> / </span>
                          <span className="text-emerald-400">₹{pick.targetInr.toFixed(0)}</span>
                        </td>
                        <td className="py-2 px-3 text-[11px] text-slate-300">
                          <div className="truncate max-w-md">{pick.agent1Fundamental}</div>
                          <div className="text-[10px] font-mono text-slate-400 truncate max-w-md">
                            {pick.agent3ChartRisk}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <div className="bg-[#090E17] border border-slate-800/80 rounded p-4 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2">
            <span>
              Click <span className="font-mono text-slate-200">Run 3-Agent Briefing</span> to convene Agent 1 (Screener 20Y Fundamentals), Agent 2 (Macro &amp; ET/Mint News), and Agent 3 (Stage-2 Daily Charts &amp; Demat Duplicate Guard) right now—even while NSE is closed.
            </span>
          </div>
        )}
      </div>

      {/* Row 3: NSE Alpha Constellation Plot + Active Positions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-6 bg-[#0C121D] border border-slate-800 rounded p-4">
          <div className="flex items-center justify-between mb-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                NSE Alpha Constellation (Z-Score vs Relative Volume)
              </h2>
              <p className="text-[11px] text-slate-400">
                Live Upstox NSE_EQ quotes mapped by Z-Score &amp; RVOL. Zero simulated data.
              </p>
            </div>
          </div>
          {liveTickersCount === 0 ? (
            <div className="h-[220px] flex items-center justify-center border border-slate-800 bg-[#090E17] rounded text-xs text-slate-400 text-center px-6">
              Waiting for live Upstox market quotes (configure UPSTOX_ACCESS_TOKEN on your AWS
              server). No mock prices are plotted.
            </div>
          ) : (
            <AlphaScatterPlot
              tickers={state.tickers.filter((t) => t.ltp > 0)}
              vetoedSymbols={state.aiSupervisor?.vetoedSymbols ?? []}
              maxTicketInr={maxTicketInr}
            />
          )}
        </div>

        <div className="lg:col-span-6 bg-[#0C121D] border border-slate-800 rounded overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-100">
              Live Upstox Positions ({state.positions.length}/{state.guardrails.maxOpenPositions})
            </h2>
            <span className="text-[11px] font-mono text-slate-400">
              {state.guardrails.productType === 'CNC'
                ? state.guardrails.ddpiEnabled
                  ? 'CNC Multi-Day Swing · Auto-Exit'
                  : 'CNC Swing · Priority-5 Exit Alerts'
                : `Auto-Squareoff ${state.guardrails.autoSquareoffIst} IST`}
            </span>
          </div>

          {state.positions.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-6 text-xs text-slate-400 text-center">
              {state.guardrails.productType === 'CNC'
                ? 'No active CNC swing holdings open. The daemon auto-buys when Screener.in fundamentals, Stage-2 daily charts, Demat duplicate guard, and 25-day Time Machine clear.'
                : 'No active live Upstox positions open. The daemon auto-enters when NSE is open and a Long-Only BUY (Equity, CE, or PE) clears all survival & fee-drag gates.'}
            </div>
          ) : (
            <div className="overflow-x-auto flex-1">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-[#090E17] text-slate-400 font-medium">
                    <th className="py-2 px-3">Symbol</th>
                    <th className="py-2 px-2">Side</th>
                    <th className="py-2 px-2 text-right">Qty</th>
                    <th className="py-2 px-2 text-right">Entry → LTP</th>
                    <th className="py-2 px-2 text-right">Stop / Target</th>
                    <th className="py-2 px-3 text-right">Net MTM</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {state.positions.map((pos) => (
                    <tr key={pos.id} className="hover:bg-slate-800/30">
                      <td className="py-2.5 px-3 font-semibold text-slate-100">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{pos.symbol}</span>
                          {pos.pendingManualSell && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/50 text-rose-300 font-mono text-[10px]">
                              SELL NOW IN UPSTOX APP ({pos.manualSellReason || 'EXIT HIT'})
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] font-mono font-normal text-slate-400">
                          {pos.strategyId}
                          {pos.institutionalScore !== undefined &&
                            ` · Inst ${pos.institutionalScore.toFixed(1)}/10`}
                        </div>
                      </td>
                      <td
                        className={`py-2.5 px-2 font-mono font-semibold ${
                          pos.side === 'BUY' ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {pos.side}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-200">
                        {pos.qty}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-300">
                        {pos.entryPrice.toFixed(1)} → {pos.currentPrice.toFixed(1)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[11px]">
                        <span className="text-rose-400">
                          {(pos.trailingStop ?? pos.stopLoss).toFixed(1)}
                        </span>
                        <span className="text-slate-600"> / </span>
                        <span className="text-emerald-400">{pos.takeProfit.toFixed(1)}</span>
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono font-semibold tabular-nums ${
                          pos.unrealizedPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatSignedInr(pos.unrealizedPnlInr)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Row 4: Sector Exposure Matrix + Live Trade Stream */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-5 bg-[#0C121D] border border-slate-800 rounded p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-slate-100">
              NSE Sector Heatmap &amp; Exposure
            </h2>
            <span className="text-[11px] font-mono text-slate-400">
              Max {state.guardrails.maxSectorPositions}/sector
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {sectorRows.map((row) => {
              const isPos = row.avgChg >= 0;
              return (
                <div
                  key={row.sector}
                  className={`rounded border p-2.5 font-mono ${
                    isPos
                      ? 'bg-emerald-950/30 border-emerald-500/25'
                      : 'bg-rose-950/30 border-rose-500/25'
                  }`}
                >
                  <div className="text-[11px] font-sans font-medium text-slate-200 truncate">
                    {row.sector}
                  </div>
                  <div
                    className={`text-sm font-semibold tabular-nums mt-1 ${
                      isPos ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {formatSignedPct(row.avgChg)}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1">
                    {row.signals} sig · {row.openCount} pos
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-7 bg-[#0C121D] border border-slate-800 rounded overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Trade History Log ({filteredTrades.length}/{allTrades.length})
              </h2>
              <div className="text-[11px] font-mono tabular-nums text-slate-400">
                Realized Net: <span className={state.totalRealizedPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{formatSignedInr(state.totalRealizedPnlInr)}</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                placeholder="Filter symbol..."
                value={tradeSearch}
                onChange={(e) => setTradeSearch(e.target.value)}
                className="px-2 py-1 text-[11px] font-mono bg-[#070B12] border border-slate-700 rounded text-slate-200 w-28"
              />
              <div className="flex items-center gap-0.5 bg-[#070B12] border border-slate-800 rounded p-0.5">
                {(['ALL', 'WINS', 'LOSSES'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setTradeFilter(f)}
                    className={`px-2 py-0.5 text-[10px] font-mono rounded cursor-pointer ${
                      tradeFilter === f
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
              {allTrades.length > 0 && (
                <button
                  type="button"
                  onClick={exportTradesCsv}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono bg-slate-800 hover:bg-slate-700 text-slate-200 rounded cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  CSV
                </button>
              )}
            </div>
          </div>

          {filteredTrades.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              No live Upstox round-trip trades recorded yet. Every completed trade persists to{' '}
              <span className="font-mono text-slate-300">data/trade-history.jsonl</span>.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[320px] overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[#090E17] z-10">
                  <tr className="border-b border-slate-800 text-slate-400 font-medium">
                    <th className="py-2 px-3">IST</th>
                    <th className="py-2 px-2">Symbol</th>
                    <th className="py-2 px-2 text-right">Qty</th>
                    <th className="py-2 px-2 text-right">Entry → Exit</th>
                    <th className="py-2 px-2 text-right">Charges</th>
                    <th className="py-2 px-2 text-right">Net PnL</th>
                    <th className="py-2 px-3 text-right">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredTrades.map((tr) => (
                    <tr key={tr.id} className="hover:bg-slate-800/30">
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {formatTimeShort(tr.closedAt)}
                      </td>
                      <td className="py-2 px-2 font-semibold text-slate-100">
                        {tr.symbol}{' '}
                        <span className="font-mono text-[10px] text-slate-400">
                          {tr.strategyId}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-300">
                        {tr.qty}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-300">
                        {tr.entryPrice.toFixed(1)} → {tr.exitPrice.toFixed(1)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-amber-400">
                        -{formatInr(tr.chargesInr)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right font-mono font-semibold tabular-nums ${
                          tr.netPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatSignedInr(tr.netPnlInr)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-[11px] text-slate-400">
                        {tr.exitReason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
