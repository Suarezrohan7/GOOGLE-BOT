import { useState } from 'react';
import { FlaskConical, TrendingUp } from 'lucide-react';
import type { BacktestResult, SwingBacktestResult } from '../shared/types';
import { formatInr, formatSignedInr, formatSignedPct } from '../utils/format';
import { EquityCurveChart } from './EquityCurveChart';

interface BacktestViewProps {
  onRunBacktest: (days: number) => Promise<{ ok: boolean; result?: BacktestResult; error?: string }>;
  onRunSwingBacktest: (
    days: number
  ) => Promise<{ ok: boolean; result?: SwingBacktestResult; error?: string }>;
}

function isSwingResult(r: BacktestResult | SwingBacktestResult | null): r is SwingBacktestResult {
  return Boolean(r && 'topCurrentPicks' in r && Array.isArray(r.topCurrentPicks));
}

export function BacktestView({ onRunBacktest, onRunSwingBacktest }: BacktestViewProps) {
  const [days, setDays] = useState(180);
  const [loadingMode, setLoadingMode] = useState<'swing' | 'intraday' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BacktestResult | SwingBacktestResult | null>(null);

  const handleRunSwing = async () => {
    setLoadingMode('swing');
    setError(null);
    try {
      const res = await onRunSwingBacktest(days);
      if (!res.ok || !res.result) {
        setError(res.error || 'Swing + Screener historical backtest failed.');
      } else {
        setResult(res.result);
      }
    } finally {
      setLoadingMode(null);
    }
  };

  const handleRunIntraday = async () => {
    setLoadingMode('intraday');
    setError(null);
    try {
      const res = await onRunBacktest(days);
      if (!res.ok || !res.result) {
        setError(res.error || 'Upstox historical backtest failed.');
      } else {
        setResult(res.result);
      }
    } finally {
      setLoadingMode(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-[#0C121D] border border-slate-800 rounded p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Historical NSE &amp; Screener.in Swing Stress-Test
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Replays real 1-year NSE daily candles + live Screener.in institutional dossiers with
              statutory CNC delivery STT &amp; fees. Zero simulated prices.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="px-3 py-2 text-xs border border-slate-700 rounded font-mono bg-[#070B12] text-slate-100"
            >
              <option value={60}>Last 60 Days</option>
              <option value={120}>Last 120 Days</option>
              <option value={180}>Last 180 Days</option>
              <option value={250}>Full 1 Year (250D)</option>
            </select>
            <button
              type="button"
              onClick={handleRunSwing}
              disabled={loadingMode !== null}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <TrendingUp className="w-3.5 h-3.5" />
              {loadingMode === 'swing'
                ? 'Running Screener + Candles...'
                : 'Run 1-Year Swing + Screener Backtest'}
            </button>
            <button
              type="button"
              onClick={handleRunIntraday}
              disabled={loadingMode !== null}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              {loadingMode === 'intraday' ? 'Fetching...' : 'Upstox Intraday Replay'}
            </button>
          </div>
        </div>

        {error && (
          <div className="mt-4 p-3 bg-amber-950/60 border border-amber-500/40 rounded text-xs text-amber-200">
            {error}
          </div>
        )}
      </div>

      {result ? (
        <div className="space-y-4">
          <div
            className={`rounded border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
              result.survived
                ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
            }`}
          >
            <div className="text-xs">
              <span className="font-semibold font-mono">
                {result.survived ? 'SURVIVED FULL HORIZON' : 'SURVIVAL FLOOR BREACHED'}
              </span>
              <span className="mx-2">·</span>
              <span>{result.survivalStatusReason}</span>
            </div>
            <div className="text-xs font-mono tabular-nums">
              {result.daysSimulated} trading days · {result.totalTrades} trades ·{' '}
              {result.rejectedByRiskCount} risk-blocked
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-[#0C121D] border border-slate-800 rounded p-4">
              <div className="text-[11px] text-slate-400">Ending Equity (Net)</div>
              <div
                className={`mt-1.5 text-xl font-bold font-mono tabular-nums ${
                  result.endingCapitalInr >= result.startingCapitalInr
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}
              >
                {formatInr(result.endingCapitalInr)}
              </div>
              <div className="mt-1 text-xs font-mono text-slate-400">
                {formatSignedPct(result.netReturnPct)} from {formatInr(result.startingCapitalInr, true)}
              </div>
            </div>

            <div className="bg-[#0C121D] border border-slate-800 rounded p-4">
              <div className="text-[11px] text-slate-400">Max Drawdown Observed</div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-slate-100">
                {result.maxDrawdownPct.toFixed(2)}%
              </div>
              <div className="mt-1 text-xs font-mono text-rose-400">
                Survival Floor {formatInr(result.survivalFloorInr)}
              </div>
            </div>

            <div className="bg-[#0C121D] border border-slate-800 rounded p-4">
              <div className="text-[11px] text-slate-400">Sharpe &amp; Profit Factor</div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-slate-100">
                {result.sharpeRatio.toFixed(2)} / {result.profitFactor.toFixed(2)}
              </div>
              <div className="mt-1 text-xs font-mono text-slate-400">
                Win Rate {result.winRatePct.toFixed(1)}%
              </div>
            </div>

            <div className="bg-[#0C121D] border border-slate-800 rounded p-4">
              <div className="text-[11px] text-slate-400">Total Upstox Taxes &amp; Fees</div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-amber-400">
                {formatInr(result.totalStatutoryChargesInr)}
              </div>
              <div className="mt-1 text-xs font-mono text-slate-400">
                {result.dataSource}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 bg-[#0C121D] border border-slate-800 rounded p-4">
              <h3 className="text-sm font-semibold text-slate-100 mb-3">
                Historical Equity vs Survival Floor
              </h3>
              <EquityCurveChart points={result.equityCurve} height={240} />
            </div>

            <div className="lg:col-span-5 bg-[#0C121D] border border-slate-800 rounded overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100">
                  Strategy Expectancy Attribution
                </h3>
              </div>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-800 bg-[#090E17] text-slate-400">
                    <th className="py-2.5 px-4">Strategy</th>
                    <th className="py-2.5 px-3 text-right">Trades</th>
                    <th className="py-2.5 px-3 text-right">Win %</th>
                    <th className="py-2.5 px-4 text-right">Net PnL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {result.strategyBreakdown.map((s) => (
                    <tr key={s.strategyId}>
                      <td className="py-3 px-4 font-medium text-slate-200">{s.name}</td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">
                        {s.trades}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300">
                        {s.winRatePct.toFixed(1)}%
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono font-semibold tabular-nums ${
                          s.netPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {formatSignedInr(s.netPnlInr)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {isSwingResult(result) && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-6 bg-[#0C121D] border border-slate-800 rounded overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-100">
                    Top Current Institutional Swing Picks ({result.topCurrentPicks.length})
                  </h3>
                  <span className="text-[11px] font-mono text-slate-400">
                    Affordable ≤ Capital
                  </span>
                </div>
                {result.topCurrentPicks.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400">
                    No current Stage-2 BUY setups passed the conviction threshold today.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-[#090E17]">
                        <tr className="border-b border-slate-800 text-slate-400">
                          <th className="py-2 px-3">Stock</th>
                          <th className="py-2 px-2 text-right">LTP</th>
                          <th className="py-2 px-2 text-right">Inst</th>
                          <th className="py-2 px-2 text-right">SL / Target</th>
                          <th className="py-2 px-3">Phase</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {result.topCurrentPicks.map((p) => (
                          <tr key={p.symbol} className="hover:bg-slate-800/30">
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-slate-100">
                                {p.symbol}{' '}
                                <span className="text-[10px] font-mono text-emerald-400">
                                  {p.verdict}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-400 truncate max-w-[210px]">
                                {p.summaryLine}
                              </div>
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-200">
                              {formatInr(p.ltp)}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono font-semibold text-sky-300">
                              {p.convictionScore.toFixed(1)}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[11px]">
                              <span className="text-rose-400">{p.stopLossInr.toFixed(0)}</span>
                              <span className="text-slate-600"> / </span>
                              <span className="text-emerald-400">{p.targetInr.toFixed(0)}</span>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[10px] text-slate-300">
                              {p.swingSetup || p.phase}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="lg:col-span-6 bg-[#0C121D] border border-slate-800 rounded overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-100">
                    Recent Simulated Swing Trades ({result.sampleTrades.length})
                  </h3>
                  <span className="text-[11px] font-mono text-slate-400">Net of Delivery STT</span>
                </div>
                {result.sampleTrades.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-400">
                    No completed swing trades recorded in this window.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-[#090E17]">
                        <tr className="border-b border-slate-800 text-slate-400">
                          <th className="py-2 px-3">Stock</th>
                          <th className="py-2 px-2">Dates</th>
                          <th className="py-2 px-2 text-right">Ret %</th>
                          <th className="py-2 px-2 text-right">Net PnL</th>
                          <th className="py-2 px-3 text-right">Exit</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {result.sampleTrades.map((tr, i) => (
                          <tr key={`${tr.symbol}-${tr.entryDate}-${i}`} className="hover:bg-slate-800/30">
                            <td className="py-2 px-3 font-semibold text-slate-100">
                              {tr.symbol}
                              <div className="text-[10px] font-mono font-normal text-slate-400">
                                {tr.qty} @ {tr.entryPrice.toFixed(1)} → {tr.exitPrice.toFixed(1)}
                              </div>
                            </td>
                            <td className="py-2 px-2 font-mono text-[10px] text-slate-400">
                              <div>{tr.entryDate}</div>
                              <div>{tr.exitDate}</div>
                            </td>
                            <td
                              className={`py-2 px-2 text-right font-mono tabular-nums ${
                                tr.returnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {formatSignedPct(tr.returnPct)}
                            </td>
                            <td
                              className={`py-2 px-2 text-right font-mono font-semibold tabular-nums ${
                                tr.netPnlInr >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {formatSignedInr(tr.netPnlInr)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono text-[10px] text-slate-300">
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
          )}
        </div>
      ) : (
        <div className="bg-[#0C121D] border border-slate-800 rounded p-10 text-center text-xs text-slate-400">
          Click{' '}
          <span className="text-emerald-400 font-medium">
            Run 1-Year Swing + Screener Backtest
          </span>{' '}
          to verify your Screener.in institutional filter and CNC delivery rules against 1 year of
          real NSE historical candles.
        </div>
      )}
    </div>
  );
}
