const { SYMBOLS } = require('./symbols');
const { getFullMarketSnapshot } = require('./marketData');
const { analyzeIndicators } = require('./indicators');

// Store live option ticks per contract key so real-time candles stay exact
const liveOptionCandles = new Map();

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

function bsOptionPrice(spot, strike, tYears, r, sigma, type) {
  if (tYears <= 0) tYears = 1 / 365;
  const d1 =
    (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * tYears) /
    (sigma * Math.sqrt(tYears));
  const d2 = d1 - sigma * Math.sqrt(tYears);
  if (type === 'CE') {
    return Math.max(0.05, spot * normCDF(d1) - strike * Math.exp(-r * tYears) * normCDF(d2));
  }
  return Math.max(0.05, strike * Math.exp(-r * tYears) * normCDF(-d2) - spot * normCDF(-d1));
}

async function fetchGrowwOptionMeta(symbolConfig, strike, optionType) {
  if (!symbolConfig.growwSlug) return null;
  try {
    const url = `https://groww.in/v1/api/option_chain_service/v1/option_chain/${symbolConfig.growwSlug}?expiry=&_=${Date.now()}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const row = json?.optionChain?.optionChains?.find(
      (r) => Math.abs(r.strikePrice / 100 - Number(strike)) < 0.01
    );
    if (!row) return null;
    const leg = optionType === 'CE' ? row.callOption : row.putOption;
    if (!leg) return null;
    return {
      contractId: leg.growwContractId,
      contractName: leg.longDisplayName || `${symbolConfig.id} ${strike} ${optionType}`,
      ltp: leg.ltp > 0 ? leg.ltp : leg.close || leg.open || 0,
      open: leg.open || leg.ltp || 0,
      high: leg.high || leg.ltp || 0,
      low: leg.low || leg.ltp || 0,
      close: leg.close || leg.ltp || 0,
      dayChange: leg.dayChange || 0,
      dayChangePerc: leg.dayChangePerc || 0,
      oi: leg.openInterest || 0,
      volume: leg.volume || 0,
      expiry: json?.optionChain?.expiryDetailsDto?.currentExpiry || '',
    };
  } catch {
    return null;
  }
}

const INTERVAL_SEC = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '1d': 86400 };

function recordLiveOptionTick(key, bucketSec, ltp) {
  if (!ltp || ltp <= 0 || !bucketSec) return;
  const nowBucket = Math.floor(Date.now() / 1000 / bucketSec) * bucketSec;
  let bars = liveOptionCandles.get(key);
  if (!bars) {
    bars = [];
    liveOptionCandles.set(key, bars);
  }
  const last = bars[bars.length - 1];
  if (last && last.time === nowBucket) {
    last.close = ltp;
    if (ltp > last.high) last.high = ltp;
    if (ltp < last.low) last.low = ltp;
  } else {
    bars.push({ time: nowBucket, open: ltp, high: ltp, low: ltp, close: ltp, volume: 0 });
    if (bars.length > 300) bars.shift();
  }
}

function getDaysToExpiry(expiryStr) {
  if (!expiryStr) return 3;
  const expMs = new Date(`${expiryStr}T15:30:00+05:30`).getTime();
  if (!Number.isFinite(expMs)) return 3;
  return Math.max(0.25, (expMs - Date.now()) / 86400000);
}

async function getOptionContractChart(symbolId, strike, optionType, interval = '5m') {
  const symbolConfig = SYMBOLS[symbolId.toUpperCase()] || SYMBOLS.NIFTY;
  const numStrike = Number(strike);
  const type = String(optionType).toUpperCase() === 'PE' ? 'PE' : 'CE';
  const bucketSec = INTERVAL_SEC[interval] || 300;

  const [snapshot, optMeta] = await Promise.all([
    getFullMarketSnapshot(symbolConfig.id, interval, false),
    fetchGrowwOptionMeta(symbolConfig, numStrike, type),
  ]);

  const spotCandles = snapshot.candles || [];
  const currentSpot = snapshot.spotPrice;
  const liveLtp = optMeta?.ltp || 100;

  // Record this live option tick into our real-time candle store
  const cacheKey = `${symbolConfig.id}_${numStrike}_${type}_${interval}`;
  if (optMeta?.ltp > 0) {
    recordLiveOptionTick(cacheKey, bucketSec, liveLtp);
  }

  // Try Groww charting_service first if contractId exists
  let rawCandles = [];
  if (optMeta?.contractId && interval !== '1d') {
    try {
      const intervalMin = interval === '1m' ? 1 : interval === '15m' ? 15 : interval === '1h' ? 60 : 5;
      const startMs = Date.now() - 10 * 86400000;
      const url = `https://groww.in/v1/api/charting_service/v2/chart/exchange/${symbolConfig.exchange || 'NSE'}/segment/FNO/${optMeta.contractId}?endTimeInMillis=${Date.now()}&intervalInMinutes=${intervalMin}&startTimeInMillis=${startMs}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const j = await res.json();
        if (Array.isArray(j?.candles) && j.candles.length > 5) {
          rawCandles = j.candles.map((c) => ({
            time: c[0] > 1e12 ? Math.floor(c[0] / 1000) : Math.floor(c[0]),
            open: Number(c[1].toFixed(2)),
            high: Number(c[2].toFixed(2)),
            low: Number(c[3].toFixed(2)),
            close: Number(c[4].toFixed(2)),
            volume: c[5] || 0,
          }));
        }
      }
    } catch {
      // fallback below
    }
  }

  let source = 'GROWW_FNO_CHART';
  if (rawCandles.length === 0 && spotCandles.length > 0) {
    source = 'SPOT_MODEL_ANCHORED_TO_LIVE_LTP';
    const dte = getDaysToExpiry(optMeta?.expiry);
    const tYears = dte / 365;
    const r = 0.065;
    const sigma = symbolConfig.isIndex ? 0.145 : 0.24;
    const lastBs = bsOptionPrice(currentSpot, numStrike, tYears, r, sigma, type);
    const scale = lastBs > 0 ? liveLtp / lastBs : 1;

    const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const dayOpen = optMeta?.open > 0 ? optMeta.open : null;
    const dayHigh = optMeta?.high > 0 ? optMeta.high : null;
    const dayLow = optMeta?.low > 0 ? optMeta.low : null;

    rawCandles = spotCandles.slice(-300).map((c, idx, arr) => {
      let o = Number((bsOptionPrice(c.open, numStrike, tYears, r, sigma, type) * scale).toFixed(2));
      let cl = Number((bsOptionPrice(c.close, numStrike, tYears, r, sigma, type) * scale).toFixed(2));
      const hRaw = Number((bsOptionPrice(type === 'CE' ? c.high : c.low, numStrike, tYears, r, sigma, type) * scale).toFixed(2));
      const lRaw = Number((bsOptionPrice(type === 'CE' ? c.low : c.high, numStrike, tYears, r, sigma, type) * scale).toFixed(2));
      let high = Math.max(o, cl, hRaw, lRaw);
      let low = Math.max(0.05, Math.min(o, cl, hRaw, lRaw));

      // Clamp today's intraday bars within actual contract Day High / Day Low when available
      const cDay = new Date(c.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      if (cDay === todayIst && dayHigh && dayLow) {
        o = Math.min(dayHigh, Math.max(dayLow, o));
        cl = Math.min(dayHigh, Math.max(dayLow, cl));
        high = Math.min(dayHigh, Math.max(o, cl, high));
        low = Math.max(dayLow, Math.min(o, cl, low));
      }

      if (idx === arr.length - 1 && liveLtp > 0) {
        return {
          time: c.time,
          open: o,
          high: Math.max(high, liveLtp),
          low: Math.min(low, liveLtp),
          close: liveLtp,
          volume: c.volume,
        };
      }
      return { time: c.time, open: o, high, low, close: cl, volume: c.volume };
    });

    // Anchor today's first candle open to actual contract Day Open
    if (dayOpen && rawCandles.length > 0) {
      const firstToday = rawCandles.find(
        (b) => new Date(b.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === todayIst
      );
      if (firstToday) {
        firstToday.open = dayOpen;
        firstToday.high = Math.max(firstToday.high, dayOpen);
        firstToday.low = Math.min(firstToday.low, dayOpen);
      }
    }
  }

  // Overlay any exact live-recorded option ticks on top
  const recorded = liveOptionCandles.get(cacheKey);
  if (recorded && recorded.length > 0 && rawCandles.length > 0) {
    const byTime = new Map(rawCandles.map((b) => [b.time, b]));
    for (const rb of recorded) {
      byTime.set(rb.time, { ...rb });
    }
    rawCandles = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
    source = 'LIVE_OPTION_TICKS';
  }

  const indicators = analyzeIndicators(rawCandles);

  return {
    symbolId: symbolConfig.id,
    strike: numStrike,
    optionType: type,
    contractName: optMeta?.contractName || `${symbolConfig.id} ${numStrike} ${type}`,
    currencySymbol: symbolConfig.currencySymbol,
    source,
    meta: optMeta || {
      ltp: liveLtp,
      open: liveLtp,
      high: liveLtp,
      low: liveLtp,
      close: liveLtp,
      dayChange: 0,
      dayChangePerc: 0,
      oi: 0,
      volume: 0,
    },
    candles: rawCandles,
    indicators,
  };
}

module.exports = { getOptionContractChart };
