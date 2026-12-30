const { SYMBOLS } = require('./symbols');
const { analyzeIndicators } = require('./indicators');
const { recordAndAnalyzeOI } = require('./oiTracker');
const { loadPortfolio } = require('./paperTrading');

const candleCache = new Map();
const chainCache = new Map();
const inFlightChain = new Map();
const lastGoodChain = new Map();
const closedTickCache = new Map();

const COMMON_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

function normCDF(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804 * Math.exp((-x * x) / 2);
  const p =
    d *
    t *
    (0.3193815 +
      t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

function blackScholes(spot, strike, tYears, r, sigma, type) {
  if (tYears <= 0) tYears = 1 / 365;
  const d1 =
    (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * tYears) /
    (sigma * Math.sqrt(tYears));
  const d2 = d1 - sigma * Math.sqrt(tYears);

  if (type === 'CE') {
    const price = spot * normCDF(d1) - strike * Math.exp(-r * tYears) * normCDF(d2);
    const delta = normCDF(d1);
    return { price: Math.max(0.5, Number(price.toFixed(2))), delta: Number(delta.toFixed(2)) };
  } else {
    const price = strike * Math.exp(-r * tYears) * normCDF(-d2) - spot * normCDF(-d1);
    const delta = normCDF(d1) - 1;
    return { price: Math.max(0.5, Number(price.toFixed(2))), delta: Number(delta.toFixed(2)) };
  }
}

async function fetchGrowwIntradayCandles(symbolConfig, interval = '5m') {
  const intervalMap = { '1m': 1, '5m': 5, '15m': 15, '1h': 60 };
  const mins = intervalMap[interval];
  if (!mins || !symbolConfig.growwOhlcUrl) return null;
  const growwSym = symbolConfig.growwOhlcUrl.split('/').pop();
  const exchange = symbolConfig.exchange || 'NSE';
  const url = `https://groww.in/v1/api/charting_service/v2/chart/exchange/${exchange}/segment/CASH/${encodeURIComponent(
    growwSym
  )}/daily?intervalInMinutes=${mins}&minimal=false&_=${Date.now()}`;
  try {
    const res = await fetch(url, {
      headers: { ...COMMON_HEADERS, 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const raw = json?.candles;
    if (!Array.isArray(raw) || raw.length === 0) return null;
    return raw
      .filter((c) => Array.isArray(c) && c.length >= 5 && c[1] != null && c[4] != null)
      .map((c) => ({
        time: Number(c[0]),
        open: Number(Number(c[1]).toFixed(2)),
        high: Number(Number(c[2]).toFixed(2)),
        low: Number(Number(c[3]).toFixed(2)),
        close: Number(Number(c[4]).toFixed(2)),
        volume: Number(c[5] || 0),
      }));
  } catch {
    return null;
  }
}

async function fetchYahooCandles(symbolConfig, interval = '5m', force = false) {
  const rangeMap = { '1m': '7d', '5m': '1mo', '15m': '1mo', '1h': '3mo', '1d': '6mo' };
  const range = rangeMap[interval] || '1mo';
  const cacheKey = `${symbolConfig.id}_${interval}`;
  const cached = candleCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.ts < 5000) return cached.data;

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbolConfig.yahoo
  )}?interval=${interval}&range=${range}`;

  const res = await fetch(url, {
    headers: COMMON_HEADERS,
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Yahoo status ${res.status}`);
  const json = await res.json();
  const result = json?.chart?.result?.[0];
  if (!result || !result.timestamp) throw new Error('Invalid Yahoo payload');

  const timestamps = result.timestamp;
  const quote = result.indicators.quote[0];
  const candles = [];
  for (let i = 0; i < timestamps.length; i++) {
    if (
      quote.open[i] != null &&
      quote.high[i] != null &&
      quote.low[i] != null &&
      quote.close[i] != null
    ) {
      candles.push({
        time: timestamps[i],
        open: Number(quote.open[i].toFixed(2)),
        high: Number(quote.high[i].toFixed(2)),
        low: Number(quote.low[i].toFixed(2)),
        close: Number(quote.close[i].toFixed(2)),
        volume: quote.volume[i] || 0,
      });
    }
  }
  if (candles.length < 5) throw new Error('Too few candles');

  const meta = result.meta || {};
  const prevClose = meta.chartPreviousClose || meta.previousClose || candles[0].open;
  const spotPrice = meta.regularMarketPrice || candles[candles.length - 1].close;

  // Keep ~20+ trading days of candles instead of capping at 120
  const cutoffSec = Math.floor(Date.now() / 1000) - 25 * 86400;
  const recentCandles =
    interval === '1d' || interval === '1h'
      ? candles.slice(-500)
      : candles.filter((c) => c.time >= cutoffSec);

  const payload = {
    source: 'YAHOO_LIVE',
    spotPrice: Number(spotPrice.toFixed(2)),
    prevClose: Number(prevClose.toFixed(2)),
    marketTime: meta.regularMarketTime
      ? new Date(meta.regularMarketTime * 1000).toISOString()
      : new Date().toISOString(),
    candles: recentCandles.length >= 20 ? recentCandles : candles.slice(-500),
  };
  candleCache.set(cacheKey, { ts: Date.now(), data: payload });
  return payload;
}

async function fetchGrowwSpot(symbolConfig) {
  if (!symbolConfig.growwOhlcUrl) return null;
  try {
    const sep = symbolConfig.growwOhlcUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${symbolConfig.growwOhlcUrl}${sep}_=${Date.now()}`, {
      headers: { ...COMMON_HEADERS, 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;
    const j = await res.json();
    // j.value is the real-time live index price; indexIndicativePrice is pre-open/close
    const price = j.value || j.ltp || j.indexIndicativePrice || j.close;
    if (!price) return null;
    return {
      source: 'GROWW_LIVE',
      spotPrice: Number(price.toFixed(2)),
      prevClose: j.close ? Number(j.close.toFixed(2)) : null,
      dayChange: j.dayChange != null ? Number(j.dayChange.toFixed(2)) : null,
      dayChangePerc: j.dayChangePerc != null ? Number(j.dayChangePerc.toFixed(2)) : null,
      high: j.high,
      low: j.low,
      open: j.open,
    };
  } catch {
    return null;
  }
}

async function fetchMoneycontrolSpot(symbolConfig) {
  if (!symbolConfig.moneycontrolId) return null;
  try {
    const url = `https://priceapi.moneycontrol.com/pricefeed/notapplicable/inidicesindia/${symbolConfig.moneycontrolId}?_=${Date.now()}`;
    const res = await fetch(url, {
      headers: { ...COMMON_HEADERS, 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const d = j?.data;
    if (!d || !d.pricecurrent) return null;
    return {
      source: 'MONEYCONTROL_LIVE',
      spotPrice: Number(String(d.pricecurrent).replace(/,/g, '')),
      change: d.CHANGE != null ? Number(String(d.CHANGE).replace(/,/g, '')) : null,
      changePct: d.PERCCHANGE != null ? Number(String(d.PERCCHANGE).replace(/,/g, '')) : null,
      lastUpdated: d.lastupd || null,
    };
  } catch {
    return null;
  }
}

async function fetchGrowwOptionChain(symbolConfig, spotPrice, force = false) {
  if (!symbolConfig.growwSlug) return null;
  const cached = chainCache.get(symbolConfig.id);
  if (!force && cached && Date.now() - cached.ts < 800) return cached.data;
  if (inFlightChain.has(symbolConfig.id)) return inFlightChain.get(symbolConfig.id);

  const reqPromise = (async () => {
  try {
    const url = `https://groww.in/v1/api/option_chain_service/v1/option_chain/${symbolConfig.growwSlug}?expiry=&_=${Date.now()}`;
    const res = await fetch(url, {
      headers: { ...COMMON_HEADERS, 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const oc = json?.optionChain;
    const rawRows = oc?.optionChains;
    if (!rawRows || rawRows.length === 0) return null;

    const expiry = oc?.expiryDetailsDto?.currentExpiry || 'Current Expiry';
    const step = symbolConfig.strikeStep;
    let atmStrike = Math.round(spotPrice / step) * step;

    // Groww returns strikePrice in paise (e.g. 2570000 => 25700)
    const allStrikes = rawRows.map((r) => ({
      ...r,
      strike: Number((r.strikePrice / 100).toFixed(2)),
    }));
    let normalized = allStrikes
      .filter((r) => Math.abs(r.strike - atmStrike) <= step * 7)
      .sort((a, b) => a.strike - b.strike);

    if (normalized.length < 3 && allStrikes.length >= 3) {
      const mid = allStrikes[Math.floor(allStrikes.length / 2)];
      atmStrike = Math.round(mid.strike / step) * step;
      normalized = allStrikes
        .filter((r) => Math.abs(r.strike - atmStrike) <= step * 7)
        .sort((a, b) => a.strike - b.strike);
    }

    if (normalized.length < 3) return null;

    let totalCallOI = 0;
    let totalPutOI = 0;
    let detectedLotSize = symbolConfig.lotSize;

    const rows = normalized.map((r) => {
      const ce = r.callOption || {};
      const pe = r.putOption || {};
      if (ce.marketLot) detectedLotSize = ce.marketLot;
      else if (pe.marketLot) detectedLotSize = pe.marketLot;

      const ceOI = ce.openInterest || 0;
      const peOI = pe.openInterest || 0;
      totalCallOI += ceOI;
      totalPutOI += peOI;

      const ceOiChange =
        ce.prevOpenInterest != null ? ceOI - ce.prevOpenInterest : 0;
      const peOiChange =
        pe.prevOpenInterest != null ? peOI - pe.prevOpenInterest : 0;

      return {
        strike: r.strike,
        isAtm: r.strike === atmStrike,
        ce: {
          contractName: ce.longDisplayName || `${symbolConfig.id} ${r.strike} CE`,
          ltp: Number(((ce.ltp > 0 ? ce.ltp : ce.close || ce.open || 0)).toFixed(2)),
          changePct: Number((ce.dayChangePerc || 0).toFixed(2)),
          oi: ceOI,
          oiChange: ceOiChange,
          volume: ce.volume || 0,
          delta: r.strike <= atmStrike ? 0.55 : 0.35,
        },
        pe: {
          contractName: pe.longDisplayName || `${symbolConfig.id} ${r.strike} PE`,
          ltp: Number(((pe.ltp > 0 ? pe.ltp : pe.close || pe.open || 0)).toFixed(2)),
          changePct: Number((pe.dayChangePerc || 0).toFixed(2)),
          oi: peOI,
          oiChange: peOiChange,
          volume: pe.volume || 0,
          delta: r.strike >= atmStrike ? -0.55 : -0.35,
        },
      };
    });

    const pcr = totalCallOI > 0 ? Number((totalPutOI / totalCallOI).toFixed(2)) : 1.0;
    const oiTracker = recordAndAnalyzeOI(
      symbolConfig.id,
      atmStrike,
      step,
      rows
    );

    const data = {
      source: 'GROWW_LIVE',
      expiry,
      lotSize: detectedLotSize,
      atmStrike,
      pcr,
      totalCallOI,
      totalPutOI,
      oiTracker,
      rows,
      allRowsMap: Object.fromEntries(
        rawRows.map((r) => {
          const strike = Number((r.strikePrice / 100).toFixed(2));
          const ce = r.callOption || {};
          const pe = r.putOption || {};
          return [
            strike,
            {
              ce: Number(((ce.ltp > 0 ? ce.ltp : ce.close || ce.open || 0)).toFixed(2)),
              pe: Number(((pe.ltp > 0 ? pe.ltp : pe.close || pe.open || 0)).toFixed(2)),
            },
          ];
        })
      ),
    };
    chainCache.set(symbolConfig.id, { ts: Date.now(), data });
    lastGoodChain.set(symbolConfig.id, data);
    return data;
  } catch {
    return lastGoodChain.get(symbolConfig.id) || null;
  } finally {
    inFlightChain.delete(symbolConfig.id);
  }
  })();

  inFlightChain.set(symbolConfig.id, reqPromise);
  return reqPromise;
}

function buildFallbackBSChain(symbolConfig, spotPrice) {
  const step = symbolConfig.strikeStep;
  const atmStrike = Math.round(spotPrice / step) * step;
  const rows = [];
  for (let i = -6; i <= 6; i++) {
    const strike = Number((atmStrike + i * step).toFixed(2));
    const ceBS = blackScholes(spotPrice, strike, 4 / 365, 0.065, 0.145, 'CE');
    const peBS = blackScholes(spotPrice, strike, 4 / 365, 0.065, 0.15, 'PE');
    rows.push({
      strike,
      isAtm: strike === atmStrike,
      ce: { ltp: ceBS.price, changePct: 0, oi: 0, oiChange: 0, volume: 0, delta: ceBS.delta },
      pe: { ltp: peBS.price, changePct: 0, oi: 0, oiChange: 0, volume: 0, delta: peBS.delta },
    });
  }
  return {
    source: 'OFFLINE_MODEL',
    expiry: 'Model',
    lotSize: symbolConfig.lotSize,
    atmStrike,
    pcr: 1.0,
    totalCallOI: 0,
    totalPutOI: 0,
    rows,
  };
}

function getMarketSessionStatus() {
  const nowIst = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })
  );
  const day = nowIst.getDay(); // 0=Sun, 6=Sat
  const mins = nowIst.getHours() * 60 + nowIst.getMinutes();
  const isWeekday = day >= 1 && day <= 5;
  const isOpen = isWeekday && mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30;
  return {
    isOpen,
    label: isOpen ? 'MARKET OPEN (LIVE)' : 'MARKET CLOSED (LAST SESSION)',
  };
}

async function getFullMarketSnapshot(symbolId = 'NIFTY', interval = '5m', force = false) {
  const symbolConfig = SYMBOLS[symbolId] || SYMBOLS.NIFTY;

  const [yahooRes, growwCandles, growwSpot, mcSpot] = await Promise.all([
    fetchYahooCandles(symbolConfig, interval, force).catch(() => null),
    fetchGrowwIntradayCandles(symbolConfig, interval).catch(() => null),
    fetchGrowwSpot(symbolConfig),
    fetchMoneycontrolSpot(symbolConfig),
  ]);

  const spotSources = [];
  if (growwSpot) spotSources.push('Groww');
  if (growwCandles?.length) spotSources.push('GrowwCandles');
  if (yahooRes) spotSources.push('Yahoo');
  if (mcSpot) spotSources.push('Moneycontrol');

  // Prefer Groww live spot consistently (matches Groww Option Chain); fallback to Moneycontrol/Yahoo
  const spotPrice =
    growwSpot?.spotPrice ||
    mcSpot?.spotPrice ||
    yahooRes?.spotPrice ||
    symbolConfig.basePrice;

  const prevClose =
    growwSpot?.prevClose || yahooRes?.prevClose || spotPrice;

  const change =
    growwSpot?.dayChange != null
      ? growwSpot.dayChange
      : Number((spotPrice - prevClose).toFixed(2));

  const changePct =
    growwSpot?.dayChangePerc != null
      ? growwSpot.dayChangePerc
      : prevClose > 0
      ? Number(((change / prevClose) * 100).toFixed(2))
      : 0;

  // Merge Yahoo history with exact live Groww NSE/BSE intraday candles (matching TradingView!)
  const mergedMap = new Map();
  for (const c of yahooRes?.candles || []) {
    mergedMap.set(c.time, c);
  }
  if (growwCandles && growwCandles.length > 0) {
    for (const c of growwCandles) {
      mergedMap.set(c.time, c);
    }
  }
  const candles = Array.from(mergedMap.values()).sort((a, b) => a.time - b.time);
  const intervalSecMap = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600 };
  const bucketSec = intervalSecMap[interval];
  if (bucketSec && candles.length > 0 && spotPrice > 0) {
    const nowBucket = Math.floor(Date.now() / 1000 / bucketSec) * bucketSec;
    const lastC = candles[candles.length - 1];
    if (nowBucket > lastC.time && getMarketSessionStatus().isOpen) {
      candles.push({
        time: nowBucket,
        open: spotPrice,
        high: spotPrice,
        low: spotPrice,
        close: spotPrice,
        volume: 0,
      });
    } else if (nowBucket === lastC.time) {
      lastC.close = spotPrice;
      if (spotPrice > lastC.high) lastC.high = spotPrice;
      if (spotPrice < lastC.low) lastC.low = spotPrice;
    }
  }
  const indicators = analyzeIndicators(candles);

  let optionChain = await fetchGrowwOptionChain(symbolConfig, spotPrice, force);
  if (!optionChain) {
    optionChain = lastGoodChain.get(symbolConfig.id) || buildFallbackBSChain(symbolConfig, spotPrice);
  }
  const positionLtps = await resolveOpenPositionLtps(symbolConfig.id, optionChain);

  const marketStatus = getMarketSessionStatus();
  const istTime = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium',
  });

  return {
    symbol: {
      ...symbolConfig,
      lotSize: optionChain.lotSize || symbolConfig.lotSize,
    },
    marketStatus,
    spotPrice,
    prevClose,
    change,
    changePct,
    spotSource: spotSources.length > 0 ? spotSources.join(' + ') : 'OFFLINE',
    verification: {
      growwSpot: growwSpot?.spotPrice || null,
      yahooSpot: yahooRes?.spotPrice || null,
      moneycontrolSpot: mcSpot?.spotPrice || null,
    },
    candles,
    indicators,
    optionChain,
    positionLtps,
    istTime,
    timestamp: new Date().toISOString(),
  };
}

async function resolveOpenPositionLtps(currentSymbolId, currentOptionChain) {
  const portfolio = loadPortfolio();
  const positions = portfolio?.positions || [];
  if (positions.length === 0) return {};

  const ltps = {};
  const otherSymbols = new Set();

  for (const pos of positions) {
    if (pos.symbol === currentSymbolId && currentOptionChain?.allRowsMap) {
      const entry = currentOptionChain.allRowsMap[String(Number(pos.strike))];
      const val = entry ? (pos.optionType === 'CE' ? entry.ce : entry.pe) : null;
      if (val && val > 0) ltps[pos.id] = val;
    } else {
      otherSymbols.add(pos.symbol);
    }
  }

  if (otherSymbols.size > 0) {
    await Promise.all(
      Array.from(otherSymbols).map(async (symId) => {
        const cfg = SYMBOLS[symId];
        if (!cfg) return;
        const liveSpot = await fetchGrowwSpot(cfg).catch(() => null);
        const chain = await fetchGrowwOptionChain(
          cfg,
          liveSpot?.spotPrice || cfg.basePrice,
          true
        );
        if (!chain?.allRowsMap) return;
        for (const pos of positions) {
          if (pos.symbol === symId) {
            const entry = chain.allRowsMap[String(Number(pos.strike))];
            const val = entry ? (pos.optionType === 'CE' ? entry.ce : entry.pe) : null;
            if (val && val > 0) ltps[pos.id] = val;
          }
        }
      })
    );
  }

  // Fallback direct lookup for any position still missing an LTP
  const missing = positions.filter((p) => !ltps[p.id]);
  if (missing.length > 0) {
    await Promise.all(
      missing.map(async (pos) => {
        const val = await getOptionContractLtp(pos.symbol, pos.strike, pos.optionType);
        if (val && val > 0) ltps[pos.id] = val;
      })
    );
  }

  return ltps;
}

async function getFastLiveTick(symbolId = 'NIFTY') {
  const symbolConfig = SYMBOLS[symbolId] || SYMBOLS.NIFTY;
  const marketStatus = getMarketSessionStatus();

  // When Indian market is closed (outside 9:15 AM - 3:30 PM IST Mon-Fri), return frozen closing snapshot
  if (!marketStatus.isOpen) {
    const cachedClosed = closedTickCache.get(symbolConfig.id);
    if (cachedClosed && Date.now() - cachedClosed.ts < 300000) {
      return {
        ...cachedClosed.data,
        istTime: new Date().toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          dateStyle: 'medium',
          timeStyle: 'medium',
        }),
      };
    }
  }

  const growwSpot = await fetchGrowwSpot(symbolConfig);
  const mcSpot = growwSpot ? null : await fetchMoneycontrolSpot(symbolConfig);
  // Use Groww consistently as primary (matches Option Chain), fallback to Moneycontrol
  const spotPrice = growwSpot?.spotPrice || mcSpot?.spotPrice || symbolConfig.basePrice;
  const optionChain = await fetchGrowwOptionChain(symbolConfig, spotPrice, marketStatus.isOpen);
  const positionLtps = await resolveOpenPositionLtps(symbolConfig.id, optionChain);

  const prevClose = growwSpot?.prevClose || spotPrice;
  const change =
    growwSpot?.dayChange != null
      ? growwSpot.dayChange
      : mcSpot?.change != null
      ? mcSpot.change
      : Number((spotPrice - prevClose).toFixed(2));
  const changePct =
    growwSpot?.dayChangePerc != null
      ? growwSpot.dayChangePerc
      : mcSpot?.changePct != null
      ? mcSpot.changePct
      : prevClose > 0
      ? Number(((change / prevClose) * 100).toFixed(2))
      : 0;

  const istTime = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'medium',
  });

  const tickPayload = {
    symbolId: symbolConfig.id,
    spotPrice: growwSpot || mcSpot ? spotPrice : null,
    change: growwSpot || mcSpot ? change : null,
    changePct: growwSpot || mcSpot ? changePct : null,
    optionChain,
    positionLtps,
    marketStatus,
    istTime,
  };

  if (!marketStatus.isOpen && (growwSpot || mcSpot)) {
    closedTickCache.set(symbolConfig.id, { ts: Date.now(), data: tickPayload });
  }

  return tickPayload;
}

async function getOptionContractLtp(symbolId, strike, optionType) {
  const symbolConfig = SYMBOLS[symbolId];
  if (!symbolConfig?.growwSlug) return null;
  try {
    const url = `https://groww.in/v1/api/option_chain_service/v1/option_chain/${symbolConfig.growwSlug}?expiry=&_=${Date.now()}`;
    const res = await fetch(url, {
      headers: { ...COMMON_HEADERS, 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const row = json?.optionChain?.optionChains?.find(
      (r) => Math.abs(r.strikePrice / 100 - Number(strike)) < 0.01
    );
    if (!row) return null;
    const leg = optionType === 'CE' ? row.callOption : row.putOption;
    if (!leg) return null;
    const price = leg.ltp > 0 ? leg.ltp : leg.close || leg.open || 0;
    return price > 0 ? Number(price.toFixed(2)) : null;
  } catch {
    return null;
  }
}

module.exports = { getFullMarketSnapshot, getFastLiveTick, getOptionContractLtp };
