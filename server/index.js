const express = require('express');
const cors = require('cors');
const path = require('path');
const { SYMBOLS } = require('./symbols');
const { getFullMarketSnapshot, getFastLiveTick, getOptionContractLtp } = require('./marketData');
const { getMarketNews } = require('./newsService');
const { getGlobalMacroData } = require('./globalMacroService');
const { generateSignal } = require('./signalEngine');
const { buildNextDayOutlook } = require('./nextDayOutlook');
const { getOptionContractChart } = require('./optionChartService');
const {
  loadPortfolio,
  savePortfolio,
  placePaperOrder,
  closePaperPosition,
  updateStopLoss,
  resetPortfolio,
} = require('./paperTrading');
const { startAutoBot, getBotStatus, setBotConfig, recordPcHeartbeat } = require('./autoBot');

const CLOUD_SYNC_URL = process.env.RENDER
  ? null
  : process.env.CLOUD_SYNC_URL || 'https://optipulse-ai.onrender.com';

const app = express();
const PORT = process.env.PORT || 4000;

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception (kept server alive):', err?.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection (kept server alive):', reason);
});

app.use(cors());
app.use(express.json());

// List supported symbols
app.get('/api/symbols', (req, res) => {
  res.json(Object.values(SYMBOLS));
});

