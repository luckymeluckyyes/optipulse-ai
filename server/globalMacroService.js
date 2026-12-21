const COMMON_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

let macroCache = null;
let macroCacheTs = 0;
const MACRO_TTL_MS = 10000;

async function fetchYahooQuote(symbol, label, group) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol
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
    const change = Number((price - prev).toFixed(2));
    const changePct = prev > 0 ? Number(((change / prev) * 100).toFixed(2)) : 0;

    return {
      symbol,
      label,
      group,
      price,
      change,
      changePct,
      status: 'LIVE',
    };
  } catch {
    return null;
  }
}

async function fetchFiiDii() {
  try {
    const res = await fetch('https://www.nseindia.com/api/fiidiiTradeReact', {
      headers: COMMON_HEADERS,
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;

    const fiiRow = rows.find((r) => (r.category || '').toUpperCase().includes('FII'));
    const diiRow = rows.find((r) => (r.category || '').toUpperCase().includes('DII'));

    return {
      date: fiiRow?.date || diiRow?.date || 'Latest',
      fiiNet: fiiRow ? Number(fiiRow.netValue) : null,
      fiiBuy: fiiRow ? Number(fiiRow.buyValue) : null,
      fiiSell: fiiRow ? Number(fiiRow.sellValue) : null,
      diiNet: diiRow ? Number(diiRow.netValue) : null,
      diiBuy: diiRow ? Number(diiRow.buyValue) : null,
      diiSell: diiRow ? Number(diiRow.sellValue) : null,
      source: 'NSE_LIVE',
    };
  } catch {
    return null;
  }
}

async function getGlobalMacroData(niftySpot = null, force = false) {
  if (!force && macroCache && Date.now() - macroCacheTs < MACRO_TTL_MS) {
    return macroCache;
  }

  const [
    dow,
    nasdaq,
    spFut,
    nqFut,
    ymFut,
    brent,
    usdinr,
    nikkei,
    hangseng,
    kospi,
    fiiDii,
  ] = await Promise.all([
    fetchYahooQuote('^DJI', 'Dow Jones', 'US_INDICES'),
    fetchYahooQuote('^IXIC', 'Nasdaq', 'US_INDICES'),
    fetchYahooQuote('ES=F', 'S&P 500 Fut', 'US_FUTURES'),
    fetchYahooQuote('NQ=F', 'Nasdaq Fut', 'US_FUTURES'),
    fetchYahooQuote('YM=F', 'Dow Fut', 'US_FUTURES'),
    fetchYahooQuote('BZ=F', 'Brent Crude ($)', 'COMMODITY'),
    fetchYahooQuote('INR=X', 'USD / INR (₹)', 'CURRENCY'),
    fetchYahooQuote('^N225', 'Nikkei 225', 'ASIA'),
    fetchYahooQuote('^HSI', 'Hang Seng', 'ASIA'),
    fetchYahooQuote('^KS11', 'KOSPI', 'ASIA'),
    fetchFiiDii(),
  ]);

  const items = [dow, nasdaq, spFut, nqFut, ymFut, brent, usdinr, nikkei, hangseng, kospi].filter(
    Boolean
  );

  // Compute implied GIFT Nifty cue from US Futures + Asia average %
  const cueDrivers = [spFut, nqFut, nikkei, hangseng].filter(Boolean);
  const avgGlobalPct =
    cueDrivers.length > 0
      ? Number(
          (
            cueDrivers.reduce((s, x) => s + x.changePct, 0) / cueDrivers.length
          ).toFixed(2)
        )
      : 0;

  const giftNiftyImplied =
    niftySpot != null
      ? {
          label: 'GIFT Nifty (Implied Cue)',
          price: Number((niftySpot * (1 + avgGlobalPct / 100)).toFixed(2)),
          changePct: avgGlobalPct,
          pointsCue: Number(((niftySpot * avgGlobalPct) / 100).toFixed(1)),
          status: 'IMPLIED_FROM_GLOBAL',
        }
      : null;

  // Overall Global Sentiment Bias
  let globalScore = 0;
  if (spFut) globalScore += spFut.changePct > 0.15 ? 1 : spFut.changePct < -0.15 ? -1 : 0;
  if (nqFut) globalScore += nqFut.changePct > 0.15 ? 1 : nqFut.changePct < -0.15 ? -1 : 0;
  if (dow) globalScore += dow.changePct > 0.15 ? 1 : dow.changePct < -0.15 ? -1 : 0;
  if (nikkei) globalScore += nikkei.changePct > 0.2 ? 1 : nikkei.changePct < -0.2 ? -1 : 0;
  if (hangseng) globalScore += hangseng.changePct > 0.2 ? 1 : hangseng.changePct < -0.2 ? -1 : 0;
  // Lower Brent crude is positive for India; sharp spike is negative
  if (brent) globalScore += brent.changePct < -0.5 ? 1 : brent.changePct > 1.2 ? -1 : 0;
  // Weakening rupee (USD/INR rising) is negative; strengthening rupee (falling) is positive
  if (usdinr) globalScore += usdinr.changePct < -0.15 ? 1 : usdinr.changePct > 0.25 ? -1 : 0;
  // FII net flow
  if (fiiDii?.fiiNet != null) {
    globalScore += fiiDii.fiiNet > 300 ? 1 : fiiDii.fiiNet < -300 ? -1 : 0;
  }

  let macroBias = 'NEUTRAL';
  if (globalScore >= 2) macroBias = 'BULLISH';
  else if (globalScore <= -2) macroBias = 'BEARISH';

  const result = {
    giftNifty: giftNiftyImplied,
    usIndices: [dow, nasdaq].filter(Boolean),
    usFutures: [spFut, nqFut, ymFut].filter(Boolean),
    asia: [nikkei, hangseng, kospi].filter(Boolean),
    brentCrude: brent,
    rupee: usdinr,
    fiiDii,
    globalScore,
    macroBias,
    updatedAt: new Date().toISOString(),
  };

  macroCache = result;
  macroCacheTs = Date.now();
  return result;
}

module.exports = { getGlobalMacroData };
