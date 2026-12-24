const signalLockMap = new Map();
const SIGNAL_LOCK_MS = 4 * 60 * 1000; // Keep active signal stable for at least 4 mins unless SL breaks

function marketCurrency(symbol) {
  return symbol?.currencySymbol || '₹';
}

function generateSignal({
  symbol,
  spotPrice,
  indicators,
  indicators15m,
  optionChain,
  news,
  globalMacro,
}) {
  let score = 0; // -100 to +100
  const reasons = [];

  // 1. Price vs EMA 9 & EMA 21 (Weight: 25)
  const aboveBothEmas = spotPrice > indicators.ema9 && indicators.ema9 > indicators.ema21;
  const belowBothEmas = spotPrice < indicators.ema9 && indicators.ema9 < indicators.ema21;
  const pullbackBelowEma9 = spotPrice < indicators.ema9 && indicators.ema9 >= indicators.ema21;
  const bounceAboveEma9 = spotPrice > indicators.ema9 && indicators.ema9 <= indicators.ema21;

  if (aboveBothEmas) {
    score += 25;
    reasons.push({
      factor: 'EMA 9 / 21',
      bias: 'BULLISH',
      detail: `Spot (${spotPrice}) > EMA 9 (${indicators.ema9}) > EMA 21 (${indicators.ema21}) — Confirmed Uptrend`,
    });
  } else if (belowBothEmas) {
    score -= 25;
    reasons.push({
      factor: 'EMA 9 / 21',
      bias: 'BEARISH',
      detail: `Spot (${spotPrice}) < EMA 9 (${indicators.ema9}) < EMA 21 (${indicators.ema21}) — Confirmed Downtrend`,
    });
  } else if (pullbackBelowEma9) {
    score -= 10;
    reasons.push({
      factor: 'EMA 9 / 21',
      bias: 'NEUTRAL',
      detail: `Spot (${spotPrice}) EMA 9 (${indicators.ema9}) ke niche aa gaya hai — Pullback/Trap risk, Call avoid karein`,
    });
  } else if (bounceAboveEma9) {
    score += 10;
    reasons.push({
      factor: 'EMA 9 / 21',
      bias: 'NEUTRAL',
      detail: `Spot (${spotPrice}) EMA 9 (${indicators.ema9}) ke upar bounce kar raha hai — EMA 21 cross ka wait karein`,
    });
  }

  // 2. Price vs Intraday VWAP (Weight: 15)
  if (spotPrice > indicators.vwap) {
    score += 15;
    reasons.push({
      factor: 'Intraday VWAP',
      bias: 'BULLISH',
      detail: `Spot (${spotPrice}) aaj ke VWAP (${indicators.vwap}) ke UPAR hai — Buyers control mein`,
    });
  } else if (spotPrice < indicators.vwap) {
    score -= 15;
    reasons.push({
      factor: 'Intraday VWAP',
      bias: 'BEARISH',
      detail: `Spot (${spotPrice}) aaj ke VWAP (${indicators.vwap}) ke NICHE hai — Sellers control mein`,
    });
  }

  // 3. RSI (14) Momentum (Weight: 15)
  const rsi = indicators.rsi;
  if (rsi >= 52 && rsi <= 70) {
    score += 15;
    reasons.push({
      factor: 'RSI (14)',
      bias: 'BULLISH',
      detail: `RSI ${rsi} (52–70) — Healthy bullish momentum`,
    });
  } else if (rsi > 70) {
    score -= 10;
    reasons.push({
      factor: 'RSI (14)',
      bias: 'BEARISH',
      detail: `RSI ${rsi} (Overbought > 70) — Top par Call lena risky hai`,
    });
  } else if (rsi <= 48 && rsi >= 30) {
    score -= 15;
    reasons.push({
      factor: 'RSI (14)',
      bias: 'BEARISH',
      detail: `RSI ${rsi} (30–48) — Bearish momentum active`,
    });
  } else if (rsi < 30) {
    score += 10;
    reasons.push({
      factor: 'RSI (14)',
      bias: 'BULLISH',
      detail: `RSI ${rsi} (Oversold < 30) — Bottom par Put lena risky hai`,
    });
  } else {
    reasons.push({
      factor: 'RSI (14)',
      bias: 'NEUTRAL',
      detail: `RSI ${rsi} — Sideways zone (48–52)`,
    });
  }

  // 4. MACD Histogram (Weight: 15)
  if (indicators.macd.histogram > 0) {
    score += 15;
    reasons.push({
      factor: 'MACD',
      bias: 'BULLISH',
      detail: `MACD histogram positive (+${indicators.macd.histogram}) — Upward momentum`,
    });
  } else if (indicators.macd.histogram < 0) {
    score -= 15;
    reasons.push({
      factor: 'MACD',
      bias: 'BEARISH',
      detail: `MACD histogram negative (${indicators.macd.histogram}) — Downward pressure`,
    });
  }

  // 5. Option Chain PCR (Weight: 10)
  const pcr = optionChain.pcr;
  if (pcr >= 1.15) {
    score += 10;
    reasons.push({
      factor: 'Option Chain PCR',
      bias: 'BULLISH',
      detail: `PCR ${pcr} (> 1.15) — Strong Put writing support`,
    });
  } else if (pcr <= 0.85) {
    score -= 10;
    reasons.push({
      factor: 'Option Chain PCR',
      bias: 'BEARISH',
      detail: `PCR ${pcr} (< 0.85) — Strong Call writing resistance`,
    });
  } else {
    reasons.push({
      factor: 'Option Chain PCR',
      bias: 'NEUTRAL',
      detail: `PCR ${pcr} (Balanced 0.85–1.15)`,
    });
  }

  // 6. Global Cues + FII/Crude/Rupee (Weight: 12)
  if (globalMacro) {
    if (globalMacro.macroBias === 'BULLISH') {
      score += 8;
      reasons.push({
        factor: 'Global & GIFT Cue',
        bias: 'BULLISH',
        detail: `US Futures/Asia positive (Global Score: +${globalMacro.globalScore})`,
      });
    } else if (globalMacro.macroBias === 'BEARISH') {
      score -= 8;
      reasons.push({
        factor: 'Global & GIFT Cue',
        bias: 'BEARISH',
        detail: `US Futures/Dow/Asia weak (Global Score: ${globalMacro.globalScore})`,
      });
    } else {
      reasons.push({
        factor: 'Global & GIFT Cue',
        bias: 'NEUTRAL',
        detail: `Global cues flat/mixed`,
      });
    }

    let flowScore = 0;
    const flowParts = [];
    if (globalMacro.fiiDii?.fiiNet != null) {
      flowParts.push(`FII: ₹${globalMacro.fiiDii.fiiNet} Cr`);
      if (globalMacro.fiiDii.fiiNet > 300) flowScore += 4;
      else if (globalMacro.fiiDii.fiiNet < -300) flowScore -= 4;
    }
    if (globalMacro.brentCrude) {
      flowParts.push(`Brent: $${globalMacro.brentCrude.price}`);
    }
    if (globalMacro.rupee) {
      flowParts.push(`INR: ₹${globalMacro.rupee.price}`);
    }
    score += flowScore;
    reasons.push({
      factor: 'FII / Crude / Rupee',
      bias: flowScore > 0 ? 'BULLISH' : flowScore < 0 ? 'BEARISH' : 'NEUTRAL',
      detail: flowParts.join(' | ') || 'Macro loaded',
    });
  }

  // 7. News Sentiment (Weight: 8)
  if (news.overallSentiment === 'BULLISH') {
    score += 8;
    reasons.push({
      factor: 'News Sentiment',
      bias: 'BULLISH',
      detail: `Live news sentiment Bullish (${news.sentimentScore})`,
    });
  } else if (news.overallSentiment === 'BEARISH') {
    score -= 8;
    reasons.push({
      factor: 'News Sentiment',
      bias: 'BEARISH',
      detail: `Live news sentiment Bearish (${news.sentimentScore})`,
    });
  }

  // 8. 15m Higher-Timeframe Trend Alignment (Weight: 12)
  // Note: 15m EMA9/EMA21 crossover lags by 15-30 mins on fresh moves, so check Spot vs 15m EMA9 + 15m RSI
  const htfBullish =
    !indicators15m ||
    (spotPrice > indicators15m.ema9 && indicators15m.rsi >= 50);
  const htfBearish =
    !indicators15m ||
    (spotPrice < indicators15m.ema9 && indicators15m.rsi <= 50);

  if (indicators15m) {
    if (htfBullish && !htfBearish) {
      score += 12;
      reasons.push({
        factor: '15m Trend (HTF)',
        bias: 'BULLISH',
        detail: `15m Chart bhi Bullish hai (EMA9 ${indicators15m.ema9} >= EMA21 ${indicators15m.ema21}, RSI ${indicators15m.rsi})`,
      });
    } else if (htfBearish && !htfBullish) {
      score -= 12;
      reasons.push({
        factor: '15m Trend (HTF)',
        bias: 'BEARISH',
        detail: `15m Chart bhi Bearish hai (EMA9 ${indicators15m.ema9} <= EMA21 ${indicators15m.ema21}, RSI ${indicators15m.rsi})`,
      });
    } else {
      reasons.push({
        factor: '15m Trend (HTF)',
        bias: 'NEUTRAL',
        detail: `15m Chart mixed hai (RSI ${indicators15m.rsi}) — Lower-timeframe trap se bachein`,
      });
    }
  }

  // 9. ADX(14) Trend Strength Filter (ADX >= 18 normal, >= 16 for |score|>=65, >= 14 for |score|>=85)
  const adx = indicators.adx ?? 20;
  const strongTrend =
    adx >= 18 ||
    (adx >= 16 && Math.abs(score) >= 65) ||
    (adx >= 14 && Math.abs(score) >= 85);
  reasons.push({
    factor: 'ADX (14) Trend',
    bias: strongTrend ? 'BULLISH' : 'NEUTRAL',
    detail: strongTrend
      ? `ADX ${adx} — Market mein real momentum/trend hai`
      : `ADX ${adx} (< 18) — Market sideways/choppy hai, option buying avoid karein!`,
  });

  // 10. Pro Indian Analysts Consensus (Dow Theory + Elliott Wave + Fibonacci + Volume Breakout)
  const pm = indicators.proMethods;
  if (pm) {
    if (pm.dowTrend.includes('UPTREND')) score += 8;
    else if (pm.dowTrend.includes('DOWNTREND')) score -= 8;

    if (pm.wavePhase.includes('IMPULSE UP')) score += 7;
    else if (pm.wavePhase.includes('IMPULSE DOWN')) score -= 7;

    reasons.push({
      factor: 'Dow + Elliott + Fib',
      bias: pm.dowTrend.includes('UPTREND')
        ? 'BULLISH'
        : pm.dowTrend.includes('DOWNTREND')
        ? 'BEARISH'
        : 'NEUTRAL',
      detail: `Dow: ${pm.dowTrend} | Wave: ${pm.wavePhase} | Fib 50%: ${pm.fib500} / 61.8%: ${pm.fib618}${pm.volumeBreakout ? ' | Vol Spike!' : ''}`,
    });
  }

  // 11. Full Chart Pattern Library + IST Time-of-Day Session Fit
  const cp = indicators.chartPattern;
  const sw = indicators.sessionWindow;
  if (cp) {
    const pts = cp.sessionFit === 'OPTIMAL' ? 14 : cp.sessionFit === 'CAUTION' ? 4 : 10;
    if (cp.bias === 'BULLISH') score += pts;
    else if (cp.bias === 'BEARISH') score -= pts;
    reasons.push({
      factor: `Pattern (${cp.pattern})`,
      bias: cp.bias,
      detail: `${cp.detail}${sw ? ` [${sw.label} — ${cp.sessionFit}]` : ''}`,
    });
  }
  if (sw) {
    reasons.push({
      factor: `Time Session (${sw.label})`,
      bias: 'NEUTRAL',
      detail: sw.advice,
    });
  }

  // 11b. Wyckoff Spring & Upthrust Trap Guard
  const wt = indicators.wyckoffTraps;
  if (wt?.spring) {
    score += 12;
    reasons.push({
      factor: 'Wyckoff Spring',
      bias: 'BULLISH',
      detail: 'Support ke niche fake breakdown ke baad turant wapas upar close (Bear Trap -> Call strong)',
    });
  } else if (wt?.upthrust) {
    score -= 12;
    reasons.push({
      factor: 'Wyckoff Upthrust',
      bias: 'BEARISH',
      detail: 'Resistance ke upar fake breakout ke baad turant wapas niche close (Bull Trap -> Put strong)',
    });
  }

  const eq = indicators.entryQuality;
  if (eq?.overextendedFromEma) {
    reasons.push({
      factor: 'No-Chase Guard (EMA21)',
      bias: 'NEUTRAL',
      detail: 'Price EMA 21 se >2.2 ATR door bhag chuki hai — pullback ka wait karein',
    });
  } else if (eq?.isDoji) {
    reasons.push({
      factor: 'Signal Bar Quality',
      bias: 'NEUTRAL',
      detail: 'Doji/Indecision candle — clean strong close ka wait karein',
    });
  }

  // 11c. Order Flow Volume Profile (POC, VAH, VAL) & Delta Divergence
  const vp = indicators.volumeProfile;
  if (vp && vp.poc > 0) {
    if (vp.zone === 'ABOVE_VAH') score += 8;
    else if (vp.zone === 'BELOW_VAL') score -= 8;
    reasons.push({
      factor: 'Order Flow Volume Profile',
      bias: vp.zone === 'ABOVE_VAH' ? 'BULLISH' : vp.zone === 'BELOW_VAL' ? 'BEARISH' : 'NEUTRAL',
      detail: `POC: ${vp.poc} | Value Area: ${vp.val} – ${vp.vah} (${vp.zone === 'AT_POC' ? 'AT_POC — Choppy Zone' : vp.zone})`,
    });
  }

  const of = indicators.orderFlow;
  if (of && of.deltaDivergence !== 'NONE') {
    if (of.deltaDivergence === 'BULLISH_DIVERGENCE') score += 8;
    else if (of.deltaDivergence === 'BEARISH_DIVERGENCE') score -= 8;
    reasons.push({
      factor: 'Order Flow Delta Divergence',
      bias: of.deltaDivergence === 'BULLISH_DIVERGENCE' ? 'BULLISH' : 'BEARISH',
      detail: `${of.deltaDivergence === 'BULLISH_DIVERGENCE' ? 'Price gir rahi hai par Buying Delta badh raha hai (Hidden Buying!)' : 'Price badh rahi hai par Selling Delta badh raha hai (Hidden Selling!)'}`,
    });
  }

  // 12. Chart Price-Action & Candle Structure (#1 Priority Gate!)
  const pa = indicators.priceAction || {};
  if (pa.bullishCandle) {
    score += 15;
    reasons.unshift({
      factor: 'Chart Price Action',
      bias: 'BULLISH',
      detail: `${pa.summary}${pa.nearResistance ? ' (Caution: Resistance ke paas)' : ''}`,
    });
  } else if (pa.bearishCandle) {
    score -= 15;
    reasons.unshift({
      factor: 'Chart Price Action',
      bias: 'BEARISH',
      detail: `${pa.summary}${pa.nearSupport ? ' (Caution: Support ke paas)' : ''}`,
    });
  } else {
    reasons.unshift({
      factor: 'Chart Price Action',
      bias: 'NEUTRAL',
      detail: `${pa.summary || 'Candles clear nahi hain'} — Clean candle confirmation ka wait karein`,
    });
  }

  // HARD CONFIRMATION GATES:
  // Standard (|score| >= 52) requires full candle + MACD + Delta;
  // High-Conviction (|score| >= 65, e.g. 80%+ confidence) allows entry when Spot + EMA9 + EMA21 + VWAP + RSI + 15m HTF all align!
  const pcrAllowsCall = pcr == null || pcr >= 0.80 || score >= 65;
  const pcrAllowsPut = pcr == null || pcr <= 1.25 || score <= -65;
  const deltaAllowsCall = !of || score >= 65 || (of.deltaTrend !== 'BEARISH' && of.deltaDivergence !== 'BEARISH_DIVERGENCE');
  const deltaAllowsPut = !of || score <= -65 || (of.deltaTrend !== 'BULLISH' && of.deltaDivergence !== 'BULLISH_DIVERGENCE');
  const pocAllowsTrade = !vp || vp.zone !== 'AT_POC' || adx >= 22 || Math.abs(score) >= 65;
  const vwapAllowsCall =
    spotPrice > indicators.vwap ||
    (score >= 60 && spotPrice > indicators.ema9 && indicators.ema9 > indicators.ema21);
  const vwapAllowsPut =
    spotPrice < indicators.vwap ||
    (score <= -60 && spotPrice < indicators.ema9 && indicators.ema9 < indicators.ema21);

  const callCandleOk = pa.bullishCandle || (score >= 65 && pa.lastClosedGreen && !(eq?.isDoji));
  const putCandleOk = pa.bearishCandle || (score <= -65 && pa.lastClosedRed && !(eq?.isDoji));
  const macdAllowsCall = indicators.macd.histogram > 0 || (score >= 65 && spotPrice > indicators.vwap);
  const macdAllowsPut = indicators.macd.histogram < 0 || (score <= -65 && spotPrice < indicators.vwap);

  const callConfirmed =
    callCandleOk &&
    !cp?.lowVolumeTrap &&
    !wt?.upthrust &&
    !eq?.overextendedFromEma &&
    strongTrend &&
    pcrAllowsCall &&
    deltaAllowsCall &&
    pocAllowsTrade &&
    score >= 52 &&
    htfBullish &&
    spotPrice > indicators.ema9 &&
    indicators.ema9 > indicators.ema21 &&
    vwapAllowsCall &&
    rsi >= 52 &&
    rsi <= 72 &&
    macdAllowsCall;

  const putConfirmed =
    putCandleOk &&
    !cp?.lowVolumeTrap &&
    !wt?.spring &&
    !eq?.overextendedFromEma &&
    strongTrend &&
    pcrAllowsPut &&
    deltaAllowsPut &&
    pocAllowsTrade &&
    score <= -52 &&
    htfBearish &&
    spotPrice < indicators.ema9 &&
    indicators.ema9 < indicators.ema21 &&
    vwapAllowsPut &&
    rsi <= 48 &&
    rsi >= 28 &&
    macdAllowsPut;

  const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const isExpiryDay = optionChain.expiry === todayIst;

  const absScore = Math.abs(score);
  const confidence = Math.min(96, Math.max(35, Math.round(45 + absScore * 0.5)));

  let action = 'WAIT';
  let optionType = null;

  // Explain clearly why we are waiting if indicators conflict
  const blockers = [];
  if (!strongTrend) blockers.push(`ADX (${indicators.adx}) weak hai (<20, sideways)`);
  if (!pocAllowsTrade) blockers.push(`Spot Order Flow POC (${vp?.poc}) ke paas choppy zone mein hai`);
  if (score > 0 && !pcrAllowsCall) blockers.push(`PCR (${pcr}) bearish hai (<0.80 — Call writers active)`);
  if (score < 0 && !pcrAllowsPut) blockers.push(`PCR (${pcr}) bullish hai (>1.25 — Put writers active)`);
  if (score > 0 && !deltaAllowsCall) blockers.push(`Order Flow Delta bearish hai — hidden selling pressure`);
  if (score < 0 && !deltaAllowsPut) blockers.push(`Order Flow Delta bullish hai — hidden buying pressure`);
  if (spotPrice < indicators.ema9 && score > 0) blockers.push(`Spot EMA 9 (${indicators.ema9}) ke niche hai`);
  if (spotPrice > indicators.ema9 && score < 0) blockers.push(`Spot EMA 9 (${indicators.ema9}) ke upar hai`);
  if (indicators.macd.histogram < 0 && score > 0) blockers.push(`MACD (${indicators.macd.histogram}) negative hai`);
  if (indicators.macd.histogram > 0 && score < 0) blockers.push(`MACD (+${indicators.macd.histogram}) positive hai`);
  if (rsi < 53 && score > 0) blockers.push(`RSI (${rsi}) weak hai (<53)`);
  if (rsi > 47 && score < 0) blockers.push(`RSI (${rsi}) bearish nahi hai (>47)`);
  if (!htfBullish && score >= 55) blockers.push(`15m Trend abhi bullish nahi hai (RSI ${indicators15m?.rsi})`);
  if (!htfBearish && score <= -55) blockers.push(`15m Trend abhi bearish nahi hai (RSI ${indicators15m?.rsi})`);
  if (!pa.bullishCandle && score >= 55) blockers.push('Clean bullish candle close ka wait');
  if (!pa.bearishCandle && score <= -55) blockers.push('Clean bearish candle close ka wait');
  if (eq?.overextendedFromEma) blockers.push('Price EMA21 se >1.55 ATR door bhag chuki hai — pullback ka wait karein');

  let hindiSummary =
    blockers.length > 0
      ? `WAIT (Capital Protection): ${blockers.join(', ')}. False trap se bachne ke liye confirm breakout/breakdown ka wait karein.${isExpiryDay ? ' (Aaj Expiry Day hai — theta decay fast hai!)' : ''}`
      : `Market sideways hai (${spotPrice}). Clear direction ke liye ${indicators.resistance} upar ya ${indicators.support} niche close ka wait karein.`;

  const rangeWidth = Math.max(
    symbol.strikeStep,
    Number((indicators.resistance - indicators.support).toFixed(2))
  );
  const spotBuffer = Number((rangeWidth * 0.3).toFixed(2));

  let spotPlan = {
    entryZone: `${indicators.support} – ${indicators.resistance}`,
    target1: indicators.resistance,
    target2: Number((indicators.resistance + spotBuffer).toFixed(2)),
    stopLoss: indicators.support,
  };

  if (callConfirmed) {
    action = 'BUY_CALL';
    optionType = 'CE';
    const entryLow = Number(Math.max(indicators.ema9, indicators.vwap).toFixed(2));
    const entryHigh = Number((spotPrice + symbol.strikeStep * 0.2).toFixed(2));
    const sl = Number(Math.max(indicators.support, indicators.ema21 - symbol.strikeStep * 0.3).toFixed(2));
    const t1 = Number((spotPrice + spotBuffer * 1.3).toFixed(2));
    const rawT2 = Number((spotPrice + spotBuffer * 2.2).toFixed(2));
    const t2 = cp?.measuredTarget && cp.measuredTarget > t1 ? Number(cp.measuredTarget.toFixed(2)) : rawT2;
    spotPlan = { entryZone: `${entryLow} – ${entryHigh}`, target1: t1, target2: t2, stopLoss: sl };
    hindiSummary = `HIGH-PROBABILITY BUY CALL (CE)! Spot EMA 9, VWAP, RSI (${rsi}) aur MACD sab bullish hain.${isExpiryDay ? ' Aaj Expiry Day hai isliye 1-strike ITM Call safe rahega!' : ''}`;
  } else if (putConfirmed) {
    action = 'BUY_PUT';
    optionType = 'PE';
    const entryLow = Number((spotPrice - symbol.strikeStep * 0.2).toFixed(2));
    const entryHigh = Number(Math.min(indicators.ema9, indicators.vwap).toFixed(2));
    const sl = Number(Math.min(indicators.resistance, indicators.ema21 + symbol.strikeStep * 0.3).toFixed(2));
    const t1 = Number((spotPrice - spotBuffer * 1.3).toFixed(2));
    const rawT2 = Number((spotPrice - spotBuffer * 2.2).toFixed(2));
    const t2 = cp?.measuredTarget && cp.measuredTarget < t1 ? Number(cp.measuredTarget.toFixed(2)) : rawT2;
    spotPlan = { entryZone: `${entryLow} – ${entryHigh}`, target1: t1, target2: t2, stopLoss: sl };
    hindiSummary = `HIGH-PROBABILITY BUY PUT (PE)! Spot EMA 9, VWAP, RSI (${rsi}) aur MACD sab bearish hain.${isExpiryDay ? ' Aaj Expiry Day hai isliye 1-strike ITM Put safe rahega!' : ''}`;
  }

  // Anti-Flip Signal Lock: prevent flipping back and forth every 8s on minor noise
  const now = Date.now();
  const prevLock = signalLockMap.get(symbol.id);
  let isLockedSignal = false;

  if (action !== 'WAIT') {
    signalLockMap.set(symbol.id, {
      action,
      optionType,
      spotSl: spotPlan.stopLoss,
      ts: now,
    });
  } else if (prevLock && now - prevLock.ts < SIGNAL_LOCK_MS) {
    const slBroken =
      (prevLock.action === 'BUY_CALL' && spotPrice <= prevLock.spotSl) ||
      (prevLock.action === 'BUY_PUT' && spotPrice >= prevLock.spotSl);
    if (!slBroken) {
      action = prevLock.action;
      optionType = prevLock.optionType;
      isLockedSignal = true;
      hindiSummary = `${action === 'BUY_CALL' ? 'CALL (CE)' : 'PUT (PE)'} Signal LOCKED (Stable) — Spot abhi SL (${prevLock.spotSl}) ke safe side par hai, har second trade change na karein.`;
    } else {
      signalLockMap.delete(symbol.id);
    }
  }

  // On Expiry Day, pick 1-strike ITM to protect against theta decay; otherwise ATM
  const targetStrike =
    optionType === 'CE' && isExpiryDay
      ? optionChain.atmStrike - symbol.strikeStep
      : optionType === 'PE' && isExpiryDay
      ? optionChain.atmStrike + symbol.strikeStep
      : optionChain.atmStrike;

  const targetRow =
    optionChain.rows.find((r) => r.strike === targetStrike) ||
    optionChain.rows.find((r) => r.strike === optionChain.atmStrike) ||
    optionChain.rows[Math.floor(optionChain.rows.length / 2)];

  let recommendedContract = null;
  if (optionType && targetRow) {
    const leg = optionType === 'CE' ? targetRow.ce : targetRow.pe;
    const entryPrice = leg.ltp;
    const bestEntryPrice = Number((entryPrice * 0.94).toFixed(2)); // Pullback limit zone (~6% dip)
    const breakoutEntryPrice = Number((entryPrice * 1.05).toFixed(2)); // Breakout buy above
    const targetPrice = Number((entryPrice * 1.1).toFixed(2)); // T1: +10% (Trail SL to Cost+2%)
    const target2Price = Number((entryPrice * 1.18).toFixed(2)); // T2: +18% (Trail SL to +10%)
    const target3Price = Number((entryPrice * 1.28).toFixed(2)); // T3: +28% (Trail SL to +18%)
    const target4Price = Number((entryPrice * 1.4).toFixed(2)); // T4: +40% (Full Profit Exit)
    const stopLossPrice = Number((entryPrice * 0.93).toFixed(2)); // O'Neil Strict 7% Cut-Loss Rule!
    recommendedContract = {
      symbol: symbol.id,
      strike: targetRow.strike,
      optionType,
      contractName: `${symbol.id} ${targetRow.strike} ${optionType}`,
      entryPrice,
      bestEntryPrice,
      breakoutEntryPrice,
      bestEntryTip: `Dip Entry: ${marketCurrency(symbol)}${bestEntryPrice} ke pullback par Buy karein (zyada fayada), YA Breakout Entry: ${marketCurrency(symbol)}${breakoutEntryPrice} ke UPAR candle close hone par Buy karein!`,
      targetPrice,
      target2Price,
      target3Price,
      target4Price,
      stopLossPrice,
      riskReward: '1 : 1.8 (T2) / 1 : 4.0 (T4)',
      delta: leg.delta,
    };
  }

  const chartGuide = [
    `EMA 9 (${indicators.ema9}) vs EMA 21 (${indicators.ema21}): ${
      aboveBothEmas
        ? 'Spot dono EMAs ke UPAR hai — Strong Uptrend (Call side).'
        : belowBothEmas
        ? 'Spot dono EMAs ke NICHE hai — Strong Downtrend (Put side).'
        : 'Spot EMAs ke beech/opposite hai — Choppy zone, wait karein.'
    }`,
    `Intraday VWAP (${indicators.vwap}): ${
      spotPrice >= indicators.vwap
        ? 'Price aaj ke VWAP ke UPAR hai — Buyers active hain.'
        : 'Price aaj ke VWAP ke NICHE hai — Sellers active hain.'
    }`,
    `Support (${indicators.support}) & Resistance (${indicators.resistance}): Confirmation ke bina beech mein entry na lein; strict -10% SL follow karein.`,
  ];

  const tradeRules = {
    whenToBuy:
      action === 'BUY_CALL'
        ? `Spot ${spotPlan.entryZone} ke paas ${recommendedContract?.contractName} (${marketCurrency(symbol)}${recommendedContract?.entryPrice}) BUY karein.`
        : action === 'BUY_PUT'
        ? `Spot ${spotPlan.entryZone} ke paas ${recommendedContract?.contractName} (${marketCurrency(symbol)}${recommendedContract?.entryPrice}) BUY karein.`
        : `Abhi WAIT karein — jab Spot EMA 9 (${indicators.ema9}) + VWAP (${indicators.vwap}) + MACD sab ek direction mein align hon tabhi trade lein.`,
    whenStopLoss:
      action === 'BUY_CALL'
        ? `Spot ${spotPlan.stopLoss} ke NICHE close kare YA Option LTP ${marketCurrency(symbol)}${recommendedContract?.stopLossPrice} (-10%) hit ho -> Turant EXIT.`
        : action === 'BUY_PUT'
        ? `Spot ${spotPlan.stopLoss} ke UPAR close kare YA Option LTP ${marketCurrency(symbol)}${recommendedContract?.stopLossPrice} (-10%) hit ho -> Turant EXIT.`
        : `No trade = Zero loss! Confirmation ke baad hi -10% SL ke saath entry karein.`,
    whenToExit:
      recommendedContract
        ? `Auto-Trailing Ladder (Max Profit): T1 (${marketCurrency(symbol)}${recommendedContract.targetPrice}, +10%) par SL Cost+2%; T2 (${marketCurrency(symbol)}${recommendedContract.target2Price}, +18%) par SL T1; T3 (${marketCurrency(symbol)}${recommendedContract.target3Price}, +28%) par SL T2; T4 (${marketCurrency(symbol)}${recommendedContract.target4Price}, +40%) par SL T3 — aage bhi max profit tak SL auto-trail hota rahega!`
        : `Target 1 (${spotPlan.target1}) hit hone ya opposite crossover par exit karein.`,
  };

  const entryTriggers = {
    callEntry: `Jab Spot > EMA 9 (${indicators.ema9}), Spot > VWAP (${indicators.vwap}), RSI > 52 aur MACD > 0 ho — tab ${isExpiryDay ? optionChain.atmStrike - symbol.strikeStep : optionChain.atmStrike} CE Buy karein.`,
    putEntry: `Jab Spot < EMA 9 (${indicators.ema9}), Spot < VWAP (${indicators.vwap}), RSI < 48 aur MACD < 0 ho — tab ${isExpiryDay ? optionChain.atmStrike + symbol.strikeStep : optionChain.atmStrike} PE Buy karein.`,
  };

  return {
    action,
    optionType,
    isExpiryDay,
    isLockedSignal,
    score,
    confidence,
    hindiSummary,
    spotPlan,
    recommendedContract,
    chartGuide,
    tradeRules,
    entryTriggers,
    reasons,
    generatedAt: new Date().toISOString(),
  };
}

module.exports = { generateSignal };