// Ultra-fast live tick endpoint (~150-250ms) for real-time Spot & Option Chain LTP
app.get('/api/tick/:symbolId', async (req, res) => {
  try {
    const symbolId = (req.params.symbolId || 'NIFTY').toUpperCase();
    const tick = await getFastLiveTick(symbolId);
    res.json(tick);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Server-Sent Events (SSE) 1-second real-time stream
app.get('/api/stream/:symbolId', (req, res) => {
  const symbolId = (req.params.symbolId || 'NIFTY').toUpperCase();
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let active = true;
  let inFlight = false;
  let lastClosedPush = 0;

  const pushTick = async (forceCheck = false) => {
    if (!active || inFlight || res.writableEnded) return;
    inFlight = true;
    try {
      const tick = await getFastLiveTick(symbolId);
      if (active && !res.writableEnded) {
        if (tick?.marketStatus?.isOpen || forceCheck || Date.now() - lastClosedPush >= 15000) {
          lastClosedPush = Date.now();
          res.write(`data: ${JSON.stringify(tick)}\n\n`);
        } else {
          res.write(': ping\n\n');
        }
      }
    } catch {
      // ignore transient error
    } finally {
      inFlight = false;
    }
  };

  pushTick(true);
  const timer = setInterval(() => {
    pushTick(false);
  }, 1000);

  req.on('close', () => {
    active = false;
    clearInterval(timer);
  });
});

// Fast live tick fallback endpoint (used when SSE stalls or reconnects)
app.get('/api/tick/:symbolId', async (req, res) => {
  try {
    const symbolId = (req.params.symbolId || 'NIFTY').toUpperCase();
    const tick = await getFastLiveTick(symbolId);
    res.json(tick);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to fetch live tick' });
  }
});

async function evaluateMarketSignal(symbolId, interval = '5m', force = false) {
  const sym = (symbolId || 'NIFTY').toUpperCase();
  const symbolConfig = SYMBOLS[sym] || SYMBOLS.NIFTY;

  const [snapshot, snapshot15m, news] = await Promise.all([
    getFullMarketSnapshot(sym, interval, force),
    interval === '15m'
      ? Promise.resolve(null)
      : getFullMarketSnapshot(sym, '15m', false).catch(() => null),
    getMarketNews(symbolConfig),
  ]);

  const niftyBase = sym === 'NIFTY' ? snapshot.spotPrice : SYMBOLS.NIFTY.basePrice;
  const globalMacro = await getGlobalMacroData(niftyBase, force);

  let signal = generateSignal({
    symbol: symbolConfig,
    spotPrice: snapshot.spotPrice,
    indicators: snapshot.indicators,
    indicators15m: snapshot15m ? snapshot15m.indicators : snapshot.indicators,
    optionChain: snapshot.optionChain,
    news,
    globalMacro,
  });

  // Also inspect the recommended Call/Put contract's OWN chart so we never buy a decaying/weak option!
  if (signal.recommendedContract) {
    try {
      const optChart = await getOptionContractChart(
        symbolConfig.id,
        signal.recommendedContract.strike,
        signal.recommendedContract.optionType,
        interval
      );
      const oi = optChart.indicators;
      const optLtp = optChart.meta?.ltp || signal.recommendedContract.entryPrice;
      const optChartBullish =
        optLtp >= oi.ema9 &&
        optLtp >= oi.vwap &&
        oi.rsi >= 50;

      signal.optionChartCheck = {
        contractName: optChart.contractName,
        ltp: optLtp,
        ema9: oi.ema9,
        ema21: oi.ema21,
        vwap: oi.vwap,
        rsi: oi.rsi,
        support: oi.support,
        resistance: oi.resistance,
        passed: optChartBullish,
      };

      signal.reasons.push({
        factor: 'Option Chart Check',
        bias: optChartBullish ? 'BULLISH' : 'BEARISH',
        detail: optChartBullish
          ? `${optChart.contractName} apna chart bhi strong hai (LTP ${optLtp} > EMA9 ${oi.ema9}, VWAP ${oi.vwap}, RSI ${oi.rsi})`
          : `${optChart.contractName} ka apna chart weak hai (LTP ${optLtp} < EMA9 ${oi.ema9} / VWAP ${oi.vwap}) — Premium decay risk!`,
      });

      if (!optChartBullish) {
        signal.action = 'WAIT';
        signal.optionType = null;
        signal.hindiSummary = `WAIT (Option Chart Weak): Spot setup dikh raha tha, lekin ${optChart.contractName} ka apna chart (LTP ${optLtp} vs EMA9 ${oi.ema9}, VWAP ${oi.ema9 ? oi.vwap : oi.vwap}, RSI ${oi.rsi}) weak hai — isliye loss se bachne ke liye abhi entry AVOID karein.`;
      } else {
        // Refine Option SL using the Option Chart's own Support, keeping at least -7% breathing room
        const chartSl = oi.support > 0 && oi.support < optLtp ? oi.support : signal.recommendedContract.stopLossPrice;
        signal.recommendedContract.stopLossPrice = Number(
          Math.min(optLtp * 0.93, Math.max(signal.recommendedContract.stopLossPrice, chartSl)).toFixed(2)
        );
        const pullBackRef = Math.max(oi.ema9 || 0, oi.vwap || 0);
        const breakoutRef =
          oi.resistance > optLtp && oi.resistance <= optLtp * 1.12
            ? Number(oi.resistance.toFixed(2))
            : Number((optLtp * 1.05).toFixed(2));
        signal.recommendedContract.breakoutEntryPrice = breakoutRef;
        if (pullBackRef > 0 && pullBackRef < optLtp) {
          const best = Number(pullBackRef.toFixed(2));
          signal.recommendedContract.bestEntryPrice = best;
          signal.recommendedContract.bestEntryTip = `${optChart.contractName} (LTP ₹${optLtp}): Dip par ₹${best} (EMA9/VWAP) par Buy karein, YA Breakout ₹${breakoutRef} ke UPAR nikalne par Buy karein! (SL: ₹${signal.recommendedContract.stopLossPrice})`;
        } else {
          signal.recommendedContract.bestEntryTip = `${optChart.contractName} (LTP ₹${optLtp}): ₹${breakoutRef} ke UPAR breakout par Buy karein, ya ₹${signal.recommendedContract.bestEntryPrice} ke dip par lein.`;
        }
        if (oi.resistance > optLtp * 1.08) {
          signal.recommendedContract.chartResistance = oi.resistance;
        }
      }
    } catch {
      // ignore option chart check error
    }
  }

  return { symbolConfig, snapshot, news, globalMacro, signal };
}

// Unified market + option chain + news + AI signal endpoint
app.get('/api/market/:symbolId', async (req, res) => {
  try {
    const symbolId = (req.params.symbolId || 'NIFTY').toUpperCase();
    const interval = req.query.interval || '5m';
    const force = req.query.force === '1';

    const { symbolConfig, snapshot, news, globalMacro, signal } =
      await evaluateMarketSignal(symbolId, interval, force);

    const nextDayOutlook = await buildNextDayOutlook({
      symbol: symbolConfig,
      spotPrice: snapshot.spotPrice,
      indicators: snapshot.indicators,
      optionChain: snapshot.optionChain,
      news,
      globalMacro,
      force,
    });

    res.json({
      ...snapshot,
      news,
      globalMacro,
      signal,
      nextDayOutlook,
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to fetch market data' });
  }
});

// Option Contract Candlestick Chart endpoint
app.get('/api/option-chart/:symbolId/:strike/:optionType', async (req, res) => {
  try {
    const { symbolId, strike, optionType } = req.params;
    const interval = req.query.interval || '5m';
    const data = await getOptionContractChart(symbolId, strike, optionType, interval);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load option chart' });
  }
});

// Sync local PC paper trading & bot state with the live Cloud server so PC & Mobile stay 100% identical
app.use(['/api/paper', '/api/bot'], async (req, res, next) => {
  if (!CLOUD_SYNC_URL) return next();
  try {
    const targetUrl = `${CLOUD_SYNC_URL}${req.originalUrl}`;
    const opts = {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(5000),
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      opts.body = JSON.stringify(req.body || {});
      if (req.originalUrl.startsWith('/api/bot/toggle')) {
        setBotConfig(req.body || {});
      }
    }
    const cloudRes = await fetch(targetUrl, opts);
    const data = await cloudRes.json();
    // Mirror cloud portfolio locally so getFastLiveTick / resolveOpenPositionLtps stays synced
    if (cloudRes.ok && data) {
      const pObj = data.portfolio || (data.positions && data.cashBalance != null ? data : null);
      if (pObj) {
        try {
          savePortfolio(pObj);
        } catch {
          // ignore mirror error
        }
      }
    }
    return res.status(cloudRes.status).json(data);
  } catch {
    return next(); // fallback to local if cloud unreachable
  }
});

// Paper trading endpoints
app.get('/api/paper/portfolio', (req, res) => {
  res.json(loadPortfolio());
});

app.post('/api/paper/order', (req, res) => {
  try {
    const result = placePaperOrder(req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/close', async (req, res) => {
  try {
    const { positionId, exitPrice, reason } = req.body;
    let finalExitPrice = Number(exitPrice);
    if (!Number.isFinite(finalExitPrice) || finalExitPrice <= 0) {
      const portfolio = loadPortfolio();
      const pos = portfolio.positions.find((p) => p.id === positionId);
      if (pos) {
        const liveLtp = await getOptionContractLtp(pos.symbol, pos.strike, pos.optionType);
        if (liveLtp && liveLtp > 0) finalExitPrice = liveLtp;
      }
    }
    const result = closePaperPosition(positionId, finalExitPrice, reason);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/update-sl', (req, res) => {
  try {
    const { positionId, newStopLoss } = req.body;
    const result = updateStopLoss(positionId, newStopLoss);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/reset', (req, res) => {
  try {
    const { balance } = req.body || {};
    const portfolio = resetPortfolio(balance || 100000);
    res.json(portfolio);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paper/sync', (req, res) => {
  try {
    const incoming = req.body;
    if (!incoming || !Array.isArray(incoming.positions) || incoming.cashBalance == null) {
      return res.status(400).json({ error: 'Invalid portfolio payload' });
    }
    savePortfolio(incoming);
    res.json({ ok: true, portfolio: loadPortfolio() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Health check endpoint for free 24/7 keep-alive pings (UptimeRobot / Cron)
app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString(), bot: getBotStatus() });
});

app.post('/api/bot/pc-heartbeat', (req, res) => {
  recordPcHeartbeat();
  if (req.body && (typeof req.body.autoBuyEnabled === 'boolean' || typeof req.body.autoProtectEnabled === 'boolean')) {
    setBotConfig(req.body);
  }
  res.json({ ok: true, pcOnline: true });
});

app.get('/api/bot/status', (req, res) => {
  res.json(getBotStatus());
});

app.post('/api/bot/toggle', (req, res) => {
  const { autoBuyEnabled, autoProtectEnabled, lots } = req.body || {};
  res.json(setBotConfig({ autoBuyEnabled, autoProtectEnabled, lots }));
});

// Serve built frontend in production
const distDir = path.join(__dirname, '..', 'dist');
app.use(express.static(distDir));
app.get(/^(?!\/api).*/, (req, res, next) => {
  const indexHtml = path.join(distDir, 'index.html');
  if (require('fs').existsSync(indexHtml)) {
    res.sendFile(indexHtml);
  } else {
    next();
  }
});

function startServer(port = process.env.PORT || 4000) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, () => {
      console.log(`OptiPulse API server running on http://localhost:${port}`);
      if (!CLOUD_SYNC_URL) {
        startAutoBot((sym, intv, frc) => evaluateMarketSignal(sym, intv, frc));
      } else {
        console.log(`Cloud-Sync ON -> PC & Mobile synced via ${CLOUD_SYNC_URL}`);
        // If Cloud restarted/redeployed with an older portfolio, push PC's newer portfolio to Cloud
        (async () => {
          try {
            const loc = loadPortfolio();
            const r = await fetch(`${CLOUD_SYNC_URL}/api/paper/portfolio`, {
              signal: AbortSignal.timeout(5000),
            });
            if (r.ok) {
              const cld = await r.json();
              const locTime = Date.parse(loc.updatedAt || 0) || 0;
              const cldTime = Date.parse(cld.updatedAt || 0) || 0;
              const locClosed = (loc.history || []).length;
              const cldClosed = (cld.history || []).length;
              if (locTime > cldTime || locClosed > cldClosed) {
                await fetch(`${CLOUD_SYNC_URL}/api/paper/sync`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(loc),
                  signal: AbortSignal.timeout(5000),
                });
                console.log('Restored newer local portfolio to Cloud.');
              }
            }
          } catch {
            // ignore
          }
        })();
        // PC runs its own Auto-Bot & tells Cloud to stand by while PC is ON
        const sendHeartbeat = () => {
          fetch(`${CLOUD_SYNC_URL}/api/bot/pc-heartbeat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
            signal: AbortSignal.timeout(4000),
          }).catch(() => {});
        };
        sendHeartbeat();
        setInterval(sendHeartbeat, 10000);

        const postCloud = (ep, body) =>
          fetch(`${CLOUD_SYNC_URL}${ep}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(5000),
          });
        startAutoBot((sym, intv, frc) => evaluateMarketSignal(sym, intv, frc), {
          onOrder: (payload) => postCloud('/api/paper/order', payload),
          onClose: (positionId, exitPrice, reason) =>
            postCloud('/api/paper/close', { positionId, exitPrice, reason }),
          onUpdateSl: (positionId, newStopLoss) =>
            postCloud('/api/paper/update-sl', { positionId, newStopLoss }),
        });
      }
      resolve({ app, server, port });
    });
    server.on('error', reject);
  });
}

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
