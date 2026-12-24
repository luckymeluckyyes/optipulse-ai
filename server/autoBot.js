const { SYMBOLS } = require('./symbols');
const {
  loadPortfolio,
  placePaperOrder,
  closePaperPosition,
  updateStopLoss,
} = require('./paperTrading');

const BOT_INTERVAL_MS = 3000;
const COOLDOWN_MS = 180000; // 3 minutes per symbol

const botState = {
  autoBuyEnabled: false, // Always OFF by default until user turns ON
  autoProtectEnabled: false, // Always OFF by default until user turns ON
  lots: 1,
  scanning: false,
  lastScanAt: null,
  lastPcHeartbeatAt: 0,
  statusText: 'Idle — Click Auto-Buy Bot to start scanning NIFTY, BANKNIFTY, SENSEX & FINNIFTY',
  recentEvents: [],
  cooldowns: {},
  slBreaches: {},
};

function isPcOnline() {
  return (
    Boolean(process.env.RENDER) &&
    botState.lastPcHeartbeatAt > 0 &&
    Date.now() - botState.lastPcHeartbeatAt < 30000
  );
}

function recordPcHeartbeat() {
  botState.lastPcHeartbeatAt = Date.now();
}

function pushEvent(msg) {
  const tStr = new Date().toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  botState.recentEvents.unshift(`[${tStr} IST] ${msg}`);
  if (botState.recentEvents.length > 20) botState.recentEvents.length = 20;
}

