const COMMON_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

const SECTOR_LIST = [
  { symbol: '^CNXIT', name: 'NIFTY IT' },
  { symbol: '^NSEBANK', name: 'NIFTY Bank' },
  { symbol: '^CNXAUTO', name: 'NIFTY Auto' },
  { symbol: '^CNXPHARMA', name: 'NIFTY Pharma' },
  { symbol: '^CNXFMCG', name: 'NIFTY FMCG' },
  { symbol: '^CNXMETAL', name: 'NIFTY Metal' },
  { symbol: '^CNXENERGY', name: 'NIFTY Energy' },
];

let sectorsCache = null;
let sectorsCacheTs = 0;
const atrCache = new Map();

async function fetchSectorQuote(sec) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      sec.symbol
    )}?interval=1d&range=2d`;
    const res = await fetch(url, {
      headers: COMMON_HEADERS,
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const meta = j?.chart?.result?.[0]?.meta;
    if (!meta || meta.regularMarketPrice == null) return null;
    const price = Number(meta.regularMarketPrice.toFixed(2));
    const prev = meta.chartPreviousClose || meta.previousClose || price;
    const changePct = prev > 0 ? Number((((price - prev) / prev) * 100).toFixed(2)) : 0;
    return {
      symbol: sec.symbol,
      name: sec.name,
      price,
      changePct,
    };
  } catch {
    return null;
  }
}

async function getAllSectors(force = false) {
  if (!force && sectorsCache && Date.now() - sectorsCacheTs < 60000) {
    return sectorsCache;
  }
  const results = (await Promise.all(SECTOR_LIST.map(fetchSectorQuote))).filter(Boolean);
  sectorsCache = results;
  sectorsCacheTs = Date.now();
  return results;
}

async function getDailyATR(yahooSymbol, spotPrice, force = false) {
  const cached = atrCache.get(yahooSymbol);
  if (!force && cached && Date.now() - cached.ts < 300000) {
    return cached.atr;
  }
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?interval=1d&range=1mo`;
    const res = await fetch(url, {
      headers: COMMON_HEADERS,
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) throw new Error('ATR fetch failed');
    const j = await res.json();
    const q = j?.chart?.result?.[0]?.indicators?.quote?.[0];
    if (!q || !q.high || !q.low || !q.close) throw new Error('Invalid ATR data');

    const trs = [];
    for (let i = 1; i < q.high.length; i++) {
      if (q.high[i] != null && q.low[i] != null && q.close[i - 1] != null) {
        const tr = Math.max(
          q.high[i] - q.low[i],
          Math.abs(q.high[i] - q.close[i - 1]),
          Math.abs(q.low[i] - q.close[i - 1])
        );
        trs.push(tr);
      }
    }
    const recent = trs.slice(-14);
    const atr =
      recent.length > 0
        ? Number((recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(2))
        : Number((spotPrice * 0.0085).toFixed(2));
    atrCache.set(yahooSymbol, { ts: Date.now(), atr });
    return atr;
  } catch {
    return Number((spotPrice * 0.0085).toFixed(2));
  }
}

