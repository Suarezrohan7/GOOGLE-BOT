import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type {
  AgentCommitteeVote,
  AgentConsensusPick,
  BotStateSnapshot,
  MultiAgentBriefing,
} from '../shared/types.ts';
import { getCachedMarketNewsDigest } from './newsFeed.ts';
import { runInstitutionalResearch, type InstitutionalDossier } from './screenerResearch.ts';

const AGENT_SWARM_CANDIDATES = [
  'AXISBANK',
  'PNB',
  'BEL',
  'CDSL',
  'BANKBARODA',
  'FEDERALBNK',
  'CHENNPETRO',
  'RBLBANK',
  'TATAPOWER',
  'IRCTC',
  'RVNL',
  'RECLTD',
  'PFC',
  'SBIN',
  'INFY',
  'HAL',
  'ICICIBANK',
  'EXIDEIND',
];

let cachedBriefing: MultiAgentBriefing | null = null;
let cachedBriefingAtMs = 0;

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function getCachedMultiAgentBriefing(): MultiAgentBriefing | null {
  return cachedBriefing;
}

export async function runMultiAgentBriefing(
  snapshot: BotStateSnapshot,
  heldDematSymbols: Set<string>,
  forceRefresh = false
): Promise<MultiAgentBriefing> {
  if (!forceRefresh && cachedBriefing && Date.now() - cachedBriefingAtMs < 15 * 60 * 1000) {
    return cachedBriefing;
  }

  const budgetCap =
    snapshot.upstoxLiveBalanceInr !== null && snapshot.upstoxLiveBalanceInr > 500
      ? snapshot.upstoxLiveBalanceInr
      : snapshot.currentEquityInr > 500
        ? snapshot.currentEquityInr
        : 9500;

  const newsDigest = snapshot.newsDigest || getCachedMarketNewsDigest();
  const dossiers: InstitutionalDossier[] = [];

  // Run Screener + 1Y Daily chart scan in tiny batches of 3 to stay well within 417MB RAM
  for (let i = 0; i < AGENT_SWARM_CANDIDATES.length; i += 3) {
    const batch = AGENT_SWARM_CANDIDATES.slice(i, i + 3);
    const res = await Promise.all(
      batch.map((sym) => runInstitutionalResearch(sym, undefined, false).catch(() => null))
    );
    for (const d of res) {
      if (d && d.technicals && d.technicals.ltp > 0) {
        dossiers.push(d);
      }
    }
  }

  const affordable = dossiers.filter((d) => (d.technicals?.ltp ?? 999999) <= budgetCap * 0.96);
  const scoredPicks: AgentConsensusPick[] = [];

  for (const d of affordable) {
    const t = d.technicals!;
    const alreadyHeld =
      heldDematSymbols.has(d.symbol) || snapshot.positions.some((p) => p.symbol === d.symbol);
    const symNews = newsDigest?.symbolBias?.[d.symbol];

    const stopDist = Math.min(t.ltp * 0.075, Math.max(t.dailyAtr14 * 2.2, t.ltp * 0.055));
    const targetDist = Math.max(t.dailyAtr14 * 6.0, t.ltp * 0.2);

    const agent1Fundamental = `Score ${d.convictionScore}/10 (${d.verdict}) | ROE ${d.fundamentals.roePct}%, ROCE ${d.fundamentals.rocePct}%, PE ${d.fundamentals.pe}${d.redFlags.length ? ` | Flag: ${d.redFlags[0]}` : ''}`;
    const agent2MacroNews = symNews
      ? `News ${symNews.score >= 0 ? '+' : ''}${symNews.score}: ${symNews.headline.slice(0, 65)}`
      : `Macro ${newsDigest?.macroSentiment ?? 'NEUTRAL'} | India VIX ${snapshot.session.indiaVix.toFixed(1)}`;
    const agent3ChartRisk = alreadyHeld
      ? `HOLDING DUPLICATE GUARD: Already held in Upstox/Demat`
      : `${t.phase}${t.swingSetup ? ` (${t.swingSetup})` : ''} | RSI ${t.rsi14} | SL ₹${Math.round(t.ltp - stopDist)} / Tgt ₹${Math.round(t.ltp + targetDist)}`;

    let consensusVerdict: AgentConsensusPick['consensusVerdict'] = 'WATCHLIST';
    if (alreadyHeld || (symNews && symNews.score <= -2) || d.verdict === 'AVOID') {
      consensusVerdict = 'VETO';
    } else if (
      d.verdict === 'BUY' &&
      d.convictionScore >= 7.0 &&
      (t.swingSetup === 'SWING_PULLBACK' || t.phase === 'MARKUP')
    ) {
      consensusVerdict = 'STRONG_BUY';
    }

    scoredPicks.push({
      symbol: d.symbol,
      sector: d.sector,
      ltp: t.ltp,
      convictionScore: d.convictionScore,
      consensusVerdict,
      phase: t.phase,
      swingSetup: t.swingSetup,
      stopLossInr: Math.round((t.ltp - stopDist) * 100) / 100,
      targetInr: Math.round((t.ltp + targetDist) * 100) / 100,
      agent1Fundamental,
      agent2MacroNews,
      agent3ChartRisk,
    });
  }

  scoredPicks.sort((a, b) => {
    const rank = (v: AgentConsensusPick['consensusVerdict']) =>
      v === 'STRONG_BUY' ? 2 : v === 'WATCHLIST' ? 1 : 0;
    if (rank(b.consensusVerdict) !== rank(a.consensusVerdict)) {
      return rank(b.consensusVerdict) - rank(a.consensusVerdict);
    }
    return b.convictionScore - a.convictionScore;
  });

  const strongBuys = scoredPicks.filter((p) => p.consensusVerdict === 'STRONG_BUY');
  const vix = snapshot.session.indiaVix;
  const macroRegime = snapshot.aiSupervisor?.regimeAssessment ?? (vix >= 20 ? 'DEFENSIVE' : 'SELECTIVE');

  const committeeVotes: AgentCommitteeVote[] = [
    {
      agentName: 'Agent 1 · Fundamental Forensic',
      role: 'Screener.in Ratios, CFO/PAT & Promoter DNA',
      status: strongBuys.length >= 2 ? 'BULLISH' : 'SELECTIVE',
      score: strongBuys.length > 0 ? Math.round(strongBuys[0].convictionScore * 10) : 64,
      summary: `Audited ${affordable.length} NSE leaders ≤ ₹${Math.round(budgetCap)}: ${strongBuys.length} passed ROE/ROCE, cash-conversion & valuation gates.`,
    },
    {
      agentName: 'Agent 2 · Macro & News Strategist',
      role: 'ET/Livemint Headlines, India VIX & Regime',
      status: macroRegime === 'RISK_ON' ? 'BULLISH' : macroRegime === 'SELECTIVE' ? 'SELECTIVE' : 'CAUTIOUS',
      score: Math.max(35, Math.min(92, 72 + (newsDigest?.macroScore ?? 0) * 3 - (vix > 18 ? 12 : 0))),
      summary: `Macro ${newsDigest?.macroSentiment ?? 'NEUTRAL'} (${newsDigest?.headlines.length ?? 0} headlines), India VIX ${vix.toFixed(1)}, regime ${macroRegime}.`,
    },
    {
      agentName: 'Agent 3 · Stage-2 Chart & Risk Execution',
      role: 'Daily EMA/SMA + 25D Time Machine + Demat Guard',
      status: strongBuys.some((p) => p.swingSetup === 'SWING_PULLBACK') ? 'BULLISH' : 'SELECTIVE',
      score: strongBuys.some((p) => p.swingSetup) ? 84 : 66,
      summary: `${strongBuys.filter((p) => p.swingSetup).length} active Stage-2 Pullback/Breakout triggers ready; Long-Only + Non-DDPI Priority-5 sell alerts armed.`,
    },
  ];

  const marketSessionLabel = snapshot.session.isHoliday
    ? `NSE HOLIDAY (${snapshot.session.holidayName}) · Pre-Market Prep`
    : snapshot.session.isWeekend
      ? 'WEEKEND RESEARCH MODE · Next Open Mon 09:15 IST'
      : `${snapshot.session.phase} · ${snapshot.session.istTimeStr}`;

  let executiveActionPlan =
    strongBuys.length > 0
      ? `3-Agent Consensus Ready: ${strongBuys
          .slice(0, 3)
          .map((p) => `${p.symbol} (₹${p.ltp}, ${p.convictionScore}/10)`)
          .join(', ')} cleared for CNC Delivery on next NSE open (09:15 IST).`
      : `Hold cash defensively: zero affordable NSE leaders cleared all 3 agents' Stage-2 + Screener >=7.0/10 criteria today.`;

  let engineMode: MultiAgentBriefing['engineMode'] = 'DETERMINISTIC_SWARM';

  const ai = createGeminiClient();
  if (ai && scoredPicks.length > 0) {
    try {
      const topSummary = scoredPicks.slice(0, 6).map((p) => ({
        symbol: p.symbol,
        ltp: p.ltp,
        score: p.convictionScore,
        consensus: p.consensusVerdict,
        phase: p.phase,
        setup: p.swingSetup,
        fundamental: p.agent1Fundamental,
        news: p.agent2MacroNews,
      }));
      const resp = await Promise.race([
        ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: `Synthesize a crisp 2-sentence institutional action plan from our 3 NSE trading agents (Fundamental, Macro/News, Technical/Risk) for capital ₹${Math.round(budgetCap)} under ${marketSessionLabel}:\n${JSON.stringify(topSummary)}`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                executiveActionPlan: { type: Type.STRING },
              },
              required: ['executiveActionPlan'],
            },
          },
        }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 6500)),
      ]);
      const parsed = JSON.parse(resp.text ?? '{}') as { executiveActionPlan?: string };
      if (parsed.executiveActionPlan?.trim()) {
        executiveActionPlan = parsed.executiveActionPlan.trim();
        engineMode = 'GEMINI_MULTI_AGENT';
      }
    } catch {
      // Deterministic swarm plan already populated
    }
  }

  cachedBriefing = {
    generatedAt: new Date().toISOString(),
    engineMode,
    marketSessionLabel,
    macroRegime,
    committeeVotes,
    topConsensusPicks: scoredPicks.slice(0, 8),
    executiveActionPlan,
  };
  cachedBriefingAtMs = Date.now();
  return cachedBriefing;
}
