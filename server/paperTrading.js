const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const PORTFOLIO_FILE = path.join(DATA_DIR, 'portfolio.json');
const DEFAULT_BALANCE = 100000;

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(PORTFOLIO_FILE)) {
    const initial = {
      initialBalance: DEFAULT_BALANCE,
      cashBalance: DEFAULT_BALANCE,
      positions: [],
      history: [],
    };
    fs.writeFileSync(PORTFOLIO_FILE, JSON.stringify(initial, null, 2));
  }
}

function loadPortfolio() {
  ensureDataFile();
  try {
    return JSON.parse(fs.readFileSync(PORTFOLIO_FILE, 'utf-8'));
  } catch {
    return {
      initialBalance: DEFAULT_BALANCE,
      cashBalance: DEFAULT_BALANCE,
      positions: [],
      history: [],
    };
  }
}

function savePortfolio(portfolio, preserveTimestamp = false) {
  ensureDataFile();
  if (!preserveTimestamp || !portfolio.updatedAt) {
    portfolio.updatedAt = new Date().toISOString();
  }
  fs.writeFileSync(PORTFOLIO_FILE, JSON.stringify(portfolio, null, 2));
}

function placePaperOrder({
  id = null,
  symbol,
  strike,
  optionType,
  lots = 1,
  lotSize = 75,
  entryPrice,
  targetPrice = null,
  stopLossPrice = null,
  currencySymbol = '₹',
}) {
  const portfolio = loadPortfolio();
  const qty = Number(lots) * Number(lotSize);
  const cost = Number((qty * entryPrice).toFixed(2));

  if (qty <= 0 || entryPrice <= 0) {
    throw new Error('Invalid quantity or entry price');
  }
  if (cost > portfolio.cashBalance) {
    throw new Error(
      `Insufficient paper balance. Required: ${currencySymbol}${cost.toLocaleString()}, Available: ${currencySymbol}${portfolio.cashBalance.toLocaleString()}`
    );
  }

  portfolio.cashBalance = Number((portfolio.cashBalance - cost).toFixed(2));
  const position = {
    id: id || `ORD-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    symbol,
    strike: Number(strike),
    optionType,
    contractName: `${symbol} ${strike} ${optionType}`,
    lots: Number(lots),
    lotSize: Number(lotSize),
    qty,
    entryPrice: Number(entryPrice),
    targetPrice: targetPrice ? Number(targetPrice) : Number((entryPrice * 1.25).toFixed(2)),
    stopLossPrice: stopLossPrice ? Number(stopLossPrice) : Number((entryPrice * 0.92).toFixed(2)),
    invested: cost,
    currencySymbol,
    openedAt: new Date().toISOString(),
  };

  portfolio.positions.unshift(position);
  savePortfolio(portfolio);
  return { position, portfolio };
}

function calculateGrowwCharges(symbol, buyValue, sellValue) {
  const isBse = String(symbol || '').toUpperCase() === 'SENSEX';
  const turnover = buyValue + sellValue;
  const brokerage = 40; // ₹20 Buy + ₹20 Sell on Groww F&O
  const stt = Number((sellValue * 0.001).toFixed(2)); // 0.1% on Sell premium
  const exchangeRate = isBse ? 0.0000325 : 0.0003503; // BSE 0.00325% vs NSE 0.03503%
  const exchangeTxn = Number((turnover * exchangeRate).toFixed(2));
  const sebiFee = Number((turnover * 0.000001).toFixed(2)); // 0.0001%
  const stampDuty = Number((buyValue * 0.00003).toFixed(2)); // 0.003% on Buy
  const ipft = isBse ? 0 : Number((turnover * 0.000005).toFixed(2)); // NSE IPFT 0.0005%
  const gst = Number(((brokerage + exchangeTxn + sebiFee + ipft) * 0.18).toFixed(2));
  const totalCharges = Number(
    (brokerage + stt + exchangeTxn + sebiFee + stampDuty + ipft + gst).toFixed(2)
  );

  return {
    brokerage,
    stt,
    exchangeTxn,
    sebiFee,
    stampDuty,
    ipft,
    gst,
    totalCharges,
  };
}

function closePaperPosition(positionId, exitPrice, reason = 'MANUAL_EXIT') {
  const numericExit = Number(exitPrice);
  if (!Number.isFinite(numericExit) || numericExit <= 0) {
    throw new Error('Invalid live exit price (0). Please retry in a second.');
  }

  const portfolio = loadPortfolio();
  const idx = portfolio.positions.findIndex((p) => p.id === positionId);
  if (idx === -1) {
    throw new Error('Position not found');
  }

  const pos = portfolio.positions[idx];
  const exitVal = Number((pos.qty * numericExit).toFixed(2));
  const grossPnl = Number((exitVal - pos.invested).toFixed(2));
  const charges = calculateGrowwCharges(pos.symbol, pos.invested, exitVal);
  const netPnl = Number((grossPnl - charges.totalCharges).toFixed(2));
  const pnlPct = pos.invested > 0 ? Number(((netPnl / pos.invested) * 100).toFixed(2)) : 0;

  portfolio.cashBalance = Number((portfolio.cashBalance + exitVal - charges.totalCharges).toFixed(2));
  portfolio.positions.splice(idx, 1);

  const closedTrade = {
    ...pos,
    exitPrice: numericExit,
    exitValue: exitVal,
    grossPnl,
    charges,
    pnl: netPnl,
    pnlPct,
    reason,
    closedAt: new Date().toISOString(),
  };

  portfolio.history.unshift(closedTrade);
  savePortfolio(portfolio);
  return { closedTrade, portfolio };
}

function updateStopLoss(positionId, newStopLoss) {
  const numericSL = Number(newStopLoss);
  if (!Number.isFinite(numericSL) || numericSL <= 0) {
    throw new Error('Invalid Stop Loss value');
  }
  const portfolio = loadPortfolio();
  const pos = portfolio.positions.find((p) => p.id === positionId);
  if (!pos) throw new Error('Position not found');
  pos.stopLossPrice = Number(numericSL.toFixed(2));
  savePortfolio(portfolio);
  return { position: pos, portfolio };
}

function resetPortfolio(balance = DEFAULT_BALANCE) {
  const fresh = {
    initialBalance: Number(balance),
    cashBalance: Number(balance),
    positions: [],
    history: [],
  };
  savePortfolio(fresh);
  return fresh;
}

module.exports = {
  loadPortfolio,
  savePortfolio,
  placePaperOrder,
  closePaperPosition,
  updateStopLoss,
  resetPortfolio,
};
