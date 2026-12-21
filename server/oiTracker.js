// Tracks rolling intraday OI snapshots per symbol & strike to detect when writers are adding or exiting

const oiHistoryBySymbol = new Map();
const MAX_SNAPSHOTS = 60;
const MIN_SAMPLE_GAP_MS = 10000; // record a snapshot every 10 seconds

function recordAndAnalyzeOI(symbolId, atmStrike, strikeStep, rows) {
  if (!rows || rows.length === 0) return null;

  const focusRows = rows.filter(
    (r) => Math.abs(r.strike - atmStrike) <= strikeStep * 5
  );
  if (focusRows.length === 0) return null;

  let hist = oiHistoryBySymbol.get(symbolId);
  if (!hist) {
    hist = { lastSampleTs: 0, snapshots: [] };
    oiHistoryBySymbol.set(symbolId, hist);
  }

  const now = Date.now();
  const currentMap = {};
  for (const r of focusRows) {
    currentMap[r.strike] = {
      ceOi: r.ce?.oi || 0,
      peOi: r.pe?.oi || 0,
    };
  }

  if (now - hist.lastSampleTs >= MIN_SAMPLE_GAP_MS) {
    hist.snapshots.push({ ts: now, strikes: currentMap });
    if (hist.snapshots.length > MAX_SNAPSHOTS) {
      hist.snapshots.shift();
    }
    hist.lastSampleTs = now;
  }

  // Compare current OI against earliest recent snapshot (up to ~5-10 mins ago) and previous snapshot
  const baselineSnap = hist.snapshots[0] || { ts: now, strikes: currentMap };
  const trackedMinutes = Math.max(
    0,
    Math.round((now - baselineSnap.ts) / 60000)
  );

  let totalCeRecentDelta = 0;
  let totalPeRecentDelta = 0;
  let ceUnwindingCount = 0;
  let peUnwindingCount = 0;

  const trackedRows = focusRows.map((r) => {
    const base = baselineSnap.strikes[r.strike] || {
      ceOi: r.ce?.oi || 0,
      peOi: r.pe?.oi || 0,
    };
    const ceOi = r.ce?.oi || 0;
    const peOi = r.pe?.oi || 0;
    const ceDayChg = r.ce?.oiChange || 0;
    const peDayChg = r.pe?.oiChange || 0;

    const ceRecentDelta = ceOi - base.ceOi;
    const peRecentDelta = peOi - base.peOi;

    totalCeRecentDelta += ceRecentDelta;
    totalPeRecentDelta += peRecentDelta;

    let ceStatus = 'STEADY';
    if (ceRecentDelta < -1000 || (ceDayChg > 0 && ceRecentDelta < 0)) {
      ceStatus = 'WRITERS_EXITING';
      ceUnwindingCount += 1;
    } else if (ceRecentDelta > 1000) {
      ceStatus = 'WRITERS_ADDING';
    }

    let peStatus = 'STEADY';
    if (peRecentDelta < -1000 || (peDayChg > 0 && peRecentDelta < 0)) {
      peStatus = 'WRITERS_EXITING';
      peUnwindingCount += 1;
    } else if (peRecentDelta > 1000) {
      peStatus = 'WRITERS_ADDING';
    }

    return {
      strike: r.strike,
      isAtm: r.isAtm,
      ceOi,
      ceDayChg,
      ceRecentDelta,
      ceStatus,
      peOi,
      peDayChg,
      peRecentDelta,
      peStatus,
    };
  });

  let summaryBias = 'NEUTRAL';
  let summaryText =
    'OI tracking shuru ho gaya hai — jaise hi Call ya Put writers nikalna shuru honge yaha turant dikhega.';

  if (ceUnwindingCount >= 2 && totalCeRecentDelta < 0 && totalPeRecentDelta >= 0) {
    summaryBias = 'BULLISH';
    summaryText = `Call Writers nikal rahe hain (${ceUnwindingCount} strikes par Call OI kam hua: ${totalCeRecentDelta.toLocaleString()}) — Market UPAR ja sakta hai!`;
  } else if (peUnwindingCount >= 2 && totalPeRecentDelta < 0 && totalCeRecentDelta >= 0) {
    summaryBias = 'BEARISH';
    summaryText = `Put Writers nikal rahe hain (${peUnwindingCount} strikes par Put OI kam hua: ${totalPeRecentDelta.toLocaleString()}) — Market NICHE aa sakta hai!`;
  } else if (totalPeRecentDelta > 2000 && totalPeRecentDelta > totalCeRecentDelta) {
    summaryBias = 'BULLISH';
    summaryText = `Put Writers zyada add ho rahe hain (+${totalPeRecentDelta.toLocaleString()}) — Niche Support strong ho raha hai.`;
  } else if (totalCeRecentDelta > 2000 && totalCeRecentDelta > totalPeRecentDelta) {
    summaryBias = 'BEARISH';
    summaryText = `Call Writers zyada add ho rahe hain (+${totalCeRecentDelta.toLocaleString()}) — Upar Resistance strong ho raha hai.`;
  } else if (hist.snapshots.length >= 2) {
    summaryText = `Dono side OI steady/balanced hai (Last ${trackedMinutes || '<1'} min: Call Δ ${totalCeRecentDelta.toLocaleString()}, Put Δ ${totalPeRecentDelta.toLocaleString()}).`;
  }

  return {
    snapshotsCount: hist.snapshots.length,
    trackedMinutes,
    totalCeRecentDelta,
    totalPeRecentDelta,
    ceUnwindingCount,
    peUnwindingCount,
    summaryBias,
    summaryText,
    rows: trackedRows,
  };
}

module.exports = { recordAndAnalyzeOI };
