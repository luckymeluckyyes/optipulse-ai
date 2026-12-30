import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Clock,
  RefreshCw,
  Newspaper,
  Wallet,
  Activity,
  BarChart3,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  Pause,
  Play,
  Globe,
} from 'lucide-react';
import PriceChart from './components/PriceChart';

const INTERVALS = ['1m', '5m', '15m', '1h', '1d'];

export default function App() {
  const [symbols, setSymbols] = useState([]);
  const [selectedSymbol, setSelectedSymbol] = useState('NIFTY');
  const [interval, setIntervalVal] = useState('5m');
  const [market, setMarket] = useState(null);
  const [portfolio, setPortfolio] = useState(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lots, setLots] = useState(1);
  const [paperTab, setPaperTab] = useState('positions');
  const [autoProtect, setAutoProtect] = useState(false);
  const [autoBuyBot, setAutoBuyBot] = useState(false);
  const [botStatus, setBotStatus] = useState('Idle — Click Auto-Buy Bot to start scanning NIFTY, BANKNIFTY & SENSEX');
  const [toast, setToast] = useState(null);
  const [optionChartModal, setOptionChartModal] = useState(null);
  const [optionChartLoading, setOptionChartLoading] = useState(false);
  const [optInterval, setOptInterval] = useState('5m');
  const lastKnownLtpsRef = useRef({});
  const autoActionBusyRef = useRef(new Set());
  const slBreachRef = useRef({});
  const botCooldownRef = useRef({});

  const fetchOptionChartData = async (symbol, strike, optionType, targetInterval) => {
    const res = await fetch(`/api/option-chart/${symbol}/${strike}/${optionType}?interval=${targetInterval}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to load option chart');
    return data;
  };

  const openOptionChart = async ({ symbol, strike, optionType, entryPrice, targetPrice, stopLossPrice }) => {
    setOptInterval(interval);
    setOptionChartLoading(true);
    setOptionChartModal({
      contractName: `${symbol} ${strike} ${optionType}`,
      symbol,
      strike,
      optionType,
      entryPrice,
      targetPrice,
      stopLossPrice,
      data: null,
    });
    try {
      const data = await fetchOptionChartData(symbol, strike, optionType, interval);
      setOptionChartModal((prev) => (prev ? { ...prev, data } : null));
    } catch (err) {
      showToast(err.message, 'error');
      setOptionChartModal(null);
    } finally {
      setOptionChartLoading(false);
    }
  };

  // Live-to-live 5s refresh & interval switching when Call/Put Option Chart Modal is open
  useEffect(() => {
    if (!optionChartModal) return;
    let active = true;
    const refreshOpt = async () => {
      try {
        const data = await fetchOptionChartData(
          optionChartModal.symbol,
          optionChartModal.strike,
          optionChartModal.optionType,
          optInterval
        );
        if (active) {
          setOptionChartModal((prev) => (prev ? { ...prev, data } : null));
        }
      } catch {
        // ignore transient refresh error
      }
    };
    const timer = setInterval(refreshOpt, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [optionChartModal?.symbol, optionChartModal?.strike, optionChartModal?.optionType, optInterval]);

  // 700ms live LTP tick update inside Option Chart Modal (matches TradingView real-time candle movement)
  useEffect(() => {
    if (!optionChartModal?.data || !market) return;
    let liveOptLtp = null;
    if (market.symbol?.id === optionChartModal.symbol && market.optionChain?.allRowsMap) {
      const row = market.optionChain.allRowsMap[String(Number(optionChartModal.strike))];
      if (row) {
        liveOptLtp = optionChartModal.optionType === 'CE' ? row.ce : row.pe;
      }
    }
    if (!liveOptLtp || liveOptLtp <= 0) return;

    const intervalSecMap = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '1d': 86400 };
    const bucketSec = intervalSecMap[optInterval] || 300;
    const nowBucket = Math.floor(Date.now() / 1000 / bucketSec) * bucketSec;

    setOptionChartModal((prev) => {
      if (!prev?.data?.candles?.length) return prev;
      const nextCandles = [...prev.data.candles];
      const last = { ...nextCandles[nextCandles.length - 1] };
      if (nowBucket > last.time && market.marketStatus?.isOpen && optInterval !== '1d') {
        nextCandles.push({
          time: nowBucket,
          open: liveOptLtp,
          high: liveOptLtp,
          low: liveOptLtp,
          close: liveOptLtp,
          volume: 0,
        });
      } else {
        last.close = liveOptLtp;
        if (liveOptLtp > last.high) last.high = liveOptLtp;
        if (liveOptLtp < last.low) last.low = liveOptLtp;
        nextCandles[nextCandles.length - 1] = last;
      }
      return {
        ...prev,
        data: {
          ...prev.data,
          meta: { ...prev.data.meta, ltp: liveOptLtp },
          candles: nextCandles,
        },
      };
    });
  }, [market?.optionChain, market?.spotPrice]);

  const showToast = (msg, type = 'info') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  const fetchSymbols = useCallback(async () => {
    try {
      const res = await fetch('/api/symbols');
      const data = await res.json();
      setSymbols(data);
    } catch {
      // ignore
    }
  }, []);

  const fetchMarket = useCallback(
    async (silent = false, force = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetch(
          `/api/market/${selectedSymbol}?interval=${interval}${force ? '&force=1' : ''}`
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Error fetching market');
        setMarket((prev) => {
          // On background silent refresh, keep fresher SSE spot/optionChain if already loaded
          if (silent && prev && prev.symbol?.id === data.symbol?.id) {
            const keepPrevChain =
              prev.optionChain?.source === 'GROWW_LIVE' &&
              data.optionChain?.source !== 'GROWW_LIVE';
            return {
              ...data,
              spotPrice: data.spotPrice ?? prev.spotPrice,
              change: data.change ?? prev.change,
              changePct: data.changePct ?? prev.changePct,
              optionChain: keepPrevChain
                ? prev.optionChain
                : data.optionChain || prev.optionChain,
              positionLtps: { ...(prev.positionLtps || {}), ...(data.positionLtps || {}) },
              istTime: data.istTime || prev.istTime,
            };
          }
          return data;
        });
      } catch (err) {
        if (!silent) showToast(err.message, 'error');
      } finally {
        setLoading(false);
      }
    },
    [selectedSymbol, interval]
  );

  const fetchPortfolio = useCallback(async () => {
    try {
      const res = await fetch('/api/paper/portfolio');
      const data = await res.json();
      setPortfolio(data);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchSymbols();
    fetchPortfolio();
  }, [fetchSymbols, fetchPortfolio]);

  useEffect(() => {
    fetchMarket(false);
  }, [fetchMarket]);

  useEffect(() => {
    if (!autoRefresh) return;

    let lastTickAt = Date.now();
    let es = null;

    const applyTick = (tick) => {
      lastTickAt = Date.now();
      setMarket((prev) => {
        if (!prev || prev.symbol?.id !== tick.symbolId) return prev;
        const nextSpot = tick.spotPrice ?? prev.spotPrice;
        const nextCandles = [...(prev.candles || [])];
        const intervalSecMap = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600 };
        const bucketSec = intervalSecMap[interval];
        if (nextCandles.length > 0 && tick.spotPrice != null) {
          const last = { ...nextCandles[nextCandles.length - 1] };
          const nowBucket = bucketSec ? Math.floor(Date.now() / 1000 / bucketSec) * bucketSec : last.time;
          if (bucketSec && nowBucket > last.time && tick.marketStatus?.isOpen) {
            nextCandles.push({
              time: nowBucket,
              open: nextSpot,
              high: nextSpot,
              low: nextSpot,
              close: nextSpot,
              volume: 0,
            });
          } else {
            last.close = nextSpot;
            if (nextSpot > last.high) last.high = nextSpot;
            if (nextSpot < last.low) last.low = nextSpot;
            nextCandles[nextCandles.length - 1] = last;
          }
        }
        const nextChain =
          tick.optionChain?.source === 'GROWW_LIVE'
            ? tick.optionChain
            : prev.optionChain;
        return {
          ...prev,
          spotPrice: nextSpot,
          change: tick.change ?? prev.change,
          changePct: tick.changePct ?? prev.changePct,
          optionChain: nextChain,
          positionLtps: { ...(prev.positionLtps || {}), ...(tick.positionLtps || {}) },
          marketStatus: tick.marketStatus || prev.marketStatus,
          istTime: tick.istTime || prev.istTime,
          candles: nextCandles,
        };
      });
    };

    const connectStream = () => {
      if (es) es.close();
      es = new EventSource(`/api/stream/${selectedSymbol}`);
      es.onmessage = (evt) => {
        try {
          applyTick(JSON.parse(evt.data));
        } catch {
          // ignore parse error
        }
      };
      es.onerror = () => {
        if (es?.readyState === 2) {
          setTimeout(connectStream, 1500);
        }
      };
    };

    connectStream();

    // Watchdog: if SSE stalls (>2.5s without tick), poll /api/tick directly & reconnect if closed
    const watchdogTimer = setInterval(async () => {
      if (Date.now() - lastTickAt > 2500) {
        try {
          const res = await fetch(`/api/tick/${selectedSymbol}`);
          if (res.ok) applyTick(await res.json());
        } catch {
          // ignore transient error
        }
        if (!es || es.readyState === 2) {
          connectStream();
        }
      }
    }, 2500);

    const fullTimer = setInterval(() => {
      fetchMarket(true, true);
    }, 8000);

    return () => {
      if (es) es.close();
      clearInterval(watchdogTimer);
      clearInterval(fullTimer);
    };
  }, [autoRefresh, selectedSymbol, interval, fetchMarket]);

  const handlePaperBuy = async ({ strike, optionType, price, targetPrice, stopLossPrice }) => {
    if (!market) return;
    try {
      const res = await fetch('/api/paper/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: market.symbol.id,
          strike,
          optionType,
          lots,
          lotSize: market.symbol.lotSize,
          entryPrice: price,
          targetPrice,
          stopLossPrice,
          currencySymbol: market.symbol.currencySymbol,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Order failed');
      setPortfolio(data.portfolio);
      setPaperTab('positions');
      fetchMarket(true, true);
      showToast(
        `Paper Order Placed: ${market.symbol.id} ${strike} ${optionType} (${lots} Lot)`,
        'success'
      );
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleClosePosition = async (pos, currentLtp) => {
    try {
      const res = await fetch('/api/paper/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          positionId: pos.id,
          exitPrice: currentLtp,
          reason: 'MANUAL_EXIT',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Close failed');
      setPortfolio(data.portfolio);
      showToast(
        `Squared off ${pos.contractName} | Net P&L: ${data.closedTrade.pnl >= 0 ? '+' : ''}${
          pos.currencySymbol
        }${data.closedTrade.pnl} (Charges: ₹${data.closedTrade.charges?.totalCharges || 0})`,
        data.closedTrade.pnl >= 0 ? 'success' : 'error'
      );
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleResetWallet = async () => {
    try {
      const res = await fetch('/api/paper/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ balance: 100000 }),
      });
      const data = await res.json();
      setPortfolio(data);
      showToast('Paper trading wallet reset to ₹1,00,000', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleUpdateStopLoss = async (positionId, newStopLoss) => {
    try {
      const res = await fetch('/api/paper/update-sl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ positionId, newStopLoss }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update SL');
      setPortfolio(data.portfolio);
      showToast(`Trailing SL updated to ₹${newStopLoss}`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const getPositionAdvice = (pos, ltp) => {
    const pnlPct = pos.entryPrice > 0 ? ((ltp - pos.entryPrice) / pos.entryPrice) * 100 : 0;
    const isSameSymbol = market?.symbol?.id === pos.symbol;
    const trendFlipped =
      isSameSymbol &&
      ((pos.optionType === 'CE' && sig?.action === 'BUY_PUT') ||
        (pos.optionType === 'PE' && sig?.action === 'BUY_CALL'));

    if (ltp <= pos.stopLossPrice) {
      return { badge: 'SL HIT - EXIT NOW', cls: 'badge-red', trailSl: null, tip: 'Stop Loss hit! Turant Square Off karein.' };
    }
    if (pnlPct >= 35 || ltp >= pos.targetPrice * 1.12) {
      return { badge: 'TARGET 2 HIT - EXIT', cls: 'badge-green', trailSl: null, tip: 'Full profit book karke exit karein!' };
    }
    if (trendFlipped) {
      return { badge: 'TREND REVERSAL - EXIT', cls: 'badge-red', trailSl: null, tip: 'Market opposite turn ho raha hai, profit/capital bachane ke liye exit karein.' };
    }
    const ladder = [
      { hit: 10, lock: 2, label: 'T1 (+10%) -> SL Cost+2%' },
      { hit: 18, lock: 10, label: 'T2 (+18%) -> SL T1 (+10%)' },
      { hit: 28, lock: 18, label: 'T3 (+28%) -> SL T2 (+18%)' },
      { hit: 40, lock: 28, label: 'T4 (+40%) -> SL T3 (+28%)' },
      { hit: 55, lock: 40, label: 'T5 (+55%) -> SL T4 (+40%)' },
      { hit: 70, lock: 55, label: 'T6 (+70%) -> SL T5 (+55%)' },
      { hit: 90, lock: 70, label: 'T7 (+90%) -> SL T6 (+70%)' },
    ];
    for (let i = ladder.length - 1; i >= 0; i--) {
      if (pnlPct >= ladder[i].hit) {
        const lockSl = Number((pos.entryPrice * (1 + ladder[i].lock / 100)).toFixed(2));
        const canTrail = lockSl > pos.stopLossPrice;
        return {
          badge: canTrail ? `AUTO TRAIL SL -> ₹${lockSl}` : `PROFIT LOCKED +${ladder[i].lock}% (HOLD)`,
          cls: 'badge-green',
          trailSl: canTrail ? lockSl : null,
          tip: ladder[i].label,
        };
      }
    }
    return { badge: 'HOLD (SL ACTIVE)', cls: 'badge-amber', trailSl: null, tip: 'Trade active hai, SL par dhyan rakhein.' };
  };

  // Lookup live option LTP for open positions across ANY symbol, preserving last valid LTP on transient blips
  const getLiveLtp = (pos) => {
    const serverLtp = market?.positionLtps?.[pos.id];
    if (serverLtp && serverLtp > 0) {
      lastKnownLtpsRef.current[pos.id] = serverLtp;
      return serverLtp;
    }
    if (market && pos.symbol === market.symbol?.id) {
      const mapEntry = market.optionChain?.allRowsMap?.[String(Number(pos.strike))];
      if (mapEntry) {
        const mappedLtp = pos.optionType === 'CE' ? mapEntry.ce : mapEntry.pe;
        if (mappedLtp > 0) {
          lastKnownLtpsRef.current[pos.id] = mappedLtp;
          return mappedLtp;
        }
      }
      const row = market.optionChain?.rows?.find((r) => r.strike === pos.strike);
      if (row) {
        const ltp = pos.optionType === 'CE' ? row.ce.ltp : row.pe.ltp;
        if (ltp > 0) {
          lastKnownLtpsRef.current[pos.id] = ltp;
          return ltp;
        }
      }
    }
    return lastKnownLtpsRef.current[pos.id] || pos.entryPrice;
  };

  const estimateGrowwCharges = (symbol, buyVal, sellVal) => {
    const isBse = String(symbol || '').toUpperCase() === 'SENSEX';
    const turnover = buyVal + sellVal;
    const brokerage = 40;
    const stt = sellVal * 0.001;
    const exch = turnover * (isBse ? 0.0000325 : 0.0003503);
    const sebi = turnover * 0.000001;
    const stamp = buyVal * 0.00003;
    const ipft = isBse ? 0 : turnover * 0.000005;
    const gst = (brokerage + exch + sebi + ipft) * 0.18;
    return Number((brokerage + stt + exch + sebi + stamp + ipft + gst).toFixed(2));
  };

  const openPositions = portfolio?.positions || [];
  const history = portfolio?.history || [];

  const totalUnrealizedPnl = openPositions.reduce((sum, pos) => {
    const ltp = getLiveLtp(pos);
    const gross = (ltp - pos.entryPrice) * pos.qty;
    const estChg = estimateGrowwCharges(pos.symbol, pos.invested, ltp * pos.qty);
    return sum + (gross - estChg);
  }, 0);

  const openPositionsNetValue = openPositions.reduce((sum, pos) => {
    const ltp = getLiveLtp(pos);
    const estChg = estimateGrowwCharges(pos.symbol, pos.invested, ltp * pos.qty);
    return sum + (ltp * pos.qty - estChg);
  }, 0);

  const finalNetBalance = Number(
    ((portfolio?.cashBalance || 0) + openPositionsNetValue).toFixed(2)
  );
  const netBalanceDiff = Number(
    (finalNetBalance - (portfolio?.initialBalance || 100000)).toFixed(2)
  );

  const totalRealizedPnl = history.reduce((sum, t) => sum + t.pnl, 0);
  const totalChargesPaid = history.reduce(
    (sum, t) => sum + (t.charges?.totalCharges || 0),
    0
  );
  const wins = history.filter((t) => t.pnl > 0).length;
  const losses = history.filter((t) => t.pnl < 0).length;
  const winRate = history.length > 0 ? Math.round((wins / history.length) * 100) : 0;

  // Van K. Tharp Expectancy: (Win% * AvgWin) - (Loss% * AvgLoss)
  const avgWin = wins > 0 ? history.filter((t) => t.pnl > 0).reduce((s, t) => s + t.pnl, 0) / wins : 0;
  const avgLoss = losses > 0 ? Math.abs(history.filter((t) => t.pnl < 0).reduce((s, t) => s + t.pnl, 0) / losses) : 0;
  const expectancy =
    history.length > 0
      ? Number((((wins / history.length) * avgWin) - ((losses / history.length) * avgLoss)).toFixed(2))
      : 0;

  const formatIstDate = (iso) => {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

  const formatIstTime = (iso) => {
    if (!iso) return '—';
    return new Date(iso).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  };

  // Group realized Net P&L by IST date for Day Total P&L
  const dailyPnlMap = history.reduce((acc, t) => {
    const dayKey = formatIstDate(t.closedAt || t.openedAt);
    if (!acc[dayKey]) acc[dayKey] = { pnl: 0, count: 0 };
    acc[dayKey].pnl = Number((acc[dayKey].pnl + (t.pnl || 0)).toFixed(2));
    acc[dayKey].count += 1;
    return acc;
  }, {});

  const todayIstKey = formatIstDate(new Date().toISOString());
  const todayNetPnl = dailyPnlMap[todayIstKey]?.pnl || 0;
  const maxDailyLossLimit = -Math.round((portfolio?.initialBalance || 100000) * 0.03); // -3% Market Wizards daily circuit breaker
  const dailyLimitHit = todayNetPnl <= maxDailyLossLimit;

  // Van K. Tharp 2% Max Account Risk Position Sizing for recommended contract
  const getSafeLots = (contract, lotSize) => {
    if (!contract || !lotSize) return 1;
    const riskPerUnit = Math.max(1, contract.entryPrice - contract.stopLossPrice);
    const riskPerLot = riskPerUnit * lotSize;
    const maxRisk = Math.max(1000, finalNetBalance * 0.02);
    return Math.max(1, Math.min(10, Math.floor(maxRisk / riskPerLot)));
  };

  // Sync with Cloud/Server-Side Auto-Bot & Auto-Protect (works even when PC is off / mobile browser closed)
  useEffect(() => {
    const syncBotAndPortfolio = async () => {
      try {
        const [bRes, pRes] = await Promise.all([
          fetch('/api/bot/status'),
          fetch('/api/paper/portfolio'),
        ]);
        if (bRes.ok) {
          const bData = await bRes.json();
          setAutoBuyBot(Boolean(bData.autoBuyEnabled));
          setAutoProtect(Boolean(bData.autoProtectEnabled));
          const latestEvent = bData.recentEvents?.[0] ? ` | Last: ${bData.recentEvents[0]}` : '';
          setBotStatus(`${bData.statusText}${latestEvent}`);
        }
        if (pRes.ok) {
          const pData = await pRes.json();
          setPortfolio(pData);
        }
      } catch {
        // ignore transient sync error
      }
    };

    syncBotAndPortfolio();
    const syncTimer = setInterval(syncBotAndPortfolio, 2500);
    return () => clearInterval(syncTimer);
  }, []);

  const sig = market?.signal;
  const signalClass =
    sig?.action === 'BUY_CALL' ? 'call' : sig?.action === 'BUY_PUT' ? 'put' : 'wait';

  return (
    <div className="app-shell">
      {toast && (
        <div
          style={{
            position: 'fixed',
            bottom: 20,
            right: 20,
            zIndex: 999,
            padding: '10px 16px',
            borderRadius: 10,
            background: toast.type === 'error' ? '#7f1d1d' : '#064e3b',
            border: `1px solid ${toast.type === 'error' ? '#ef4444' : '#10b981'}`,
            color: '#fff',
            fontWeight: 600,
            boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
          }}
        >
          {toast.msg}
        </div>
      )}

      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">OP</div>
          <div>
            <h1>OptiPulse AI</h1>
            <span>Live Put/Call Signals & Paper Trading Terminal</span>
          </div>
        </div>

        <div className="controls-row">
          <select
            value={selectedSymbol}
            onChange={(e) => setSelectedSymbol(e.target.value)}
          >
            {symbols.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id} — {s.name}
              </option>
            ))}
          </select>

          <select
            value={interval}
            onChange={(e) => setIntervalVal(e.target.value)}
          >
            {INTERVALS.map((iv) => (
              <option key={iv} value={iv}>
                {iv} Chart
              </option>
            ))}
          </select>

          {market && (
            <div className="spot-box">
              <span className="spot-price">
                {market.symbol.currencySymbol}
                {market.spotPrice.toLocaleString()}
              </span>
              <span className={market.change >= 0 ? 'pos' : 'neg'}>
                {market.change >= 0 ? '+' : ''}
                {market.change} ({market.changePct}%)
              </span>
            </div>
          )}

          {market && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span
                className={`badge ${
                  market.spotSource !== 'OFFLINE' ? 'badge-green' : 'badge-amber'
                }`}
                title={`Groww: ${market.verification?.growwSpot ?? 'N/A'} | Yahoo: ${market.verification?.yahooSpot ?? 'N/A'} | Moneycontrol: ${market.verification?.moneycontrolSpot ?? 'N/A'}`}
              >
                Spot: {market.spotSource}
              </span>
              <span
                className={`badge ${
                  market.optionChain?.source === 'GROWW_LIVE' ? 'badge-green' : 'badge-amber'
                }`}
                title="Live Option Chain Source"
              >
                Chain: {market.optionChain?.source === 'GROWW_LIVE' ? 'GROWW LIVE' : 'MODEL'}
              </span>
              {market.marketStatus && (
                <span
                  className={`badge ${
                    market.marketStatus.isOpen ? 'badge-green' : 'badge-amber'
                  }`}
                >
                  {market.marketStatus.label}
                </span>
              )}
              <span className="badge badge-blue" title="Current IST Time">
                IST: {market.istTime}
              </span>
            </div>
          )}

          <button
            className="btn"
            onClick={() => setAutoRefresh((v) => !v)}
            title="Toggle 4s live polling"
          >
            {autoRefresh ? <Pause size={14} /> : <Play size={14} />}
            {autoRefresh ? 'Live ON' : 'Paused'}
          </button>

          <button className="btn" onClick={() => fetchMarket(false, true)}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
            Refresh
          </button>
        </div>
      </header>

      {/* Global Cues & Macro Radar */}
      {market?.globalMacro && (
        <section className="macro-bar">
          <div className="panel-header">
            <div className="panel-title">
              <Globe size={15} color="#06b6d4" />
              Global Cues, GIFT Nifty, US Futures, Brent Crude, Rupee & FII/DII
            </div>
            <span
              className={`badge ${
                market.globalMacro.macroBias === 'BULLISH'
                  ? 'badge-green'
                  : market.globalMacro.macroBias === 'BEARISH'
                  ? 'badge-red'
                  : 'badge-amber'
              }`}
            >
              Global Bias: {market.globalMacro.macroBias} (Score: {market.globalMacro.globalScore})
            </span>
          </div>
          <div className="macro-grid">
            {market.globalMacro.giftNifty && (
              <div className="macro-chip">
                <label>GIFT Nifty (Cue)</label>
                <div className="macro-chip-row">
                  <span>{market.globalMacro.giftNifty.price}</span>
                  <span className={market.globalMacro.giftNifty.changePct >= 0 ? 'pos' : 'neg'}>
                    {market.globalMacro.giftNifty.changePct >= 0 ? '+' : ''}
                    {market.globalMacro.giftNifty.changePct}%
                  </span>
                </div>
              </div>
            )}
            {[
              ...(market.globalMacro.usFutures || []),
              ...(market.globalMacro.usIndices || []),
              ...(market.globalMacro.asia || []),
              market.globalMacro.brentCrude,
              market.globalMacro.rupee,
            ]
              .filter(Boolean)
              .map((item) => (
                <div key={item.symbol} className="macro-chip">
                  <label>{item.label}</label>
                  <div className="macro-chip-row">
                    <span>{item.price.toLocaleString()}</span>
                    <span className={item.changePct >= 0 ? 'pos' : 'neg'}>
                      {item.changePct >= 0 ? '+' : ''}
                      {item.changePct}%
                    </span>
                  </div>
                </div>
              ))}
            {market.globalMacro.fiiDii && (
              <>
                <div className="macro-chip">
                  <label>FII Net ({market.globalMacro.fiiDii.date})</label>
                  <div className="macro-chip-row">
                    <span className={market.globalMacro.fiiDii.fiiNet >= 0 ? 'pos' : 'neg'}>
                      {market.globalMacro.fiiDii.fiiNet >= 0 ? '+' : ''}₹
                      {market.globalMacro.fiiDii.fiiNet} Cr
                    </span>
                  </div>
                </div>
                <div className="macro-chip">
                  <label>DII Net ({market.globalMacro.fiiDii.date})</label>
                  <div className="macro-chip-row">
                    <span className={market.globalMacro.fiiDii.diiNet >= 0 ? 'pos' : 'neg'}>
                      {market.globalMacro.fiiDii.diiNet >= 0 ? '+' : ''}₹
                      {market.globalMacro.fiiDii.diiNet} Cr
                    </span>
                  </div>
                </div>
              </>
            )}
          </div>
        </section>
      )}

      {/* Next-Day Market Outlook & All Sectors Box */}
      {market?.nextDayOutlook && (
        <section className="macro-bar" style={{ borderColor: 'rgba(59,130,246,0.4)' }}>
          <div className="panel-header">
            <div className="panel-title">
              <TrendingUp size={16} color="#3b82f6" />
              Next-Day Outlook & All Sectors Analysis ({market.symbol.id})
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <span
                className={`badge ${
                  market.nextDayOutlook.bias.includes('BULLISH')
                    ? 'badge-green'
                    : market.nextDayOutlook.bias.includes('BEARISH')
                    ? 'badge-red'
                    : 'badge-amber'
                }`}
              >
                {market.nextDayOutlook.bias} ({market.nextDayOutlook.confidence}%)
              </span>
              <span className="badge badge-blue">
                Sectors: {market.nextDayOutlook.greenSectors} Green / {market.nextDayOutlook.redSectors} Red
              </span>
            </div>
          </div>

          <div className="contract-strip" style={{ justifyContent: 'space-between' }}>
            <div className="contract-metric">
              <label>Expected Next-Day Move</label>
              <strong
                className={
                  market.nextDayOutlook.bias.includes('BULLISH')
                    ? 'pos'
                    : market.nextDayOutlook.bias.includes('BEARISH')
                    ? 'neg'
                    : ''
                }
              >
                {market.nextDayOutlook.directionText}
              </strong>
            </div>
            <div className="contract-metric">
              <label>Projected Range</label>
              <strong>
                {market.nextDayOutlook.projectedLow.toLocaleString()} –{' '}
                {market.nextDayOutlook.projectedHigh.toLocaleString()}
              </strong>
            </div>
            <div className="contract-metric">
              <label>14-Day Avg Move (ATR)</label>
              <strong>±{market.nextDayOutlook.dailyAtr} pts</strong>
            </div>
            <div style={{ flex: '1 1 340px', fontSize: 12, color: '#cbd5e1' }}>
              {market.nextDayOutlook.summary}
            </div>
          </div>

          <div className="macro-grid">
            {market.nextDayOutlook.sectors?.map((sec) => (
              <div key={sec.symbol} className="macro-chip">
                <label>{sec.name}</label>
                <div className="macro-chip-row">
                  <span>{sec.price.toLocaleString()}</span>
                  <span className={sec.changePct >= 0 ? 'pos' : 'neg'}>
                    {sec.changePct >= 0 ? '+' : ''}
                    {sec.changePct}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Hero Signal Card */}
      {sig && (
        <section className={`signal-card ${signalClass}`}>
          <div>
            <div className="signal-headline">
              {sig.action === 'BUY_CALL' && (
                <TrendingUp size={28} color="#10b981" />
              )}
              {sig.action === 'BUY_PUT' && (
                <TrendingDown size={28} color="#ef4444" />
              )}
              {sig.action === 'WAIT' && <Clock size={28} color="#f59e0b" />}

              <span
                className={`signal-action ${
                  sig.action === 'BUY_CALL'
                    ? 'pos'
                    : sig.action === 'BUY_PUT'
                    ? 'neg'
                    : ''
                }`}
              >
                {sig.action === 'BUY_CALL'
                  ? 'BUY CALL (CE)'
                  : sig.action === 'BUY_PUT'
                  ? 'BUY PUT (PE)'
                  : 'WAIT — NO CLEAR TRADE'}
              </span>

              <span
                className={`badge ${
                  sig.action === 'BUY_CALL'
                    ? 'badge-green'
                    : sig.action === 'BUY_PUT'
                    ? 'badge-red'
                    : 'badge-amber'
                }`}
              >
                {sig.confidence}% Confidence (Score: {sig.score})
              </span>
              {sig.isExpiryDay && (
                <span className="badge badge-red">
                  EXPIRY DAY (Theta Risk — Use ITM)
                </span>
              )}
              {sig.isLockedSignal && (
                <span className="badge badge-blue">
                  SIGNAL LOCKED (No Flip)
                </span>
              )}
            </div>

            <p className="signal-summary">{sig.hindiSummary}</p>

            {sig.recommendedContract ? (
              <div className="contract-strip">
                <div className="contract-metric">
                  <label>Recommended</label>
                  <strong>{sig.recommendedContract.contractName}</strong>
                </div>
                <div className="contract-metric">
                  <label>Current LTP</label>
                  <strong>
                    {market.symbol.currencySymbol}
                    {sig.recommendedContract.entryPrice}
                  </strong>
                </div>
                {sig.recommendedContract.bestEntryPrice && (
                  <div className="contract-metric">
                    <label style={{ color: '#06b6d4' }}>Best Entry (Dip)</label>
                    <strong style={{ color: '#06b6d4' }}>
                      {market.symbol.currencySymbol}
                      {sig.recommendedContract.bestEntryPrice}
                    </strong>
                  </div>
                )}
                {sig.recommendedContract.breakoutEntryPrice && (
                  <div className="contract-metric">
                    <label style={{ color: '#f59e0b' }}>Breakout Above</label>
                    <strong style={{ color: '#f59e0b' }}>
                      {market.symbol.currencySymbol}
                      {sig.recommendedContract.breakoutEntryPrice}
                    </strong>
                  </div>
                )}
                <div className="contract-metric">
                  <label>T1 (+10%)</label>
                  <strong className="pos">
                    {market.symbol.currencySymbol}
                    {sig.recommendedContract.targetPrice}
                  </strong>
                </div>
                <div className="contract-metric">
                  <label>T2 (+18%)</label>
                  <strong className="pos">
                    {market.symbol.currencySymbol}
                    {sig.recommendedContract.target2Price}
                  </strong>
                </div>
                {sig.recommendedContract.target3Price && (
                  <div className="contract-metric">
                    <label>T3 (+28%)</label>
                    <strong className="pos">
                      {market.symbol.currencySymbol}
                      {sig.recommendedContract.target3Price}
                    </strong>
                  </div>
                )}
                {sig.recommendedContract.target4Price && (
                  <div className="contract-metric">
                    <label>T4 (+40%)</label>
                    <strong className="pos">
                      {market.symbol.currencySymbol}
                      {sig.recommendedContract.target4Price}
                    </strong>
                  </div>
                )}
                <div className="contract-metric">
                  <label>Strict SL (-10%)</label>
                  <strong className="neg">
                    {market.symbol.currencySymbol}
                    {sig.recommendedContract.stopLossPrice}
                  </strong>
                </div>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                  <button
                    className="btn"
                    onClick={() =>
                      openOptionChart({
                        symbol: market.symbol.id,
                        strike: sig.recommendedContract.strike,
                        optionType: sig.recommendedContract.optionType,
                        entryPrice: sig.recommendedContract.entryPrice,
                        targetPrice: sig.recommendedContract.targetPrice,
                        stopLossPrice: sig.recommendedContract.stopLossPrice,
                      })
                    }
                  >
                    <BarChart3 size={14} /> View Option Chart
                  </button>
                  <button
                    className={`btn ${
                      sig.optionType === 'CE' ? 'btn-green' : 'btn-red'
                    }`}
                    onClick={() =>
                      handlePaperBuy({
                        strike: sig.recommendedContract.strike,
                        optionType: sig.recommendedContract.optionType,
                        price: sig.recommendedContract.entryPrice,
                        targetPrice: sig.recommendedContract.targetPrice,
                        stopLossPrice: sig.recommendedContract.stopLossPrice,
                      })
                    }
                  >
                    Paper Buy {sig.recommendedContract.optionType} ({lots} Lot)
                  </button>
                </div>
              </div>
            ) : (
              <div className="contract-strip">
                <AlertTriangle size={16} color="#f59e0b" />
                <span style={{ color: '#94a3b8' }}>
                  Signals mixed hain. Breakout ya PCR shift ka wait karein, ya niche Option Chain se manual paper trade karein.
                </span>
              </div>
            )}

            {sig.recommendedContract?.bestEntryTip && (
              <div
                style={{
                  marginTop: 8,
                  padding: '7px 10px',
                  borderRadius: 8,
                  background: 'rgba(6, 182, 212, 0.1)',
                  border: '1px solid rgba(6, 182, 212, 0.35)',
                  color: '#67e8f9',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                Best Entry Tip: {sig.recommendedContract.bestEntryTip}
              </div>
            )}

            {sig.spotPlan && (
              <div className="contract-strip" style={{ marginTop: 8 }}>
                <div className="contract-metric">
                  <label>Spot Entry Zone</label>
                  <strong>{sig.spotPlan.entryZone}</strong>
                </div>
                <div className="contract-metric">
                  <label>Spot Target 1</label>
                  <strong className="pos">{sig.spotPlan.target1}</strong>
                </div>
                <div className="contract-metric">
                  <label>Spot Target 2</label>
                  <strong className="pos">{sig.spotPlan.target2}</strong>
                </div>
                <div className="contract-metric">
                  <label>Spot Stop Loss</label>
                  <strong className="neg">{sig.spotPlan.stopLoss}</strong>
                </div>
                {sig.recommendedContract?.riskReward && (
                  <div className="contract-metric">
                    <label>Risk : Reward</label>
                    <strong style={{ color: '#06b6d4' }}>
                      {sig.recommendedContract.riskReward}
                    </strong>
                  </div>
                )}
              </div>
            )}

            {sig.entryTriggers && (
              <div className="reasons-grid" style={{ marginTop: 8 }}>
                <div className="reason-item" style={{ borderColor: 'rgba(16,185,129,0.35)' }}>
                  <div className="reason-top">
                    <span className="pos">CALL (CE) Entry Trigger</span>
                  </div>
                  <div className="reason-detail">{sig.entryTriggers.callEntry}</div>
                </div>
                <div className="reason-item" style={{ borderColor: 'rgba(239,68,68,0.35)' }}>
                  <div className="reason-top">
                    <span className="neg">PUT (PE) Entry Trigger</span>
                  </div>
                  <div className="reason-detail">{sig.entryTriggers.putEntry}</div>
                </div>
              </div>
            )}
          </div>

          <div className="reasons-grid">
            {sig.reasons.map((r, i) => (
              <div key={i} className="reason-item">
                <div className="reason-top">
                  <span>{r.factor}</span>
                  <span
                    className={`badge ${
                      r.bias === 'BULLISH'
                        ? 'badge-green'
                        : r.bias === 'BEARISH'
                        ? 'badge-red'
                        : 'badge-amber'
                    }`}
                  >
                    {r.bias}
                  </span>
                </div>
                <div className="reason-detail">{r.detail}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Main Grid: Chart + Option Chain */}
      <div className="main-grid">
        {/* Chart Panel */}
        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">
              <BarChart3 size={16} color="#3b82f6" />
              {market?.symbol?.name || selectedSymbol} Chart
              <select
                value={interval}
                onChange={(e) => setIntervalVal(e.target.value)}
                style={{
                  background: '#0f172a',
                  color: '#e2e8f0',
                  border: '1px solid #334155',
                  borderRadius: 6,
                  padding: '2px 8px',
                  fontSize: 12,
                  marginLeft: 6,
                  cursor: 'pointer',
                }}
              >
                <option value="1m">1m</option>
                <option value="5m">5m</option>
                <option value="15m">15m</option>
                <option value="1h">1h</option>
                <option value="1d">1d</option>
              </select>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 11 }}>
              <span style={{ color: '#06b6d4' }}>● EMA 9</span>
              <span style={{ color: '#f59e0b' }}>● EMA 21</span>
              <span style={{ color: '#a855f7' }}>┄ VWAP</span>
              <span style={{ color: '#22c55e' }}>━ Target 1/2</span>
              <span style={{ color: '#f43f5e' }}>━ Stop Loss</span>
            </div>
          </div>

          {market && market.symbol?.id === selectedSymbol && market.candles?.length > 0 ? (
            <>
              <PriceChart
                key={`${selectedSymbol}_${interval}`}
                candles={market.candles}
                ema9Series={market.indicators.ema9Series}
                ema21Series={market.indicators.ema21Series}
                vwapSeries={market.indicators.vwapSeries}
                markers={market.indicators.markers}
                support={market.indicators.support}
                resistance={market.indicators.resistance}
                spotPlan={sig?.spotPlan}
                signalAction={sig?.action}
                chartKey={`${selectedSymbol}_${interval}`}
              />
              <div className="tech-strip">
                <div className="tech-pill">
                  <span>RSI(14):</span>
                  <strong
                    className={
                      market.indicators.rsi > 70
                        ? 'neg'
                        : market.indicators.rsi < 30
                        ? 'pos'
                        : ''
                    }
                  >
                    {market.indicators.rsi}
                  </strong>
                </div>
                <div className="tech-pill">
                  <span>MACD Hist:</span>
                  <strong
                    className={
                      market.indicators.macd.histogram >= 0 ? 'pos' : 'neg'
                    }
                  >
                    {market.indicators.macd.histogram}
                  </strong>
                </div>
                <div className="tech-pill">
                  <span>VWAP:</span>
                  <strong>{market.indicators.vwap}</strong>
                </div>
                <div className="tech-pill">
                  <span>Support:</span>
                  <strong className="pos">{market.indicators.support}</strong>
                </div>
                <div className="tech-pill">
                  <span>Resistance:</span>
                  <strong className="neg">{market.indicators.resistance}</strong>
                </div>
                <div className="tech-pill">
                  <span>PCR:</span>
                  <strong
                    className={
                      market.optionChain.pcr >= 1.1
                        ? 'pos'
                        : market.optionChain.pcr <= 0.85
                        ? 'neg'
                        : ''
                    }
                  >
                    {market.optionChain.pcr}
                  </strong>
                </div>
                <div className="tech-pill">
                  <span>ADX(14):</span>
                  <strong className={market.indicators.adx >= 18 ? 'pos' : 'neg'}>
                    {market.indicators.adx}
                  </strong>
                </div>
                {market.indicators.proMethods && (
                  <>
                    <div className="tech-pill">
                      <span>Dow:</span>
                      <strong
                        className={
                          market.indicators.proMethods.dowTrend.includes('UP')
                            ? 'pos'
                            : market.indicators.proMethods.dowTrend.includes('DOWN')
                            ? 'neg'
                            : ''
                        }
                      >
                        {market.indicators.proMethods.dowTrend}
                      </strong>
                    </div>
                    <div className="tech-pill">
                      <span>Elliott Wave:</span>
                      <strong>{market.indicators.proMethods.wavePhase}</strong>
                    </div>
                    <div className="tech-pill">
                      <span>Fib 50% / 61.8%:</span>
                      <strong style={{ color: '#06b6d4' }}>
                        {market.indicators.proMethods.fib500} / {market.indicators.proMethods.fib618}
                      </strong>
                    </div>
                  </>
                )}
                {market.indicators.chartPattern && (
                  <div className="tech-pill">
                    <span>Pattern:</span>
                    <strong
                      className={
                        market.indicators.chartPattern.bias === 'BULLISH'
                          ? 'pos'
                          : market.indicators.chartPattern.bias === 'BEARISH'
                          ? 'neg'
                          : ''
                      }
                    >
                      {market.indicators.chartPattern.pattern}
                      {market.indicators.chartPattern.sessionFit === 'OPTIMAL' ? ' (Best Time)' : ''}
                    </strong>
                  </div>
                )}
              </div>

              {sig?.chartGuide && (
                <div className="guide-box">
                  <h4>Chart Indicator Guide & Exact Buy / Stop Loss / Exit Rules</h4>
                  <ul>
                    {sig.tradeRules && (
                      <>
                        <li>
                          <strong style={{ color: '#3b82f6' }}>Kab Buy Karein:</strong>{' '}
                          {sig.tradeRules.whenToBuy}
                        </li>
                        <li>
                          <strong style={{ color: '#ef4444' }}>Kab Stop Loss Hoga:</strong>{' '}
                          {sig.tradeRules.whenStopLoss}
                        </li>
                        <li>
                          <strong style={{ color: '#10b981' }}>Kab Exit Karein (Profit):</strong>{' '}
                          {sig.tradeRules.whenToExit}
                        </li>
                      </>
                    )}
                    {sig.chartGuide.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <div style={{ padding: 60, textAlign: 'center', color: '#94a3b8' }}>
              {selectedSymbol} chart load ho raha hai...
            </div>
          )}
        </section>

        {/* Live Option Chain Panel */}
        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">
              <Activity size={16} color="#10b981" />
              Live Put & Call Option Chain
              {market?.optionChain?.expiry && (
                <span className="badge badge-blue">
                  Exp: {market.optionChain.expiry}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {market && (
                <span style={{ fontSize: 11, color: '#94a3b8' }}>
                  1 Lot = {market.symbol.lotSize} Qty | Lots:
                </span>
              )}
              <input
                type="number"
                min={1}
                max={50}
                value={lots}
                onChange={(e) => setLots(Math.max(1, Number(e.target.value) || 1))}
                style={{ width: 58, padding: '4px 6px' }}
              />
            </div>
          </div>

          {market?.optionChain?.rows?.length > 0 && (() => {
            const rows = market.optionChain.rows;
            const maxCallRow = rows.reduce((best, r) => (r.ce.oi > best.ce.oi ? r : best), rows[0]);
            const maxPutRow = rows.reduce((best, r) => (r.pe.oi > best.pe.oi ? r : best), rows[0]);
            const atm = rows.find((r) => r.isAtm) || rows[Math.floor(rows.length / 2)];
            const atmPutWins = atm.pe.oi > atm.ce.oi;
            return (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                <div className="stat-box" style={{ borderColor: 'rgba(239,68,68,0.4)' }}>
                  <label>Resistance (Max Call OI)</label>
                  <strong className="neg">{maxCallRow.strike} ({(maxCallRow.ce.oi / 100000).toFixed(2)}L)</strong>
                  <div style={{ fontSize: 10.5, color: '#94a3b8' }}>Market iske NICHE rehne ke chance</div>
                </div>
                <div className="stat-box" style={{ borderColor: 'rgba(16,185,129,0.4)' }}>
                  <label>Support (Max Put OI)</label>
                  <strong className="pos">{maxPutRow.strike} ({(maxPutRow.pe.oi / 100000).toFixed(2)}L)</strong>
                  <div style={{ fontSize: 10.5, color: '#94a3b8' }}>Market iske UPAR rehne ke chance</div>
                </div>
                <div className="stat-box" style={{ borderColor: atmPutWins ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)' }}>
                  <label>ATM {atm.strike} Battle</label>
                  <strong className={atmPutWins ? 'pos' : 'neg'}>
                    {atmPutWins ? 'Put OI Zyada (UP)' : 'Call OI Zyada (DOWN)'}
                  </strong>
                  <div style={{ fontSize: 10.5, color: '#94a3b8' }}>
                    CE: {(atm.ce.oi / 1000).toFixed(0)}k vs PE: {(atm.pe.oi / 1000).toFixed(0)}k
                  </div>
                </div>
              </div>
            );
          })()}

          {market?.indicators && (
            <div
              style={{
                padding: '6px 10px',
                borderRadius: 7,
                background: 'rgba(15, 23, 42, 0.75)',
                border: '1px solid #263147',
                fontSize: 11,
                color: '#cbd5e1',
                display: 'flex',
                flexWrap: 'wrap',
                gap: 12,
              }}
            >
              <span>
                <strong className="pos">CE Entry:</strong> Spot &gt; EMA9 ({market.indicators.ema9}) &amp; VWAP ({market.indicators.vwap}) par Dip/Breakout pe Buy karein
              </span>
              <span>
                <strong className="neg">PE Entry:</strong> Spot &lt; EMA9 ({market.indicators.ema9}) &amp; VWAP ({market.indicators.vwap}) par Dip/Breakout pe Buy karein
              </span>
            </div>
          )}

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="left">Buy CE</th>
                  <th>CE OI</th>
                  <th>CE Chg%</th>
                  <th>CE LTP</th>
                  <th>CE Entry (Kab Buy)</th>
                  <th className="center">STRIKE</th>
                  <th>PE Entry (Kab Buy)</th>
                  <th>PE LTP</th>
                  <th>PE Chg%</th>
                  <th>PE OI</th>
                  <th>Buy PE</th>
                </tr>
              </thead>
              <tbody>
                {market?.optionChain?.rows?.map((row) => {
                  const ceDip = (row.ce.ltp * 0.94).toFixed(1);
                  const ceBrk = (row.ce.ltp * 1.05).toFixed(1);
                  const peDip = (row.pe.ltp * 0.94).toFixed(1);
                  const peBrk = (row.pe.ltp * 1.05).toFixed(1);
                  const isCeSignal =
                    sig?.action === 'BUY_CALL' &&
                    (row.isAtm || row.strike === sig?.recommendedContract?.strike);
                  const isPeSignal =
                    sig?.action === 'BUY_PUT' &&
                    (row.isAtm || row.strike === sig?.recommendedContract?.strike);
                  const ceTrendOk = market?.indicators?.trend === 'BULLISH';
                  const peTrendOk = market?.indicators?.trend === 'BEARISH';

                  return (
                  <tr key={row.strike} className={row.isAtm ? 'atm-row' : ''}>
                    <td className="left">
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          className="btn btn-green btn-sm"
                          onClick={() =>
                            handlePaperBuy({
                              strike: row.strike,
                              optionType: 'CE',
                              price: row.ce.ltp,
                            })
                          }
                        >
                          Buy CE
                        </button>
                        <button
                          className="btn btn-sm"
                          title={`View ${market.symbol.id} ${row.strike} CE Chart`}
                          onClick={() =>
                            openOptionChart({
                              symbol: market.symbol.id,
                              strike: row.strike,
                              optionType: 'CE',
                            })
                          }
                        >
                          <BarChart3 size={12} />
                        </button>
                      </div>
                    </td>
                    <td>{(row.ce.oi / 1000).toFixed(1)}k</td>
                    <td className={row.ce.changePct >= 0 ? 'pos' : 'neg'}>
                      {row.ce.changePct >= 0 ? '+' : ''}
                      {row.ce.changePct}%
                    </td>
                    <td>
                      <strong>{row.ce.ltp}</strong>
                    </td>
                    <td style={{ fontSize: 10.5, lineHeight: 1.3 }}>
                      {isCeSignal ? (
                        <span className="pos" style={{ fontWeight: 700 }}>
                          BUY NOW (Dip ₹{ceDip})
                        </span>
                      ) : ceTrendOk ? (
                        <span style={{ color: '#67e8f9' }}>
                          Dip ₹{ceDip} / Brk &gt;₹{ceBrk}
                        </span>
                      ) : (
                        <span style={{ color: '#94a3b8' }}>
                          Wait (Brk &gt;₹{ceBrk})
                        </span>
                      )}
                    </td>
                    <td className="strike-cell">
                      {row.strike} {row.isAtm ? '★' : ''}
                    </td>
                    <td style={{ fontSize: 10.5, lineHeight: 1.3 }}>
                      {isPeSignal ? (
                        <span className="neg" style={{ fontWeight: 700 }}>
                          BUY NOW (Dip ₹{peDip})
                        </span>
                      ) : peTrendOk ? (
                        <span style={{ color: '#67e8f9' }}>
                          Dip ₹{peDip} / Brk &gt;₹{peBrk}
                        </span>
                      ) : (
                        <span style={{ color: '#94a3b8' }}>
                          Wait (Brk &gt;₹{peBrk})
                        </span>
                      )}
                    </td>
                    <td>
                      <strong>{row.pe.ltp}</strong>
                    </td>
                    <td className={row.pe.changePct >= 0 ? 'pos' : 'neg'}>
                      {row.pe.changePct >= 0 ? '+' : ''}
                      {row.pe.changePct}%
                    </td>
                    <td>{(row.pe.oi / 1000).toFixed(1)}k</td>
                    <td>
                      <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                        <button
                          className="btn btn-sm"
                          title={`View ${market.symbol.id} ${row.strike} PE Chart`}
                          onClick={() =>
                            openOptionChart({
                              symbol: market.symbol.id,
                              strike: row.strike,
                              optionType: 'PE',
                            })
                          }
                        >
                          <BarChart3 size={12} />
                        </button>
                        <button
                          className="btn btn-red btn-sm"
                          onClick={() =>
                            handlePaperBuy({
                              strike: row.strike,
                              optionType: 'PE',
                              price: row.pe.ltp,
                            })
                          }
                        >
                          Buy PE
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ATM ± 5 Strikes Live OI Change & Writer-Exit Tracker */}
      {market?.optionChain?.oiTracker && (
        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">
              <Activity size={16} color="#06b6d4" />
              ATM ± 5 Strikes Live OI Change Tracker (Writers Adding vs Exiting)
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className="badge badge-blue">
                Snapshots: {market.optionChain.oiTracker.snapshotsCount} ({market.optionChain.oiTracker.trackedMinutes || '<1'}m window)
              </span>
              <span
                className={`badge ${
                  market.optionChain.oiTracker.summaryBias === 'BULLISH'
                    ? 'badge-green'
                    : market.optionChain.oiTracker.summaryBias === 'BEARISH'
                    ? 'badge-red'
                    : 'badge-amber'
                }`}
              >
                {market.optionChain.oiTracker.summaryBias}
              </span>
            </div>
          </div>

          <div
            className="contract-strip"
            style={{ justifyContent: 'space-between', padding: '8px 12px' }}
          >
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>
              {market.optionChain.oiTracker.summaryText}
            </span>
            <span style={{ fontSize: 11.5, color: '#94a3b8' }}>
              Call Δ: <strong className={market.optionChain.oiTracker.totalCeRecentDelta < 0 ? 'pos' : 'neg'}>
                {market.optionChain.oiTracker.totalCeRecentDelta >= 0 ? '+' : ''}
                {(market.optionChain.oiTracker.totalCeRecentDelta / 1000).toFixed(1)}k
              </strong>{' '}
              | Put Δ: <strong className={market.optionChain.oiTracker.totalPeRecentDelta > 0 ? 'pos' : 'neg'}>
                {market.optionChain.oiTracker.totalPeRecentDelta >= 0 ? '+' : ''}
                {(market.optionChain.oiTracker.totalPeRecentDelta / 1000).toFixed(1)}k
              </strong>
            </span>
          </div>

          <div className="table-wrap" style={{ maxHeight: 300 }}>
            <table>
              <thead>
                <tr>
                  <th className="left">Call Recent Δ</th>
                  <th>Call Day Chg</th>
                  <th>Call OI</th>
                  <th className="center">STRIKE</th>
                  <th>Put OI</th>
                  <th>Put Day Chg</th>
                  <th>Put Recent Δ</th>
                  <th className="center">Signal (Call / Put)</th>
                </tr>
              </thead>
              <tbody>
                {market.optionChain.oiTracker.rows.map((r) => {
                  const callSignal =
                    r.ceStatus === 'WRITERS_EXITING' ||
                    (r.peOi > r.ceOi * 1.25 && r.peDayChg > r.ceDayChg);
                  const putSignal =
                    r.peStatus === 'WRITERS_EXITING' ||
                    (r.ceOi > r.peOi * 1.25 && r.ceDayChg > r.peDayChg);

                  let actionLabel = 'WAIT';
                  let actionClass = 'badge-amber';
                  if (callSignal && !putSignal) {
                    actionLabel = 'BUY CALL';
                    actionClass = 'badge-green';
                  } else if (putSignal && !callSignal) {
                    actionLabel = 'BUY PUT';
                    actionClass = 'badge-red';
                  }

                  return (
                    <tr key={r.strike} className={r.isAtm ? 'atm-row' : ''}>
                      <td className={`left ${r.ceRecentDelta < 0 ? 'pos' : r.ceRecentDelta > 0 ? 'neg' : ''}`}>
                        {r.ceRecentDelta >= 0 ? '+' : ''}
                        {(r.ceRecentDelta / 1000).toFixed(1)}k
                      </td>
                      <td className={r.ceDayChg >= 0 ? 'neg' : 'pos'}>
                        {r.ceDayChg >= 0 ? '+' : ''}
                        {(r.ceDayChg / 1000).toFixed(1)}k
                      </td>
                      <td>{(r.ceOi / 1000).toFixed(1)}k</td>
                      <td className="strike-cell">
                        {r.strike} {r.isAtm ? '★' : ''}
                      </td>
                      <td>{(r.peOi / 1000).toFixed(1)}k</td>
                      <td className={r.peDayChg >= 0 ? 'pos' : 'neg'}>
                        {r.peDayChg >= 0 ? '+' : ''}
                        {(r.peDayChg / 1000).toFixed(1)}k
                      </td>
                      <td className={r.peRecentDelta > 0 ? 'pos' : r.peRecentDelta < 0 ? 'neg' : ''}>
                        {r.peRecentDelta >= 0 ? '+' : ''}
                        {(r.peRecentDelta / 1000).toFixed(1)}k
                      </td>
                      <td className="center">
                        <span className={`badge ${actionClass}`}>
                          {actionLabel}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Bottom Grid: Live News + Paper Trading Portfolio */}
      <div className="bottom-grid">
        {/* News Sentiment */}
        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">
              <Newspaper size={16} color="#f59e0b" />
              Live Market News & Sentiment
            </div>
            {market?.news && (
              <span
                className={`badge ${
                  market.news.overallSentiment === 'BULLISH'
                    ? 'badge-green'
                    : market.news.overallSentiment === 'BEARISH'
                    ? 'badge-red'
                    : 'badge-amber'
                }`}
              >
                {market.news.overallSentiment} ({market.news.source})
              </span>
            )}
          </div>

          {market?.news?.newsPrediction && (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 8,
                marginBottom: 8,
                background:
                  market.news.newsPrediction.direction === 'BULLISH'
                    ? 'rgba(16,185,129,0.1)'
                    : market.news.newsPrediction.direction === 'BEARISH'
                    ? 'rgba(239,68,68,0.1)'
                    : 'rgba(245,158,11,0.08)',
                border: `1px solid ${
                  market.news.newsPrediction.direction === 'BULLISH'
                    ? 'rgba(16,185,129,0.35)'
                    : market.news.newsPrediction.direction === 'BEARISH'
                    ? 'rgba(239,68,68,0.35)'
                    : 'rgba(245,158,11,0.3)'
                }`,
                fontSize: 12,
                color: '#e2e8f0',
              }}
            >
              {market.news.newsPrediction.predictionText}
            </div>
          )}

          <div className="news-list">
            {market?.news?.items?.map((item, idx) => (
              <a
                key={idx}
                href={item.link}
                target="_blank"
                rel="noreferrer"
                className="news-item"
              >
                <div style={{ fontWeight: 600, fontSize: 12.5 }}>{item.title}</div>
                <div className="news-meta">
                  <span>{item.source}</span>
                  <span
                    className={`badge ${
                      item.sentiment === 'BULLISH'
                        ? 'badge-green'
                        : item.sentiment === 'BEARISH'
                        ? 'badge-red'
                        : 'badge-amber'
                    }`}
                  >
                    {item.sentiment}
                  </span>
                </div>
              </a>
            ))}
          </div>
        </section>

        {/* Paper Trading Terminal */}
        <section className="panel">
          <div className="panel-header">
            <div className="panel-title">
              <Wallet size={16} color="#3b82f6" />
              Paper Trading Portfolio (Virtual Money)
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <div className="tabs">
                <button
                  className={`tab-btn ${paperTab === 'positions' ? 'active' : ''}`}
                  onClick={() => setPaperTab('positions')}
                >
                  Open ({openPositions.length})
                </button>
                <button
                  className={`tab-btn ${paperTab === 'history' ? 'active' : ''}`}
                  onClick={() => setPaperTab('history')}
                >
                  History ({history.length})
                </button>
              </div>
              <button
                className={`btn btn-sm ${autoBuyBot ? 'btn-blue' : ''}`}
                onClick={async () => {
                  const next = !autoBuyBot;
                  setAutoBuyBot(next);
                  try {
                    const r = await fetch('/api/bot/toggle', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ autoBuyEnabled: next, lots }),
                    });
                    const bData = await r.json();
                    setBotStatus(bData.statusText);
                    showToast(
                      next
                        ? 'Auto-Buy Bot ON: Server scanning NIFTY, BANKNIFTY, SENSEX & FINNIFTY!'
                        : 'Auto-Buy Bot Paused',
                      next ? 'success' : 'info'
                    );
                  } catch {
                    // ignore
                  }
                }}
                title="Automatically buy high-conviction Call/Put (runs on server even if mobile browser is closed)"
              >
                {autoBuyBot ? 'Auto-Buy Bot: ON' : 'Auto-Buy Bot: OFF'}
              </button>
              <button
                className={`btn btn-sm ${autoProtect ? 'btn-green' : ''}`}
                onClick={async () => {
                  const next = !autoProtect;
                  setAutoProtect(next);
                  try {
                    await fetch('/api/bot/toggle', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ autoProtectEnabled: next }),
                    });
                    showToast(
                      next ? 'Auto-Protect ON (Server trailing SL active)' : 'Auto-Protect OFF',
                      next ? 'success' : 'info'
                    );
                  } catch {
                    // ignore
                  }
                }}
                title="Automatically trail SL (+8% -> +2%, +15% -> +6%) and exit on SL/Target"
              >
                Auto-Protect: {autoProtect ? 'ON' : 'OFF'}
              </button>
              <button className="btn btn-sm" onClick={handleResetWallet}>
                <RotateCcw size={12} /> Reset ₹1L
              </button>
            </div>
          </div>

          <div
            style={{
              padding: '6px 10px',
              borderRadius: 7,
              background: autoBuyBot ? 'rgba(59,130,246,0.12)' : 'rgba(26,34,52,0.5)',
              border: `1px solid ${autoBuyBot ? 'rgba(59,130,246,0.45)' : '#263147'}`,
              fontSize: 11.5,
              color: autoBuyBot ? '#93c5fd' : '#94a3b8',
            }}
          >
            <strong>Auto-Buy & Auto-Sell Status:</strong> {botStatus}
          </div>

          <div className="wallet-stats">
            <div className="stat-box" style={{ borderColor: 'rgba(59,130,246,0.5)' }}>
              <label>Final Net Balance</label>
              <strong className={netBalanceDiff >= 0 ? 'pos' : 'neg'}>
                ₹{finalNetBalance.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </strong>
              <div style={{ fontSize: 10, color: netBalanceDiff >= 0 ? '#10b981' : '#ef4444' }}>
                {netBalanceDiff >= 0 ? '+' : ''}₹{netBalanceDiff.toFixed(2)} overall
              </div>
            </div>
            <div className="stat-box">
              <label>Available Cash</label>
              <strong>₹{(portfolio?.cashBalance || 0).toLocaleString()}</strong>
            </div>
            <div className="stat-box">
              <label>Live MTM (Net after Charges)</label>
              <strong className={totalUnrealizedPnl >= 0 ? 'pos' : 'neg'}>
                {totalUnrealizedPnl >= 0 ? '+' : ''}₹
                {totalUnrealizedPnl.toFixed(2)}
              </strong>
            </div>
            <div className="stat-box">
              <label>Realized P&L (Net)</label>
              <strong className={totalRealizedPnl >= 0 ? 'pos' : 'neg'}>
                {totalRealizedPnl >= 0 ? '+' : ''}₹{totalRealizedPnl.toFixed(2)}
              </strong>
            </div>
            <div className="stat-box">
              <label>Charges & Taxes Paid</label>
              <strong style={{ color: '#f59e0b' }}>
                -₹{totalChargesPaid.toFixed(2)}
              </strong>
            </div>
            <div className="stat-box">
              <label>Win Rate & Expectancy</label>
              <strong>
                {winRate}% ({wins}/{history.length})
              </strong>
              <div style={{ fontSize: 10, color: expectancy >= 0 ? '#10b981' : '#ef4444' }}>
                Exp: {expectancy >= 0 ? '+' : ''}₹{expectancy}/trade
              </div>
            </div>
          </div>

          <div className="table-wrap" style={{ maxHeight: 260 }}>
            {paperTab === 'positions' ? (
              openPositions.length === 0 ? (
                <div
                  style={{
                    padding: 28,
                    textAlign: 'center',
                    color: '#64748b',
                  }}
                >
                  Abhi koi open paper position nahi hai. Upar Signal Card ya Option Chain se "Buy CE" / "Buy PE" click karein!
                </div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th className="left">Contract</th>
                      <th>Qty</th>
                      <th>Entry</th>
                      <th>Live LTP</th>
                      <th>Target / SL</th>
                      <th>Net P&L (Groww Chg)</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {openPositions.map((pos) => {
                      const ltp = getLiveLtp(pos);
                      const grossPnl = Number(((ltp - pos.entryPrice) * pos.qty).toFixed(2));
                      const estCharges = estimateGrowwCharges(pos.symbol, pos.invested, ltp * pos.qty);
                      const pnl = Number((grossPnl - estCharges).toFixed(2));
                      const advice = getPositionAdvice(pos, ltp);
                      return (
                        <tr key={pos.id}>
                          <td className="left">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                onClick={() =>
                                  openOptionChart({
                                    symbol: pos.symbol,
                                    strike: pos.strike,
                                    optionType: pos.optionType,
                                    entryPrice: pos.entryPrice,
                                    targetPrice: pos.targetPrice,
                                    stopLossPrice: pos.stopLossPrice,
                                  })
                                }
                                style={{
                                  background: 'none',
                                  border: 'none',
                                  color: '#60a5fa',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  textDecoration: 'underline',
                                  padding: 0,
                                  fontSize: 12.5,
                                }}
                                title="Click to open Full Option Chart"
                              >
                                {pos.contractName}
                              </button>
                              <span
                                className={`badge ${
                                  pos.optionType === 'CE' ? 'badge-green' : 'badge-red'
                                }`}
                              >
                                {pos.lots} Lot
                              </span>
                              <button
                                className="btn btn-sm"
                                title="Open Full Option Chart"
                                onClick={() =>
                                  openOptionChart({
                                    symbol: pos.symbol,
                                    strike: pos.strike,
                                    optionType: pos.optionType,
                                    entryPrice: pos.entryPrice,
                                    targetPrice: pos.targetPrice,
                                    stopLossPrice: pos.stopLossPrice,
                                  })
                                }
                              >
                                <BarChart3 size={12} /> Chart
                              </button>
                            </div>
                            <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                              <span className={`badge ${advice.cls}`} title={advice.tip}>
                                {advice.badge}
                              </span>
                              {advice.trailSl && (
                                <button
                                  className="btn btn-sm"
                                  style={{ borderColor: '#3b82f6', color: '#60a5fa' }}
                                  onClick={() => handleUpdateStopLoss(pos.id, advice.trailSl)}
                                >
                                  Apply SL ₹{advice.trailSl}
                                </button>
                              )}
                            </div>
                          </td>
                          <td>{pos.qty}</td>
                          <td>{pos.entryPrice}</td>
                          <td>
                            <strong>{ltp}</strong>
                          </td>
                          <td>
                            <div style={{ fontSize: 11 }}>
                              <span className="pos">
                                T1: {Number((pos.entryPrice * 1.1).toFixed(1))} | T2: {Number((pos.entryPrice * 1.18).toFixed(1))}
                              </span>
                            </div>
                            <div style={{ fontSize: 10.5 }}>
                              <span className="pos">
                                T3: {Number((pos.entryPrice * 1.28).toFixed(1))} | T4: {Number((pos.entryPrice * 1.4).toFixed(1))}
                              </span>{' '}
                              / <span className="neg">SL: {pos.stopLossPrice}</span>
                            </div>
                          </td>
                          <td className={pnl >= 0 ? 'pos' : 'neg'}>
                            <strong>
                              {pnl >= 0 ? '+' : ''}
                              {pos.currencySymbol}
                              {pnl}
                            </strong>
                            <div style={{ fontSize: 10, color: '#94a3b8' }}>
                              Gross: {grossPnl >= 0 ? '+' : ''}₹{grossPnl} | Chg: -₹{estCharges}
                            </div>
                          </td>
                          <td>
                            <button
                              className="btn btn-sm btn-blue"
                              onClick={() => handleClosePosition(pos, ltp)}
                            >
                              Square Off
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )
            ) : history.length === 0 ? (
              <div
                style={{
                  padding: 28,
                  textAlign: 'center',
                  color: '#64748b',
                }}
              >
                Abhi tak koi closed paper trade nahi hai.
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                  {Object.entries(dailyPnlMap).map(([day, info]) => (
                    <span
                      key={day}
                      className={`badge ${info.pnl >= 0 ? 'badge-green' : 'badge-red'}`}
                    >
                      {day}: {info.pnl >= 0 ? '+' : ''}₹{info.pnl.toFixed(2)} ({info.count} trades)
                    </span>
                  ))}
                </div>
                <table>
                  <thead>
                    <tr>
                      <th className="left">Contract</th>
                      <th>Date</th>
                      <th>Buy → Sell Time</th>
                      <th>Qty</th>
                      <th>Entry → Exit</th>
                      <th>Charges</th>
                      <th>Net P&L</th>
                      <th>Day Total P&L</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((t) => {
                      const dayKey = formatIstDate(t.closedAt || t.openedAt);
                      const dayTotal = dailyPnlMap[dayKey]?.pnl ?? t.pnl;
                      return (
                        <tr key={t.id}>
                          <td className="left">
                            <div>
                              <strong>{t.contractName}</strong>
                            </div>
                            {t.reason && t.reason !== 'MANUAL_EXIT' && (
                              <span className="badge badge-blue" style={{ marginTop: 2, fontSize: 9.5 }}>
                                {t.reason.replace(/_/g, ' ')}
                              </span>
                            )}
                          </td>
                          <td style={{ fontSize: 11.5, color: '#cbd5e1' }}>
                            {formatIstDate(t.openedAt || t.closedAt)}
                          </td>
                          <td style={{ fontSize: 11, color: '#94a3b8' }}>
                            {formatIstTime(t.openedAt)} → {formatIstTime(t.closedAt)}
                          </td>
                          <td>{t.qty}</td>
                          <td>
                            {t.entryPrice} → {t.exitPrice}
                          </td>
                          <td
                            style={{ color: '#f59e0b', fontSize: 11.5 }}
                            title={
                              t.charges
                                ? `Brokerage: ₹${t.charges.brokerage} | STT: ₹${t.charges.stt} | Exch: ₹${t.charges.exchangeTxn} | Stamp: ₹${t.charges.stampDuty} | GST: ₹${t.charges.gst}`
                                : 'Legacy trade'
                            }
                          >
                            {t.charges ? `-₹${t.charges.totalCharges}` : '—'}
                          </td>
                          <td className={t.pnl >= 0 ? 'pos' : 'neg'}>
                            <strong>
                              {t.pnl >= 0 ? '+' : ''}
                              {t.currencySymbol}
                              {t.pnl} ({t.pnlPct}%)
                            </strong>
                            {t.grossPnl != null && (
                              <div style={{ fontSize: 10, color: '#94a3b8' }}>
                                Gross: {t.grossPnl >= 0 ? '+' : ''}₹{t.grossPnl}
                              </div>
                            )}
                          </td>
                          <td className={dayTotal >= 0 ? 'pos' : 'neg'}>
                            <strong>
                              {dayTotal >= 0 ? '+' : ''}₹{dayTotal.toFixed(2)}
                            </strong>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </section>
      </div>

      <p className="disclaimer">
        Disclaimer: OptiPulse AI is an educational & paper-trading analytics tool. Signals combine technical indicators (EMA, RSI, MACD, VWAP), Option Chain PCR, and News Sentiment and are NOT SEBI-registered financial advice.
      </p>

      {/* Full Option Contract Chart Modal */}
      {optionChartModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.78)',
            zIndex: 1000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setOptionChartModal(null)}
        >
          <div
            className="panel"
            style={{
              width: '100%',
              maxWidth: 1020,
              maxHeight: '92vh',
              overflowY: 'auto',
              borderColor: '#3b82f6',
              boxShadow: '0 20px 60px rgba(0,0,0,0.8)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="panel-header">
              <div className="panel-title" style={{ fontSize: 16 }}>
                <BarChart3 size={18} color="#3b82f6" />
                {optionChartModal.data?.contractName || optionChartModal.contractName} — Full Option Chart
                {optionChartModal.data?.meta?.ltp != null && (
                  <span className="badge badge-green" style={{ fontSize: 13 }}>
                    LTP: {optionChartModal.data.currencySymbol}
                    {optionChartModal.data.meta.ltp} ({optionChartModal.data.meta.dayChangePerc >= 0 ? '+' : ''}
                    {Number(optionChartModal.data.meta.dayChangePerc || 0).toFixed(2)}%)
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <select
                  value={optInterval}
                  onChange={async (e) => {
                    const nextInt = e.target.value;
                    setOptInterval(nextInt);
                    try {
                      const data = await fetchOptionChartData(
                        optionChartModal.symbol,
                        optionChartModal.strike,
                        optionChartModal.optionType,
                        nextInt
                      );
                      setOptionChartModal((prev) => (prev ? { ...prev, data } : null));
                    } catch {
                      // ignore
                    }
                  }}
                  style={{
                    background: '#0f172a',
                    color: '#e2e8f0',
                    border: '1px solid #334155',
                    borderRadius: 6,
                    padding: '4px 10px',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  <option value="1m">1m</option>
                  <option value="5m">5m</option>
                  <option value="15m">15m</option>
                  <option value="1h">1h</option>
                  <option value="1d">1d</option>
                </select>
                <button className="btn btn-red btn-sm" onClick={() => setOptionChartModal(null)}>
                  Close ✕
                </button>
              </div>
            </div>

            {optionChartLoading && !optionChartModal.data ? (
              <div style={{ padding: 48, textAlign: 'center', color: '#94a3b8' }}>
                Option contract chart load ho raha hai...
              </div>
            ) : optionChartModal.data ? (
              <>
                <div className="tech-strip">
                  <div className="tech-pill">
                    <span>Open:</span>
                    <strong>{optionChartModal.data.meta.open}</strong>
                  </div>
                  <div className="tech-pill">
                    <span>High:</span>
                    <strong className="pos">{optionChartModal.data.meta.high}</strong>
                  </div>
                  <div className="tech-pill">
                    <span>Low:</span>
                    <strong className="neg">{optionChartModal.data.meta.low}</strong>
                  </div>
                  <div className="tech-pill">
                    <span>Prev Close:</span>
                    <strong>{optionChartModal.data.meta.close}</strong>
                  </div>
                  <div className="tech-pill">
                    <span>OI:</span>
                    <strong>{(optionChartModal.data.meta.oi / 1000).toFixed(1)}k</strong>
                  </div>
                  <div className="tech-pill">
                    <span>RSI(14):</span>
                    <strong>{optionChartModal.data.indicators?.rsi}</strong>
                  </div>
                  <span className="badge badge-blue">
                    {optionChartModal.data.source === 'GROWW_FNO_CHART' ? 'GROWW FNO LIVE' : 'LIVE LTP ANCHORED'}
                  </span>
                </div>

                <PriceChart
                  candles={optionChartModal.data.candles}
                  ema9Series={optionChartModal.data.indicators?.ema9Series}
                  ema21Series={optionChartModal.data.indicators?.ema21Series}
                  vwapSeries={optionChartModal.data.indicators?.vwapSeries}
                  markers={optionChartModal.data.indicators?.markers}
                  support={optionChartModal.data.indicators?.support}
                  resistance={optionChartModal.data.indicators?.resistance}
                  entryPrice={optionChartModal.entryPrice}
                  spotPlan={
                    optionChartModal.targetPrice || optionChartModal.stopLossPrice
                      ? {
                          target1: optionChartModal.targetPrice,
                          stopLoss: optionChartModal.stopLossPrice,
                        }
                      : null
                  }
                  chartKey={`OPT_${optionChartModal.symbol}_${optionChartModal.strike}_${optionChartModal.optionType}_${optInterval}`}
                />
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
