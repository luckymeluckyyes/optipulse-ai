import React, { useEffect, useRef } from 'react';
import {
  createChart,
  CandlestickSeries,
  LineSeries,
  createSeriesMarkers,
} from 'lightweight-charts';
import { ZoomIn, ZoomOut, Maximize2 } from 'lucide-react';

export default function PriceChart({
  candles,
  ema9Series,
  ema21Series,
  vwapSeries,
  markers,
  support,
  resistance,
  spotPlan,
  entryPrice,
  signalAction,
  chartKey,
}) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const candleSeriesRef = useRef(null);
  const ema9Ref = useRef(null);
  const ema21Ref = useRef(null);
  const vwapRef = useRef(null);
  const markersPluginRef = useRef(null);
  const priceLinesRef = useRef([]);
  const lastFittedKeyRef = useRef(null);
  const totalBarsRef = useRef(0);
  const firstBarTimeRef = useRef(null);
  const lastBarTimeRef = useRef(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      layout: {
        background: { color: '#0a0e17' },
        textColor: '#94a3b8',
      },
      grid: {
        vertLines: { color: '#1a2234' },
        horzLines: { color: '#1a2234' },
      },
      crosshair: { mode: 0 },
      localization: {
        timeFormatter: (unixSec) => {
          return new Date(unixSec * 1000).toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            day: '2-digit',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
        },
      },
      rightPriceScale: {
        borderColor: '#263147',
        autoScale: true,
      },
      timeScale: {
        borderColor: '#263147',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        barSpacing: 7,
        minBarSpacing: 1.5,
        tickMarkFormatter: (unixSec, tickMarkType) => {
          const d = new Date(unixSec * 1000);
          if (tickMarkType <= 2) {
            return d.toLocaleDateString('en-IN', {
              timeZone: 'Asia/Kolkata',
              day: '2-digit',
              month: 'short',
            });
          }
          return d.toLocaleTimeString('en-IN', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
        },
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: { time: true, price: true },
      },
      height: 360,
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10b981',
      downColor: '#ef4444',
      borderVisible: false,
      wickUpColor: '#10b981',
      wickDownColor: '#ef4444',
    });

    const ema9 = chart.addSeries(LineSeries, {
      color: '#06b6d4',
      lineWidth: 2,
      title: 'EMA 9',
    });

    const ema21 = chart.addSeries(LineSeries, {
      color: '#f59e0b',
      lineWidth: 2,
      title: 'EMA 21',
    });

    const vwap = chart.addSeries(LineSeries, {
      color: '#a855f7',
      lineWidth: 1.5,
      lineStyle: 2,
      title: 'VWAP',
    });

    markersPluginRef.current = createSeriesMarkers(candleSeries, []);
    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    ema9Ref.current = ema9;
    ema21Ref.current = ema21;
    vwapRef.current = vwap;

    const handleResize = () => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({
          width: containerRef.current.clientWidth,
        });
      }
    };

    window.addEventListener('resize', handleResize);
    handleResize();

    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
    };
  }, []);

  useEffect(() => {
    if (!candles || candles.length === 0 || !candleSeriesRef.current) return;

    const seen = new Set();
    const sorted = [];
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      if (
        c &&
        Number.isFinite(c.time) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        !seen.has(c.time)
      ) {
        seen.add(c.time);
        sorted.push({
          candle: {
            time: c.time,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          },
          ema9: ema9Series?.[i] != null && Number.isFinite(ema9Series[i]) ? { time: c.time, value: ema9Series[i] } : null,
          ema21: ema21Series?.[i] != null && Number.isFinite(ema21Series[i]) ? { time: c.time, value: ema21Series[i] } : null,
          vwap: vwapSeries?.[i] != null && Number.isFinite(vwapSeries[i]) ? { time: c.time, value: vwapSeries[i] } : null,
        });
      }
    }
    if (sorted.length === 0) return;
    sorted.sort((a, b) => a.candle.time - b.candle.time);
    const firstTime = sorted[0]?.candle?.time;
    const latest = sorted[sorted.length - 1];
    const isIncrementalTick =
      firstBarTimeRef.current === firstTime &&
      lastBarTimeRef.current != null &&
      latest.candle.time >= lastBarTimeRef.current &&
      totalBarsRef.current > 0 &&
      sorted.length >= totalBarsRef.current &&
      sorted.length <= totalBarsRef.current + 1;

    totalBarsRef.current = sorted.length;
    firstBarTimeRef.current = firstTime;
    lastBarTimeRef.current = latest.candle.time;

    const applyFullData = () => {
      candleSeriesRef.current.setData(sorted.map((s) => s.candle));
      ema9Ref.current.setData(sorted.map((s) => s.ema9).filter(Boolean));
      ema21Ref.current.setData(sorted.map((s) => s.ema21).filter(Boolean));
      vwapRef.current.setData(sorted.map((s) => s.vwap).filter(Boolean));
    };

    if (isIncrementalTick) {
      try {
        candleSeriesRef.current.update(latest.candle);
        if (latest.ema9) ema9Ref.current.update(latest.ema9);
        if (latest.ema21) ema21Ref.current.update(latest.ema21);
        if (latest.vwap) vwapRef.current.update(latest.vwap);
      } catch {
        applyFullData();
      }
    } else {
      applyFullData();
    }

    // Update Support / Resistance / Target / SL price lines
    for (const pl of priceLinesRef.current) {
      try {
        candleSeriesRef.current.removePriceLine(pl);
      } catch {
        // ignore
      }
    }
    priceLinesRef.current = [];

    if (support) {
      priceLinesRef.current.push(
        candleSeriesRef.current.createPriceLine({
          price: support,
          color: '#10b981',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: 'Support',
        })
      );
    }
    if (resistance) {
      priceLinesRef.current.push(
        candleSeriesRef.current.createPriceLine({
          price: resistance,
          color: '#ef4444',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: 'Resistance',
        })
      );
    }

    if (entryPrice) {
      priceLinesRef.current.push(
        candleSeriesRef.current.createPriceLine({
          price: Number(entryPrice),
          color: '#3b82f6',
          lineWidth: 2,
          lineStyle: 0,
          axisLabelVisible: true,
          title: 'Your Entry',
        })
      );
    }

    if (spotPlan) {
      if (spotPlan.target1 && spotPlan.target1 !== resistance) {
        priceLinesRef.current.push(
          candleSeriesRef.current.createPriceLine({
            price: Number(spotPlan.target1),
            color: '#22c55e',
            lineWidth: 2,
            lineStyle: 0,
            axisLabelVisible: true,
            title: signalAction === 'WAIT' ? 'Breakout T1' : 'Target 1 (Exit 50%)',
          })
        );
      }
      if (spotPlan.target2) {
        priceLinesRef.current.push(
          candleSeriesRef.current.createPriceLine({
            price: Number(spotPlan.target2),
            color: '#34d399',
            lineWidth: 1,
            lineStyle: 3,
            axisLabelVisible: true,
            title: 'Target 2 (Full Exit)',
          })
        );
      }
      if (spotPlan.stopLoss && spotPlan.stopLoss !== support) {
        priceLinesRef.current.push(
          candleSeriesRef.current.createPriceLine({
            price: Number(spotPlan.stopLoss),
            color: '#f43f5e',
            lineWidth: 2,
            lineStyle: 0,
            axisLabelVisible: true,
            title: 'Stop Loss (Exit)',
          })
        );
      }
    }

    if (markersPluginRef.current) {
      markersPluginRef.current.setMarkers(markers || []);
    }

    // Only set initial visible window when symbol/interval changes — NEVER reset user's zoom on live ticks!
    if (lastFittedKeyRef.current !== chartKey && sorted.length > 0) {
      lastFittedKeyRef.current = chartKey;
      const to = sorted.length + 3;
      const from = Math.max(0, sorted.length - 90);
      chartRef.current?.timeScale().setVisibleLogicalRange({ from, to });
    }
  }, [candles, ema9Series, ema21Series, vwapSeries, markers, support, resistance, spotPlan, entryPrice, signalAction, chartKey]);

  const handleZoom = (factor) => {
    const ts = chartRef.current?.timeScale();
    if (!ts) return;
    const range = ts.getVisibleLogicalRange();
    if (!range) return;
    const span = range.to - range.from;
    const center = (range.from + range.to) / 2;
    const newSpan = Math.max(15, Math.min(totalBarsRef.current + 20, span * factor));
    ts.setVisibleLogicalRange({
      from: center - newSpan / 2,
      to: center + newSpan / 2,
    });
  };

  const handleResetZoom = () => {
    const ts = chartRef.current?.timeScale();
    if (!ts || totalBarsRef.current === 0) return;
    ts.setVisibleLogicalRange({
      from: Math.max(0, totalBarsRef.current - 90),
      to: totalBarsRef.current + 3,
    });
  };

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <div
        style={{
          position: 'absolute',
          top: 8,
          left: 8,
          zIndex: 10,
          display: 'flex',
          gap: 4,
        }}
      >
        <button
          className="btn btn-sm"
          onClick={() => handleZoom(0.7)}
          title="Zoom In"
        >
          <ZoomIn size={13} />
        </button>
        <button
          className="btn btn-sm"
          onClick={() => handleZoom(1.4)}
          title="Zoom Out"
        >
          <ZoomOut size={13} />
        </button>
        <button
          className="btn btn-sm"
          onClick={handleResetZoom}
          title="Reset to Latest View"
        >
          <Maximize2 size={13} />
        </button>
      </div>
      <div
        ref={containerRef}
        style={{
          width: '100%',
          borderRadius: '8px',
          overflow: 'hidden',
          border: '1px solid #263147',
        }}
      />
    </div>
  );
}
