function calcEMA(values, period) {
  if (!values || values.length === 0) return [];
  const k = 2 / (period + 1);
  const ema = [];
  let prev = values[0];
  ema.push(prev);
  for (let i = 1; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    ema.push(Number(prev.toFixed(2)));
  }
  return ema;
}

function calcRSI(closes, period = 14) {
  if (!closes || closes.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

function calcMACD(closes) {
  if (!closes || closes.length < 26) {
    return { macd: 0, signal: 0, histogram: 0 };
  }
  const ema12 = calcEMA(closes, 12);
  const ema26 = calcEMA(closes, 26);
  const macdLine = ema12.map((v, i) => Number((v - ema26[i]).toFixed(2)));
  const signalLine = calcEMA(macdLine, 9);
  const lastIdx = macdLine.length - 1;
  const macd = macdLine[lastIdx];
  const signal = signalLine[lastIdx];
  return {
    macd,
    signal,
    histogram: Number((macd - signal).toFixed(2)),
  };
}

function calcVWAPSeries(candles) {
  if (!candles || candles.length === 0) return [];
  const series = [];
  let cumPV = 0;
  let cumVol = 0;
  let lastDay = null;

  for (const c of candles) {
    // Reset VWAP at the start of each IST trading day (intraday VWAP)
    const istDay = new Date(c.time * 1000).toLocaleDateString('en-CA', {
      timeZone: 'Asia/Kolkata',
    });
    if (istDay !== lastDay) {
      cumPV = 0;
      cumVol = 0;
      lastDay = istDay;
    }
    const typical = (c.high + c.low + c.close) / 3;
    const vol = c.volume > 0 ? c.volume : 1000;
    cumPV += typical * vol;
    cumVol += vol;
    series.push(Number((cumVol > 0 ? cumPV / cumVol : c.close).toFixed(2)));
  }
  return series;
}

function calcADX(candles, period = 14) {
  if (!candles || candles.length < period * 2 + 2) return 20;
  const trs = [];
  const plusDMs = [];
  const minusDMs = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    const ph = candles[i - 1].high;
    const pl = candles[i - 1].low;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    const up = h - ph;
    const down = pl - l;
    plusDMs.push(up > down && up > 0 ? up : 0);
    minusDMs.push(down > up && down > 0 ? down : 0);
  }
  let tr14 = trs.slice(0, period).reduce((a, b) => a + b, 0);
  let pdm14 = plusDMs.slice(0, period).reduce((a, b) => a + b, 0);
  let mdm14 = minusDMs.slice(0, period).reduce((a, b) => a + b, 0);
  const dxs = [];
  for (let i = period; i < trs.length; i++) {
    tr14 = tr14 - tr14 / period + trs[i];
    pdm14 = pdm14 - pdm14 / period + plusDMs[i];
    mdm14 = mdm14 - mdm14 / period + minusDMs[i];
    const pdi = tr14 > 0 ? (pdm14 / tr14) * 100 : 0;
    const ndi = tr14 > 0 ? (mdm14 / tr14) * 100 : 0;
    const sum = pdi + ndi;
    dxs.push(sum > 0 ? (Math.abs(pdi - ndi) / sum) * 100 : 0);
  }
  const recent = dxs.slice(-period);
  if (recent.length === 0) return 20;
  return Number((recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(1));
}

function findCrossovers(candles, ema9Series, ema21Series) {
  const markers = [];
  for (let i = 1; i < candles.length; i++) {
    const prevDiff = ema9Series[i - 1] - ema21Series[i - 1];
    const currDiff = ema9Series[i] - ema21Series[i];
    if (prevDiff <= 0 && currDiff > 0) {
      markers.push({
        time: candles[i].time,
        position: 'belowBar',
        color: '#10b981',
        shape: 'arrowUp',
        text: 'CALL',
      });
    } else if (prevDiff >= 0 && currDiff < 0) {
      markers.push({
        time: candles[i].time,
        position: 'aboveBar',
        color: '#ef4444',
        shape: 'arrowDown',
        text: 'PUT',
      });
    }
  }
  return markers.slice(-8);
}

function analyzePriceAction(candles, ema9Series, support, resistance) {
  if (!candles || candles.length < 5) {
    return {
      bullishCandle: false,
      bearishCandle: false,
      ema9SlopeUp: false,
      ema9SlopeDown: false,
      nearResistance: false,
      nearSupport: false,
      summary: 'Insufficient candles',
    };
  }
  // Use last completed candle (-2) and current forming candle (-1)
  const prev = candles[candles.length - 3];
  const lastClosed = candles[candles.length - 2];
  const curr = candles[candles.length - 1];

  const range = Math.max(0.01, lastClosed.high - lastClosed.low);
  const body = Math.abs(lastClosed.close - lastClosed.open);
  const upperWick = lastClosed.high - Math.max(lastClosed.open, lastClosed.close);
  const lowerWick = Math.min(lastClosed.open, lastClosed.close) - lastClosed.low;

  const isGreen = lastClosed.close > lastClosed.open && curr.close >= lastClosed.open;
  const isRed = lastClosed.close < lastClosed.open && curr.close <= lastClosed.open;
  const noHeavyUpperRejection = upperWick <= range * 0.45 && body >= range * 0.25;
  const noHeavyLowerRejection = lowerWick <= range * 0.45 && body >= range * 0.25;

  const higherLows = lastClosed.low >= prev.low;
  const lowerHighs = lastClosed.high <= prev.high;

  const emaLen = ema9Series.length;
  const ema9SlopeUp = emaLen >= 4 ? ema9Series[emaLen - 1] > ema9Series[emaLen - 4] : false;
  const ema9SlopeDown = emaLen >= 4 ? ema9Series[emaLen - 1] < ema9Series[emaLen - 4] : false;

  const totalRange = Math.max(1, resistance - support);
  const nearResistance = (resistance - curr.close) / totalRange < 0.15;
  const nearSupport = (curr.close - support) / totalRange < 0.15;

  const bullishCandle = isGreen && noHeavyUpperRejection && higherLows && ema9SlopeUp;
  const bearishCandle = isRed && noHeavyLowerRejection && lowerHighs && ema9SlopeDown;

  let summary = 'Chart candles mixed/indecisive';
  if (bullishCandle) summary = 'Strong Green candle + Higher Low + EMA9 sloping UP';
  else if (bearishCandle) summary = 'Strong Red candle + Lower High + EMA9 sloping DOWN';

  return {
    bullishCandle,
    bearishCandle,
    lastClosedGreen: lastClosed.close > lastClosed.open,
    lastClosedRed: lastClosed.close < lastClosed.open,
    ema9SlopeUp,
    ema9SlopeDown,
    nearResistance,
    nearSupport,
    summary,
  };
}

function analyzeProMethods(candles) {
  if (!candles || candles.length < 30) {
    return {
      dowTrend: 'SIDEWAYS',
      fib382: 0,
      fib500: 0,
      fib618: 0,
      fibZone: 'NEUTRAL',
      wavePhase: 'CORRECTIVE (WAIT)',
      volumeBreakout: false,
      swingHigh: 0,
      swingLow: 0,
    };
  }

  const window = candles.slice(-60);
  const curr = candles[candles.length - 1];
  const swingHigh = Number(Math.max(...window.map((c) => c.high)).toFixed(2));
  const swingLow = Number(Math.min(...window.map((c) => c.low)).toFixed(2));
  const diff = Math.max(1, swingHigh - swingLow);

  // Dow Theory: Compare first half vs second half swing highs/lows
  const half1 = window.slice(0, 30);
  const half2 = window.slice(30);
  const h1High = Math.max(...half1.map((c) => c.high));
  const h1Low = Math.min(...half1.map((c) => c.low));
  const h2High = Math.max(...half2.map((c) => c.high));
  const h2Low = Math.min(...half2.map((c) => c.low));

  let dowTrend = 'SIDEWAYS';
  if (h2High > h1High && h2Low > h1Low) dowTrend = 'UPTREND (HH+HL)';
  else if (h2High < h1High && h2Low < h1Low) dowTrend = 'DOWNTREND (LH+LL)';

  // Gautam Shah Fibonacci Retracements (38.2%, 50%, 61.8%)
  const isUpStructure = dowTrend === 'UPTREND (HH+HL)' || curr.close >= (swingHigh + swingLow) / 2;
  const fib382 = Number((isUpStructure ? swingHigh - diff * 0.382 : swingLow + diff * 0.382).toFixed(2));
  const fib500 = Number((swingHigh - diff * 0.5).toFixed(2));
  const fib618 = Number((isUpStructure ? swingHigh - diff * 0.618 : swingLow + diff * 0.618).toFixed(2));

  let fibZone = 'NEUTRAL';
  const lowBand = Math.min(fib382, fib618);
  const highBand = Math.max(fib382, fib618);
  if (curr.close >= lowBand && curr.close <= highBand) {
    fibZone = isUpStructure ? 'GOLDEN PULLBACK (CALL ZONE)' : 'GOLDEN BOUNCE (PUT ZONE)';
  }

  // Rohit Srivastava Elliott Wave Approximation (Impulse vs Corrective)
  const last10 = candles.slice(-10);
  const netMove = Math.abs(last10[last10.length - 1].close - last10[0].open);
  const totalPath = last10.reduce((s, c) => s + Math.abs(c.close - c.open), 0) || 1;
  const efficiency = netMove / totalPath; // > 0.45 = clean impulse wave; < 0.3 = choppy corrective wave
  let wavePhase = 'CORRECTIVE / CHOPPY';
  if (efficiency >= 0.45) {
    wavePhase =
      last10[last10.length - 1].close > last10[0].open
        ? 'IMPULSE UP (Wave 3/5)'
        : 'IMPULSE DOWN (Wave 3/C)';
  }

  // Ashwani Gujral / Sandeep Wagle Volume Momentum Breakout
  const vols = candles.slice(-21, -1).map((c) => c.volume || 0).filter((v) => v > 0);
  const avgVol = vols.length > 0 ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
  const lastClosed = candles[candles.length - 2];
  const volumeBreakout = avgVol > 0 && (lastClosed.volume || 0) > avgVol * 1.25;

  return {
    dowTrend,
    fib382,
    fib500,
    fib618,
    fibZone,
    wavePhase,
    efficiency: Number(efficiency.toFixed(2)),
    volumeBreakout,
    swingHigh,
    swingLow,
  };
}

function calcATR(candles, period = 14) {
  if (!candles || candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  const recent = trs.slice(-period);
  if (recent.length === 0) return 0;
  return Number((recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(2));
}

// Wyckoff / David Weis: Springs & Upthrusts (False Breakdown / False Breakout Traps)
function calcWyckoffTraps(candles) {
  if (!candles || candles.length < 20) return { spring: false, upthrust: false };
  const w = candles.slice(-24, -1);
  const prior = w.slice(0, -2);
  const prev = w[w.length - 2];
  const last = w[w.length - 1];
  const priorLow = Math.min(...prior.map((c) => c.low));
  const priorHigh = Math.max(...prior.map((c) => c.high));
  const spring =
    (last.low < priorLow && last.close > priorLow) ||
    (prev.low < priorLow && last.close > priorLow && last.close > last.open);
  const upthrust =
    (last.high > priorHigh && last.close < priorHigh) ||
    (prev.high > priorHigh && last.close < priorHigh && last.close < last.open);
  return { spring, upthrust };
}

// Al Brooks Signal Bar Quality + Adam Grimes EMA21 Over-Extension Guard
function calcEntryQuality(candles, ema21Series, atr) {
  if (!candles || candles.length < 5) {
    return { bullishSignalBar: true, bearishSignalBar: true, isDoji: false, overextendedFromEma: false };
  }
  const lastClosed = candles[candles.length - 2];
  const rng = Math.max(0.01, lastClosed.high - lastClosed.low);
  const closePos = (lastClosed.close - lastClosed.low) / rng;
  const bodyRatio = Math.abs(lastClosed.close - lastClosed.open) / rng;
  const isDoji = bodyRatio < 0.25;
  const bullishSignalBar = !isDoji && closePos >= 0.65 && lastClosed.close > lastClosed.open;
  const bearishSignalBar = !isDoji && closePos <= 0.35 && lastClosed.close < lastClosed.open;

  const ema21 = ema21Series?.[ema21Series.length - 1] || lastClosed.close;
  const dist21 = Math.abs(candles[candles.length - 1].close - ema21);
  const overextendedFromEma = atr > 0 && dist21 > atr * 1.55;

  return {
    bullishSignalBar,
    bearishSignalBar,
    isDoji,
    closePos: Number(closePos.toFixed(2)),
    overextendedFromEma,
  };
}

// Order Flow: Intraday Volume Profile (POC, VAH, VAL)
function calcVolumeProfile(candles) {
  if (!candles || candles.length < 10) return { poc: 0, vah: 0, val: 0, zone: 'IN_VALUE' };
  const w = candles.slice(-60);
  const minLow = Math.min(...w.map((c) => c.low));
  const maxHigh = Math.max(...w.map((c) => c.high));
  const range = maxHigh - minLow;
  if (range <= 0) {
    const p = Number(w[w.length - 1].close.toFixed(2));
    return { poc: p, vah: p, val: p, zone: 'AT_POC' };
  }
  const bins = 20;
  const step = range / bins;
  const volByBin = new Array(bins).fill(0);
  let totalVol = 0;
  for (const c of w) {
    const typical = (c.high + c.low + c.close) / 3;
    const v = c.volume > 0 ? c.volume : 1000;
    const idx = Math.min(bins - 1, Math.max(0, Math.floor((typical - minLow) / step)));
    volByBin[idx] += v;
    totalVol += v;
  }
  let pocIdx = 0;
  for (let i = 1; i < bins; i++) {
    if (volByBin[i] > volByBin[pocIdx]) pocIdx = i;
  }
  let vaVol = volByBin[pocIdx];
  let lowIdx = pocIdx;
  let highIdx = pocIdx;
  while (vaVol < totalVol * 0.7 && (lowIdx > 0 || highIdx < bins - 1)) {
    const downVol = lowIdx > 0 ? volByBin[lowIdx - 1] : -1;
    const upVol = highIdx < bins - 1 ? volByBin[highIdx + 1] : -1;
    if (upVol >= downVol && highIdx < bins - 1) vaVol += volByBin[++highIdx];
    else if (lowIdx > 0) vaVol += volByBin[--lowIdx];
    else break;
  }
  const poc = Number((minLow + (pocIdx + 0.5) * step).toFixed(2));
  const val = Number((minLow + lowIdx * step).toFixed(2));
  const vah = Number((minLow + (highIdx + 1) * step).toFixed(2));
  const lastClose = w[w.length - 1].close;
  let zone = 'IN_VALUE';
  if (Math.abs(lastClose - poc) <= step * 0.6) zone = 'AT_POC';
  else if (lastClose > vah) zone = 'ABOVE_VAH';
  else if (lastClose < val) zone = 'BELOW_VAL';
  return { poc, vah, val, zone };
}

// Order Flow: Buying/Selling Delta & Price/Delta Divergence
function calcOrderFlowDelta(candles) {
  if (!candles || candles.length < 12) {
    return { lastDelta: 0, cumDelta: 0, deltaTrend: 'NEUTRAL', deltaDivergence: 'NONE' };
  }
  const w = candles.slice(-16, -1);
  const deltas = w.map((c) => {
    const rng = Math.max(0.01, c.high - c.low);
    return (((c.close - c.low) - (c.high - c.close)) / rng) * (c.volume > 0 ? c.volume : 1000);
  });
  const lastDelta = Math.round(deltas[deltas.length - 1]);
  const cumDelta = Math.round(deltas.reduce((a, b) => a + b, 0));
  const firstHalf = deltas.slice(0, 7).reduce((a, b) => a + b, 0);
  const secondHalf = deltas.slice(7).reduce((a, b) => a + b, 0);
  const deltaTrend =
    secondHalf > 0 && secondHalf > firstHalf
      ? 'BULLISH'
      : secondHalf < 0 && secondHalf < firstHalf
      ? 'BEARISH'
      : 'NEUTRAL';
  const priceFirst = w[Math.min(6, w.length - 1)].close;
  const priceLast = w[w.length - 1].close;
  let deltaDivergence = 'NONE';
  if (priceLast < priceFirst && secondHalf > firstHalf && secondHalf > 0) deltaDivergence = 'BULLISH_DIVERGENCE';
  else if (priceLast > priceFirst && secondHalf < firstHalf && secondHalf < 0) deltaDivergence = 'BEARISH_DIVERGENCE';
  return { lastDelta, cumDelta, deltaTrend, deltaDivergence };
}

// IST Market Time-of-Day Session Engine: which patterns work best at which time
function getMarketSessionWindow() {
  const istParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
  const [hh, mm] = istParts.split(':').map(Number);
  const mins = hh * 60 + mm;

  if (mins >= 9 * 60 + 15 && mins < 10 * 60 + 30) {
    return {
      id: 'OPENING_MOMENTUM',
      label: '9:15–10:30 AM (Opening Momentum)',
      bestPatterns: ['OPENING RANGE BREAKOUT', 'BULL FLAG', 'BEAR FLAG', 'PENNANT', 'WYCKOFF SPRING/UPTHRUST'],
      advice: 'Morning Volatility: ORB, Bull/Bear Flags, Pennants aur Opening Traps sabse fast kaam karte hain.',
    };
  }
  if (mins >= 10 * 60 + 30 && mins < 13 * 60 + 15) {
    return {
      id: 'MIDDAY_CONSOLIDATION',
      label: '10:30 AM–1:15 PM (Mid-Day Structure)',
      bestPatterns: ['DOUBLE BOTTOM (W)', 'DOUBLE TOP (M)', 'TRIPLE', 'HEAD & SHOULDERS', 'TRIANGLE', 'WEDGE', 'CUP & HANDLE', 'RECTANGLE'],
      advice: 'Mid-Day Base: W/M, Triangles, Wedges, H&S aur Cup & Handle +40% volume ke saath best hain.',
    };
  }
  if (mins >= 13 * 60 + 15 && mins <= 15 * 60 + 30) {
    return {
      id: 'AFTERNOON_TREND',
      label: '1:15–3:30 PM (Afternoon Trend)',
      bestPatterns: ['HIGH & TIGHT FLAG', 'MEASURED MOVE', 'BULL FLAG', 'BEAR FLAG', 'PENNANT', 'ROUNDING', 'TRIANGLE'],
      advice: 'Afternoon Institutional Move: High & Tight Flags, Measured Moves, Rounding & Trend Continuation best hain.',
    };
  }
  return {
    id: 'AFTER_HOURS',
    label: 'Market Closed / Pre-Open',
    bestPatterns: ['DOUBLE BOTTOM (W)', 'DOUBLE TOP (M)', 'HEAD & SHOULDERS', 'TRIANGLE', 'CUP & HANDLE'],
    advice: 'Next session ke liye Structure & Reversal patterns monitor karein.',
  };
}

function getSessionFit(patternName, session) {
  if (!session?.bestPatterns) return 'GOOD';
  const upper = String(patternName || '').toUpperCase();
  if (upper.includes('BROADENING')) return 'CAUTION';
  const matched = session.bestPatterns.some((bp) => upper.includes(bp));
  return matched ? 'OPTIMAL' : 'GOOD';
}

function detectChartPatterns(candles, atr = 0, session = null) {
  if (!candles || candles.length < 36) {
    return { pattern: 'CONSOLIDATION', bias: 'NEUTRAL', sessionFit: 'GOOD', detail: 'No clear classic pattern yet' };
  }

  const w = candles.slice(-40);
  const curr = w[w.length - 1];
  const prev = w[w.length - 2];

  // Split into 3 segments to find Reversal, Continuation & Bilateral patterns
  const s1 = w.slice(0, 14);
  const s2 = w.slice(14, 28);
  const s3 = w.slice(28);

  const l1 = Math.min(...s1.map((c) => c.low));
  const l2 = Math.min(...s2.map((c) => c.low));
  const l3 = Math.min(...s3.map((c) => c.low));
  const h1 = Math.max(...s1.map((c) => c.high));
  const h2 = Math.max(...s2.map((c) => c.high));
  const h3 = Math.max(...s3.map((c) => c.high));

  const vols = w.slice(0, -1).map((c) => c.volume || 0).filter((v) => v > 0);
  const avgVol = vols.length > 0 ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
  const volConfirm = avgVol > 0 && (prev.volume || 0) >= avgVol * 1.4;
  const lowVolumeTrap = avgVol > 0 && (prev.volume || 0) < avgVol * 0.85;

  const cupVols = s1.concat(s2).map((c) => c.volume || 0).filter((v) => v > 0);
  const handleVols = s3.slice(0, -1).map((c) => c.volume || 0).filter((v) => v > 0);
  const cupAvgVol = cupVols.length > 0 ? cupVols.reduce((a, b) => a + b, 0) / cupVols.length : 0;
  const handleAvgVol = handleVols.length > 0 ? handleVols.reduce((a, b) => a + b, 0) / handleVols.length : 0;
  const handleVolDryUp = cupAvgVol === 0 || handleAvgVol <= cupAvgVol * 1.05;

  const makeResult = (obj) => ({
    ...obj,
    sessionFit: getSessionFit(obj.pattern, session),
  });

  // 0. Opening Range Breakout (ORB — especially optimal in 9:15–10:30 AM IST)
  if (session?.id === 'OPENING_MOMENTUM') {
    const orbBars = candles.slice(-12, -3);
    if (orbBars.length >= 3) {
      const orbHigh = Math.max(...orbBars.map((c) => c.high));
      const orbLow = Math.min(...orbBars.map((c) => c.low));
      if (curr.close > orbHigh && !lowVolumeTrap) {
        return makeResult({
          pattern: 'OPENING RANGE BREAKOUT (BULL)',
          bias: 'BULLISH',
          lowVolumeTrap: false,
          measuredTarget: Number((orbHigh + (orbHigh - orbLow)).toFixed(2)),
          detail: `Morning ORB High (${orbHigh.toFixed(2)}) breakout — Opening Momentum optimal!`,
        });
      }
      if (curr.close < orbLow && !lowVolumeTrap) {
        return makeResult({
          pattern: 'OPENING RANGE BREAKOUT (BEAR)',
          bias: 'BEARISH',
          lowVolumeTrap: false,
          measuredTarget: Number((orbLow - (orbHigh - orbLow)).toFixed(2)),
          detail: `Morning ORB Low (${orbLow.toFixed(2)}) breakdown — Opening Momentum optimal!`,
        });
      }
    }
  }

  // 1. William O'Neil Cup & Handle
  const cupLeftPeak = h1;
  const cupBottom = l2;
  const cupDepthPct = (cupLeftPeak - cupBottom) / Math.max(1, cupLeftPeak);
  const handleLow = Math.min(...s3.slice(0, -1).map((c) => c.low));
  const handlePivot = Math.max(...s3.slice(0, -1).map((c) => c.high));
  const handleInUpperHalf = handleLow >= (cupLeftPeak + cupBottom) / 2;
  if (cupDepthPct >= 0.004 && handleInUpperHalf && handleVolDryUp && curr.close > handlePivot && volConfirm) {
    return makeResult({
      pattern: 'CUP & HANDLE (O\'NEIL)',
      bias: 'BULLISH',
      lowVolumeTrap: false,
      measuredTarget: Number((handlePivot + (cupLeftPeak - cupBottom)).toFixed(2)),
      detail: `O'Neil Cup & Handle Pivot (${handlePivot.toFixed(2)}) breakout on +40% Vol!`,
    });
  }

  // 2. High & Tight Flag (Bulkowski #1)
  const poleGain = h2 - l1;
  const flagTop = Math.max(...s3.slice(0, -1).map((c) => c.high));
  const flagBot = Math.min(...s3.slice(0, -1).map((c) => c.low));
  const flagRange = flagTop - flagBot;
  if (atr > 0 && poleGain >= atr * 2.2 && flagRange < poleGain * 0.45 && curr.close > flagTop) {
    return makeResult({
      pattern: 'HIGH & TIGHT FLAG',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
      lowVolumeTrap,
      measuredTarget: Number((flagTop + poleGain * 0.8).toFixed(2)),
      detail: `High & Tight Flag breakout (${flagTop.toFixed(2)})`,
    });
  }

  // 3. Measured Move Up & Down
  const legAUp = h1 - l1;
  const legBRetraceUp = (h1 - l2) / Math.max(1, legAUp);
  if (h1 > l1 && legBRetraceUp >= 0.35 && legBRetraceUp <= 0.65 && curr.close > h2 && !lowVolumeTrap) {
    return makeResult({
      pattern: 'MEASURED MOVE UP',
      bias: 'BULLISH',
      lowVolumeTrap: false,
      measuredTarget: Number((l2 + legAUp).toFixed(2)),
      detail: `Measured Move Up (Leg B ${(legBRetraceUp * 100).toFixed(0)}% retrace) -> Target ${(l2 + legAUp).toFixed(2)}`,
    });
  }
  const legBRetraceDown = (h2 - l1) / Math.max(1, legAUp);
  if (h1 > l1 && legBRetraceDown >= 0.35 && legBRetraceDown <= 0.65 && curr.close < l2 && !lowVolumeTrap) {
    return makeResult({
      pattern: 'MEASURED MOVE DOWN',
      bias: 'BEARISH',
      lowVolumeTrap: false,
      measuredTarget: Number((h2 - legAUp).toFixed(2)),
      detail: `Measured Move Down (Leg B ${(legBRetraceDown * 100).toFixed(0)}% bounce) -> Target ${(h2 - legAUp).toFixed(2)}`,
    });
  }

  // 4. Head & Shoulders Top & Inverse H&S Bottom
  const shouldersHighClose = Math.abs(h1 - h3) / Math.max(1, h1) < 0.003;
  const hsNecklineSupport = Math.min(l1, l2);
  if (h2 > h1 && h2 > h3 && shouldersHighClose && curr.close < hsNecklineSupport) {
    return makeResult({
      pattern: 'HEAD & SHOULDERS TOP',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BEARISH',
      lowVolumeTrap,
      measuredTarget: Number((hsNecklineSupport - (h2 - hsNecklineSupport)).toFixed(2)),
      detail: `H&S Top Neckline (${hsNecklineSupport.toFixed(2)}) breakdown`,
    });
  }
  const shouldersLowClose = Math.abs(l1 - l3) / Math.max(1, l1) < 0.003;
  const invHsNecklineRes = Math.max(h1, h2);
  if (l2 < l1 && l2 < l3 && shouldersLowClose && curr.close > invHsNecklineRes) {
    return makeResult({
      pattern: 'INV. HEAD & SHOULDERS',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
      lowVolumeTrap,
      measuredTarget: Number((invHsNecklineRes + (invHsNecklineRes - l2)).toFixed(2)),
      detail: `Inverse H&S Neckline (${invHsNecklineRes.toFixed(2)}) breakout`,
    });
  }

  // 5. Triple Bottom / Triple Top & Double Bottom (W) / Double Top (M)
  const tripleLowsClose = Math.abs(l1 - l2) / Math.max(1, l1) < 0.0025 && Math.abs(l2 - l3) / Math.max(1, l2) < 0.0025;
  const tripleRes = Math.max(h1, h2);
  if (tripleLowsClose && curr.close > tripleRes * 0.999) {
    return makeResult({
      pattern: 'TRIPLE BOTTOM',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
      lowVolumeTrap,
      measuredTarget: Number((tripleRes + (tripleRes - Math.min(l1, l2, l3))).toFixed(2)),
      detail: `Triple Bottom Neckline (${tripleRes.toFixed(2)}) breakout`,
    });
  }
  const tripleHighsClose = Math.abs(h1 - h2) / Math.max(1, h1) < 0.0025 && Math.abs(h2 - h3) / Math.max(1, h2) < 0.0025;
  const tripleSup = Math.min(l1, l2);
  if (tripleHighsClose && curr.close < tripleSup * 1.001) {
    return makeResult({
      pattern: 'TRIPLE TOP',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BEARISH',
      lowVolumeTrap,
      measuredTarget: Number((tripleSup - (Math.max(h1, h2, h3) - tripleSup)).toFixed(2)),
      detail: `Triple Top Neckline (${tripleSup.toFixed(2)}) breakdown`,
    });
  }

  const lowsClose = Math.abs(l1 - l2) / Math.max(1, l1) < 0.0022;
  if (lowsClose && h2 > l1 && curr.close > h2 * 0.999) {
    return makeResult({
      pattern: 'DOUBLE BOTTOM (W)',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
      lowVolumeTrap,
      measuredTarget: Number((h2 + (h2 - Math.min(l1, l2))).toFixed(2)),
      detail: `W-Pattern Neckline (${h2.toFixed(2)}) breakout${lowVolumeTrap ? ' (Low Vol Trap Warning!)' : volConfirm ? ' + Vol Surge' : ''}`,
    });
  }
  const highsClose = Math.abs(h1 - h2) / Math.max(1, h1) < 0.0022;
  if (highsClose && l2 < h1 && curr.close < l2 * 1.001) {
    return makeResult({
      pattern: 'DOUBLE TOP (M)',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BEARISH',
      lowVolumeTrap,
      measuredTarget: Number((l2 - (Math.max(h1, h2) - l2)).toFixed(2)),
      detail: `M-Pattern Neckline (${l2.toFixed(2)}) breakdown${lowVolumeTrap ? ' (Low Vol Trap Warning!)' : volConfirm ? ' + Vol Surge' : ''}`,
    });
  }

  // 6. Triangles (Ascending, Descending, Symmetrical) & Wedges (Falling, Rising)
  const flatTop = Math.abs(h1 - h2) / Math.max(1, h1) < 0.0025;
  const flatBottom = Math.abs(l1 - l2) / Math.max(1, l1) < 0.0025;
  const risingBottoms = l2 > l1 && l3 >= l2 * 0.999;
  const fallingTops = h2 < h1 && h3 <= h2 * 1.001;
  const risingTops = h2 > h1 && h3 > h2;
  const fallingBottoms = l2 < l1 && l3 < l2;

  if (flatTop && risingBottoms && curr.close >= h2 * 0.998) {
    return makeResult({
      pattern: 'ASCENDING TRIANGLE / BASE',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
      lowVolumeTrap,
      measuredTarget: Number((h2 + (h2 - l1) * 0.75).toFixed(2)),
      detail: `Rising Lows + Flat Resistance (${h2.toFixed(2)})${lowVolumeTrap ? ' (Low Vol Warning!)' : ' breakout!'}`,
    });
  }
  if (flatBottom && fallingTops && curr.close <= l2 * 1.002) {
    return makeResult({
      pattern: 'DESCENDING TRIANGLE',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BEARISH',
      lowVolumeTrap,
      measuredTarget: Number((l2 - (h1 - l2) * 0.75).toFixed(2)),
      detail: `Falling Highs + Flat Support (${l2.toFixed(2)}) breakdown${lowVolumeTrap ? ' (Low Vol Warning!)' : ''}`,
    });
  }
  if (fallingTops && risingBottoms && !flatTop && !flatBottom) {
    if (curr.close > flagTop) {
      return makeResult({
        pattern: 'SYMMETRICAL TRIANGLE (BULL)',
        bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
        lowVolumeTrap,
        measuredTarget: Number((flagTop + (h1 - l1) * 0.7).toFixed(2)),
        detail: `Symmetrical Triangle upward breakout above ${flagTop.toFixed(2)}`,
      });
    }
    if (curr.close < flagBot) {
      return makeResult({
        pattern: 'SYMMETRICAL TRIANGLE (BEAR)',
        bias: lowVolumeTrap ? 'NEUTRAL' : 'BEARISH',
        lowVolumeTrap,
        measuredTarget: Number((flagBot - (h1 - l1) * 0.7).toFixed(2)),
        detail: `Symmetrical Triangle downward breakdown below ${flagBot.toFixed(2)}`,
      });
    }
  }
  if (fallingTops && fallingBottoms && (h3 - l3) < (h1 - l1) * 0.75 && curr.close > flagTop) {
    return makeResult({
      pattern: 'FALLING WEDGE (BULLISH)',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
      lowVolumeTrap,
      measuredTarget: Number(h1.toFixed(2)),
      detail: `Falling Wedge upward breakout (${flagTop.toFixed(2)}) -> Target ${h1.toFixed(2)}`,
    });
  }
  if (risingTops && risingBottoms && (h3 - l3) < (h1 - l1) * 0.75 && curr.close < flagBot) {
    return makeResult({
      pattern: 'RISING WEDGE (BEARISH)',
      bias: lowVolumeTrap ? 'NEUTRAL' : 'BEARISH',
      lowVolumeTrap,
      measuredTarget: Number(l1.toFixed(2)),
      detail: `Rising Wedge downward breakdown (${flagBot.toFixed(2)}) -> Target ${l1.toFixed(2)}`,
    });
  }

  // 7. Pennants, Flags, Rectangles & Rounding Bottom/Top
  const rangeS1 = h1 - l1;
  if (flagRange < rangeS1 * 0.45 && fallingTops && risingBottoms) {
    if (curr.close > flagTop) {
      return makeResult({
        pattern: 'BULL PENNANT BREAKOUT',
        bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
        lowVolumeTrap,
        measuredTarget: Number((flagTop + rangeS1 * 0.8).toFixed(2)),
        detail: `Tight Bull Pennant breakout above ${flagTop.toFixed(2)}`,
      });
    }
    if (curr.close < flagBot) {
      return makeResult({
        pattern: 'BEAR PENNANT BREAKDOWN',
        bias: lowVolumeTrap ? 'NEUTRAL' : 'BEARISH',
        lowVolumeTrap,
        measuredTarget: Number((flagBot - rangeS1 * 0.8).toFixed(2)),
        detail: `Tight Bear Pennant breakdown below ${flagBot.toFixed(2)}`,
      });
    }
  }
  if (flagRange < rangeS1 * 0.6) {
    if (curr.close > flagTop && h2 > h1) {
      return makeResult({
        pattern: 'BULL FLAG BREAKOUT',
        bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
        lowVolumeTrap,
        detail: `Bull Flag breakout${lowVolumeTrap ? ' (Low Vol Warning)' : volConfirm ? ' on +40% Volume' : ''}`,
      });
    }
    if (curr.close < flagBot && l2 < l1) {
      return makeResult({
        pattern: 'BEAR FLAG BREAKDOWN',
        bias: lowVolumeTrap ? 'NEUTRAL' : 'BEARISH',
        lowVolumeTrap,
        detail: `Bear Flag breakdown${lowVolumeTrap ? ' (Low Vol Warning)' : volConfirm ? ' on Volume' : ''}`,
      });
    }
  }
  if (flatTop && flatBottom) {
    const rectTop = Math.max(h1, h2);
    const rectBot = Math.min(l1, l2);
    if (curr.close > rectTop) {
      return makeResult({
        pattern: 'RECTANGLE BREAKOUT (BULL)',
        bias: lowVolumeTrap ? 'NEUTRAL' : 'BULLISH',
        lowVolumeTrap,
        measuredTarget: Number((rectTop + (rectTop - rectBot)).toFixed(2)),
        detail: `Rectangle Box (${rectBot.toFixed(2)}–${rectTop.toFixed(2)}) upward breakout`,
      });
    }
    if (curr.close < rectBot) {
      return makeResult({
        pattern: 'RECTANGLE BREAKDOWN (BEAR)',
        bias: lowVolumeTrap ? 'NEUTRAL' : 'BEARISH',
        lowVolumeTrap,
        measuredTarget: Number((rectBot - (rectTop - rectBot)).toFixed(2)),
        detail: `Rectangle Box (${rectBot.toFixed(2)}–${rectTop.toFixed(2)}) downward breakdown`,
      });
    }
  }

  // Rounding Bottom (Saucer) / Rounding Top
  if (l2 < l1 && l2 < l3 && curr.close > h1 && !lowVolumeTrap) {
    return makeResult({
      pattern: 'ROUNDING BOTTOM (SAUCER)',
      bias: 'BULLISH',
      lowVolumeTrap: false,
      measuredTarget: Number((h1 + (h1 - l2) * 0.8).toFixed(2)),
      detail: `Gradual Rounding Bottom (Saucer) breakout above ${h1.toFixed(2)}`,
    });
  }
  if (h2 > h1 && h2 > h3 && curr.close < l1 && !lowVolumeTrap) {
    return makeResult({
      pattern: 'ROUNDING TOP',
      bias: 'BEARISH',
      lowVolumeTrap: false,
      measuredTarget: Number((l1 - (h2 - l1) * 0.8).toFixed(2)),
      detail: `Rounding Top distribution breakdown below ${l1.toFixed(2)}`,
    });
  }

  // Broadening / Megaphone (high volatility warning)
  if (risingTops && fallingBottoms && (h3 - l3) > (h1 - l1) * 1.25) {
    return makeResult({
      pattern: 'BROADENING / MEGAPHONE',
      bias: 'NEUTRAL',
      lowVolumeTrap: false,
      detail: `Expanding Megaphone (${l3.toFixed(2)}–${h3.toFixed(2)}) — High volatility, false breakouts common!`,
    });
  }

  return makeResult({
    pattern: 'RANGE / BASE BUILDING',
    bias: 'NEUTRAL',
    lowVolumeTrap: false,
    detail: `Base (${Math.min(l2, l3).toFixed(2)} – ${Math.max(h2, h3).toFixed(2)}) — Breakout ka wait karein`,
  });
}

function analyzeIndicators(candles) {
  if (!candles || candles.length < 5) {
    return {
      ema9: 0,
      ema21: 0,
      ema9Series: [],
      ema21Series: [],
      vwapSeries: [],
      markers: [],
      rsi: 50,
      adx: 20,
      macd: { macd: 0, signal: 0, histogram: 0 },
      vwap: 0,
      support: 0,
      resistance: 0,
      trend: 'NEUTRAL',
    };
  }

  const closes = candles.map((c) => c.close);
  const ema9Series = calcEMA(closes, 9);
  const ema21Series = calcEMA(closes, 21);
  const vwapSeries = calcVWAPSeries(candles);
  const markers = findCrossovers(candles, ema9Series, ema21Series);

  const ema9 = ema9Series[ema9Series.length - 1];
  const ema21 = ema21Series[ema21Series.length - 1];
  const vwap = vwapSeries[vwapSeries.length - 1];
  const rsi = calcRSI(closes, 14);
  const adx = calcADX(candles, 14);
  const macd = calcMACD(closes);

  const recent = candles.slice(-24);
  const support = Number(Math.min(...recent.map((c) => c.low)).toFixed(2));
  const resistance = Number(Math.max(...recent.map((c) => c.high)).toFixed(2));
  const atr = calcATR(candles, 14);
  const wyckoffTraps = calcWyckoffTraps(candles);
  const entryQuality = calcEntryQuality(candles, ema21Series, atr);
  const volumeProfile = calcVolumeProfile(candles);
  const orderFlow = calcOrderFlowDelta(candles);
  const sessionWindow = getMarketSessionWindow();
  const priceAction = analyzePriceAction(candles, ema9Series, support, resistance);
  const proMethods = analyzeProMethods(candles);
  const chartPattern = detectChartPatterns(candles, atr, sessionWindow);

  let trend = 'NEUTRAL';
  if (ema9 > ema21 && closes[closes.length - 1] > vwap) trend = 'BULLISH';
  else if (ema9 < ema21 && closes[closes.length - 1] < vwap) trend = 'BEARISH';

  return {
    ema9,
    ema21,
    ema9Series,
    ema21Series,
    vwapSeries,
    markers,
    rsi,
    adx,
    atr,
    macd,
    vwap,
    support,
    resistance,
    wyckoffTraps,
    entryQuality,
    volumeProfile,
    orderFlow,
    sessionWindow,
    priceAction,
    proMethods,
    chartPattern,
    trend,
  };
}

module.exports = { analyzeIndicators };