async function buildNextDayOutlook({
  symbol,
  spotPrice,
  indicators,
  optionChain,
  news,
  globalMacro,
  force = false,
}) {
  const [sectors, dailyAtr] = await Promise.all([
    getAllSectors(force),
    getDailyATR(symbol.yahoo, spotPrice, force),
  ]);

  const greenSectors = sectors.filter((s) => s.changePct > 0.05).length;
  const redSectors = sectors.filter((s) => s.changePct < -0.05).length;
  const avgSectorPct =
    sectors.length > 0
      ? Number(
          (sectors.reduce((sum, s) => sum + s.changePct, 0) / sectors.length).toFixed(2)
        )
      : 0;

  let score = 0; // -100 to +100

  // 1. Sectors Breadth (25 pts)
  if (greenSectors >= 5 && avgSectorPct > 0.15) score += 25;
  else if (redSectors >= 5 && avgSectorPct < -0.15) score -= 25;
  else if (avgSectorPct > 0.1) score += 12;
  else if (avgSectorPct < -0.1) score -= 12;

  // 2. Chart Trend (25 pts)
  if (spotPrice > indicators.ema9 && indicators.ema9 > indicators.ema21) score += 20;
  else if (spotPrice < indicators.ema9 && indicators.ema9 < indicators.ema21) score -= 20;
  if (indicators.rsi >= 53) score += 5;
  else if (indicators.rsi <= 47) score -= 5;

  // 3. Global Cues & FII (25 pts)
  if (globalMacro) {
    if (globalMacro.macroBias === 'BULLISH') score += 18;
    else if (globalMacro.macroBias === 'BEARISH') score -= 18;
    if (globalMacro.fiiDii?.fiiNet > 300) score += 7;
    else if (globalMacro.fiiDii?.fiiNet < -300) score -= 7;
  }

  // 4. Option Chain PCR (15 pts)
  if (optionChain.pcr >= 1.15) score += 15;
  else if (optionChain.pcr <= 0.85) score -= 15;

  // 5. Live News Sentiment & Impact (15 pts)
  if (news.overallSentiment === 'BULLISH') score += news.newsPrediction?.impactLevel === 'HIGH' ? 15 : 10;
  else if (news.overallSentiment === 'BEARISH') score -= news.newsPrediction?.impactLevel === 'HIGH' ? 15 : 10;

  // Compute realistic expected point move using 14-day Daily ATR
  const minMovePts = Math.round(dailyAtr * 0.45);
  const maxMovePts = Math.round(dailyAtr * 1.05);
  const minMovePct = Number(((minMovePts / spotPrice) * 100).toFixed(2));
  const maxMovePct = Number(((maxMovePts / spotPrice) * 100).toFixed(2));

  let bias = 'SIDEWAYS / RANGEBOUND';
  let directionText = `±${minMovePts} se ±${maxMovePts} pts (±${minMovePct}% – ${maxMovePct}%)`;
  let projectedLow = Math.round(spotPrice - maxMovePts * 0.75);
  let projectedHigh = Math.round(spotPrice + maxMovePts * 0.75);

  if (score >= 22) {
    bias = 'BULLISH (UP MOVE EXPECTED)';
    directionText = `+${minMovePts} se +${maxMovePts} pts (+${minMovePct}% se +${maxMovePct}%)`;
    projectedLow = Math.round(spotPrice - minMovePts * 0.4);
    projectedHigh = Math.round(spotPrice + maxMovePts);
  } else if (score <= -22) {
    bias = 'BEARISH (DOWN MOVE EXPECTED)';
    directionText = `-${minMovePts} se -${maxMovePts} pts (-${minMovePct}% se -${maxMovePct}%)`;
    projectedLow = Math.round(spotPrice - maxMovePts);
    projectedHigh = Math.round(spotPrice + minMovePts * 0.4);
  }

  const confidence = Math.min(88, Math.max(42, Math.round(46 + Math.abs(score) * 0.45)));
  const topSector = [...sectors].sort((a, b) => b.changePct - a.changePct)[0];
  const weakSector = [...sectors].sort((a, b) => a.changePct - b.changePct)[0];

  const summary = `Sectors (${greenSectors} Green / ${redSectors} Red, Avg ${avgSectorPct >= 0 ? '+' : ''}${avgSectorPct}%), Daily ATR (~${dailyAtr} pts), News (${news.overallSentiment}), aur Global/FII cues (${globalMacro?.macroBias || 'NEUTRAL'}) ke hisab se agle trading day ${bias === 'BULLISH (UP MOVE EXPECTED)' ? 'UPAR' : bias === 'BEARISH (DOWN MOVE EXPECTED)' ? 'NICHE' : 'RANGEBOUND'} move (${directionText}) rehne ki sambhavna hai.${topSector ? ` Strongest: ${topSector.name} (${topSector.changePct >= 0 ? '+' : ''}${topSector.changePct}%).` : ''}${weakSector ? ` Weakest: ${weakSector.name} (${weakSector.changePct >= 0 ? '+' : ''}${weakSector.changePct}%).` : ''}`;

  return {
    bias,
    score,
    confidence,
    dailyAtr,
    directionText,
    projectedLow,
    projectedHigh,
    greenSectors,
    redSectors,
    avgSectorPct,
    sectors,
    summary,
  };
}

module.exports = { buildNextDayOutlook };