function startAutoBot(evaluateMarketSignal, syncHooks = {}) {
  const runCycle = async () => {
    if (botState.scanning) return;
    let portfolio = loadPortfolio();
    const hasOpenPositions = portfolio.positions.length > 0;
    // Run when Auto-Buy/Auto-Protect is ON, OR when there are open positions (Hard SL protection always active)
    if (!botState.autoBuyEnabled && !botState.autoProtectEnabled && !hasOpenPositions) return;
    if (isPcOnline()) {
      botState.statusText = 'PC Online — Cloud Auto-Buy/Sell Standby (PC active)';
      return;
    }
    botState.scanning = true;

    const targets = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'FINNIFTY'];
    const summaries = [];
    const snapshotsBySym = {};

    try {
      // Determine which symbols need live evaluation
      const neededSyms = new Set(botState.autoBuyEnabled ? targets : []);
      for (const p of portfolio.positions) neededSyms.add(p.symbol);

      for (const symId of neededSyms) {
        try {
          const evalRes = await evaluateMarketSignal(symId, '5m', false);
          snapshotsBySym[symId] = {
            ...evalRes.snapshot,
            symbol: evalRes.symbolConfig,
            signal: evalRes.signal,
          };
        } catch {
          // ignore transient fetch error
        }
      }

      // 1. Always enforce Hard Stop-Loss exit even if Auto-Protect is OFF;
      // Auto-Protect controls profit-trailing SL & +45% T4 exit
      if (hasOpenPositions) {
        portfolio = loadPortfolio();
        for (const pos of [...portfolio.positions]) {
          const mData = snapshotsBySym[pos.symbol];
          if (!mData?.marketStatus?.isOpen) continue;
          const ltp = mData?.positionLtps?.[pos.id];
          if (!ltp || ltp <= 0 || ltp === pos.entryPrice) continue;

          const pnlPct = ((ltp - pos.entryPrice) / pos.entryPrice) * 100;
          const ageMs = pos.openedAt ? Date.now() - new Date(pos.openedAt).getTime() : 999999;

          let confirmedSlHit = false;
          if (ltp <= pos.stopLossPrice && ageMs >= 6000) {
            const prevBreach = botState.slBreaches[pos.id];
            if (ltp <= pos.stopLossPrice * 0.985) {
              confirmedSlHit = true;
            } else if (!prevBreach) {
              botState.slBreaches[pos.id] = Date.now();
            } else if (Date.now() - prevBreach >= 1500) {
              confirmedSlHit = true;
            }
          } else {
            delete botState.slBreaches[pos.id];
          }

          if (confirmedSlHit) {
            delete botState.slBreaches[pos.id];
            const reason =
              pos.stopLossPrice > pos.entryPrice ? 'AUTO_TRAIL_PROFIT_EXIT' : 'AUTO_SL_EXIT';
            try {
              const closed = closePaperPosition(pos.id, ltp, reason);
              if (syncHooks.onClose) syncHooks.onClose(pos.id, ltp, reason).catch(() => {});
              pushEvent(
                `${reason.replace(/_/g, ' ')}: ${pos.contractName} @ ₹${ltp} | Net: ${closed.closedTrade.pnl >= 0 ? '+' : ''}₹${closed.closedTrade.pnl}`
              );
            } catch {
              // ignore
            }
            continue;
          }

          if (!botState.autoProtectEnabled) continue;

          // Step-by-Step Target-Lock Trailing SL Ladder (rides all the way to Max Profit!):
          // T1 (+10%) -> SL +2% | T2 (+18%) -> SL T1 (+10%) | T3 (+28%) -> SL T2 (+18%)
          // T4 (+40%) -> SL T3 (+28%) | T5 (+55%) -> SL T4 (+40%) | +70% -> +55% | +90% -> +70% ...
          const ladder = [
            { hit: 10, lock: 2, name: 'T1 (+10%) -> SL Cost+2%' },
            { hit: 18, lock: 10, name: 'T2 (+18%) -> SL T1 (+10%)' },
            { hit: 28, lock: 18, name: 'T3 (+28%) -> SL T2 (+18%)' },
            { hit: 40, lock: 28, name: 'T4 (+40%) -> SL T3 (+28%)' },
            { hit: 55, lock: 40, name: 'T5 (+55%) -> SL T4 (+40%)' },
            { hit: 70, lock: 55, name: 'T6 (+70%) -> SL T5 (+55%)' },
            { hit: 90, lock: 70, name: 'T7 (+90%) -> SL T6 (+70%)' },
            { hit: 115, lock: 90, name: 'T8 (+115%) -> SL T7 (+90%)' },
            { hit: 145, lock: 115, name: 'T9 (+145%) -> SL T8 (+115%)' },
          ];

          let newSl = null;
          let trailLabel = '';
          for (let i = ladder.length - 1; i >= 0; i--) {
            if (pnlPct >= ladder[i].hit) {
              const cand = Number((pos.entryPrice * (1 + ladder[i].lock / 100)).toFixed(2));
              if (cand > pos.stopLossPrice) {
                newSl = cand;
                trailLabel = ladder[i].name;
              }
              break;
            }
          }
          // Beyond +145%, keep locking every +25% step below current gain
          if (!newSl && pnlPct >= 175) {
            const stepLockPct = Math.floor((pnlPct - 25) / 25) * 25;
            const cand = Number((pos.entryPrice * (1 + stepLockPct / 100)).toFixed(2));
            if (cand > pos.stopLossPrice) {
              newSl = cand;
              trailLabel = `Max Runner (+${pnlPct.toFixed(0)}%) -> SL +${stepLockPct}%`;
            }
          }

          if (newSl) {
            try {
              updateStopLoss(pos.id, newSl);
              if (syncHooks.onUpdateSl) syncHooks.onUpdateSl(pos.id, newSl).catch(() => {});
              pushEvent(`Auto-Protect: ${pos.contractName} | ${trailLabel} (₹${newSl})`);
            } catch {
              // ignore
            }
          }
        }
      }

      // 2. Server-Side Auto-Buy Bot (only when autoBuyEnabled is ON)
      if (botState.autoBuyEnabled) {
        portfolio = loadPortfolio();
        for (const symId of targets) {
          const mData = snapshotsBySym[symId];
          if (!mData) {
            summaries.push(`${symId}: Fetch Err`);
            continue;
          }
          if (!mData.marketStatus?.isOpen) {
            summaries.push(`${symId}: Market Closed`);
            continue;
          }
          if (portfolio.positions.some((p) => p.symbol === symId)) {
            summaries.push(`${symId}: Position Open`);
            continue;
          }
          const lastCd = botState.cooldowns[symId] || 0;
          if (Date.now() - lastCd < COOLDOWN_MS) {
            summaries.push(`${symId}: Cooldown`);
            continue;
          }

          const s = mData.signal;
          const highConviction =
            (s?.action === 'BUY_CALL' || s?.action === 'BUY_PUT') &&
            Math.abs(s.score || 0) >= 55 &&
            (s.confidence || 0) >= 65 &&
            (!s.optionChartCheck || s.optionChartCheck.passed) &&
            s.recommendedContract &&
            s.recommendedContract.entryPrice > 0;

          if (highConviction) {
            const c = s.recommendedContract;
            const symCfg = SYMBOLS[symId] || mData.symbol;
            const lotsToBuy = Math.max(1, Number(botState.lots) || 1);
            try {
              const orderPayload = {
                id: `ORD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
                symbol: symId,
                strike: c.strike,
                optionType: c.optionType,
                lots: lotsToBuy,
                lotSize: symCfg.lotSize,
                entryPrice: c.entryPrice,
                targetPrice: c.targetPrice,
                stopLossPrice: c.stopLossPrice || Number((c.entryPrice * 0.92).toFixed(2)),
                currencySymbol: symCfg.currencySymbol,
              };
              const placed = placePaperOrder(orderPayload);
              if (syncHooks.onOrder) syncHooks.onOrder(orderPayload).catch(() => {});
              botState.cooldowns[symId] = Date.now();
              portfolio = placed.portfolio;
              pushEvent(`BUY ${c.contractName} (${lotsToBuy} Lot) @ ₹${c.entryPrice}`);
              summaries.push(`${symId}: BOUGHT ${c.strike} ${c.optionType}`);
            } catch (err) {
              summaries.push(`${symId}: ${err.message}`);
            }
          } else {
            summaries.push(`${symId}: ${s?.action || 'WAIT'}`);
          }
        }

        const tStr = new Date().toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        botState.lastScanAt = new Date().toISOString();
        botState.statusText = `Cloud Auto-Bot (${tStr} IST): ${summaries.join(' | ')}`;
      }
    } finally {
      botState.scanning = false;
    }
  };

  setInterval(runCycle, BOT_INTERVAL_MS);
}

function getBotStatus() {
  return {
    autoBuyEnabled: botState.autoBuyEnabled,
    autoProtectEnabled: botState.autoProtectEnabled,
    pcOnline: isPcOnline(),
    lots: botState.lots,
    lastScanAt: botState.lastScanAt,
    statusText: botState.statusText,
    recentEvents: botState.recentEvents,
  };
}

function setBotConfig({ autoBuyEnabled, autoProtectEnabled, lots }) {
  if (typeof autoBuyEnabled === 'boolean') {
    botState.autoBuyEnabled = autoBuyEnabled;
    pushEvent(autoBuyEnabled ? 'Auto-Buy Bot ON' : 'Auto-Buy Bot PAUSED');
    if (!autoBuyEnabled) {
      botState.statusText = 'Auto-Buy Bot Paused';
    }
  }
  if (typeof autoProtectEnabled === 'boolean') {
    botState.autoProtectEnabled = autoProtectEnabled;
    pushEvent(autoProtectEnabled ? 'Auto-Protect ON' : 'Auto-Protect OFF');
  }
  if (lots !== undefined && Number(lots) >= 1) {
    botState.lots = Math.min(10, Math.floor(Number(lots)));
  }
  return getBotStatus();
}

module.exports = { startAutoBot, getBotStatus, setBotConfig, recordPcHeartbeat };
