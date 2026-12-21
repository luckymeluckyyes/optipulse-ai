const BULLISH_WORDS = [
  'surge', 'surges', 'rally', 'rallies', 'jump', 'jumps', 'gain', 'gains',
  'bullish', 'record', 'high', 'breakout', 'upgrade', 'profit', 'growth',
  'buy', 'outperform', 'soar', 'soars', 'strong', 'positive', 'beat', 'beats',
  'boost', 'recovery', 'optimism', 'upbeat', 'green', 'boom', 'advance', 'advances',
  'inflow', 'inflows', 'rebound', 'rebounds', 'climbs', 'climb', 'rises', 'rise',
];

const BEARISH_WORDS = [
  'crash', 'fall', 'falls', 'drop', 'drops', 'plunge', 'plunges', 'loss',
  'losses', 'bearish', 'low', 'breakdown', 'downgrade', 'sell', 'weak',
  'negative', 'miss', 'misses', 'slump', 'decline', 'declines', 'fear',
  'recession', 'inflation', 'cut', 'red', 'drag', 'tumble', 'tumbles', 'warning',
  'risk', 'selloff', 'sell-off', 'outflow', 'outflows', 'slips', 'slip', 'dip', 'dips',
];

const BULLISH_PHRASES = ['fii buying', 'gap up', 'rate cut', 'bull run', 'all-time high', 'trade deal'];
const BEARISH_PHRASES = ['fii selling', 'gap down', 'profit booking', 'rate hike', 'heavy selling', 'crude surges'];

const newsCache = new Map();
const CACHE_TTL_MS = 45 * 1000; // 45 seconds for fresh breaking news

function scoreHeadline(title) {
  const lower = title.toLowerCase();
  let score = 0;
  const matched = [];
  for (const w of BULLISH_WORDS) {
    if (new RegExp(`\\b${w}\\b`, 'i').test(lower)) {
      score += 1;
      matched.push(`+${w}`);
    }
  }
  for (const w of BEARISH_WORDS) {
    if (new RegExp(`\\b${w}\\b`, 'i').test(lower)) {
      score -= 1;
      matched.push(`-${w}`);
    }
  }
  for (const p of BULLISH_PHRASES) {
    if (lower.includes(p)) {
      score += 1.5;
      matched.push(`+${p}`);
    }
  }
  for (const p of BEARISH_PHRASES) {
    if (lower.includes(p)) {
      score -= 1.5;
      matched.push(`-${p}`);
    }
  }
  let sentiment = 'NEUTRAL';
  if (score > 0) sentiment = 'BULLISH';
  else if (score < 0) sentiment = 'BEARISH';
  return { score: Number(score.toFixed(2)), sentiment, matched };
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseRssItems(xml, defaultSource = 'Market News') {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRegex.exec(xml)) !== null && items.length < 15) {
    const block = match[1];
    const titleMatch = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/);
    const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/);
    const pubDateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
    const sourceMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/);

    if (titleMatch) {
      const title = decodeHtmlEntities(titleMatch[1].replace(/\]\]>/g, '').trim());
      if (!title || /britannica|wikipedia/i.test(title)) continue;
      const pubDateStr = pubDateMatch ? pubDateMatch[1].trim() : new Date().toUTCString();
      const pubMs = Date.parse(pubDateStr) || Date.now();
      const analysis = scoreHeadline(title);
      items.push({
        title,
        link: linkMatch ? linkMatch[1].trim() : '#',
        pubDate: pubDateStr,
        pubMs,
        source: sourceMatch ? decodeHtmlEntities(sourceMatch[1].trim()) : defaultSource,
        sentiment: analysis.sentiment,
        score: analysis.score,
      });
    }
  }
  return items;
}

async function fetchRss(url, defaultSource) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(4500),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    },
  });
  if (!res.ok) throw new Error(`RSS status ${res.status}`);
  const xml = await res.text();
  return parseRssItems(xml, defaultSource);
}

function buildNewsPrediction(items, overallSentiment, avgScore, symbolId) {
  const bullCount = items.filter((i) => i.sentiment === 'BULLISH').length;
  const bearCount = items.filter((i) => i.sentiment === 'BEARISH').length;
  const neutralCount = items.length - bullCount - bearCount;
  const absAvg = Math.abs(avgScore);
  const impactLevel = absAvg >= 0.45 ? 'HIGH' : absAvg >= 0.18 ? 'MODERATE' : 'LOW';

  let predictionText = `Aaj ki fresh news (${bullCount} Bullish / ${bearCount} Bearish) mixed hai — ${symbolId} mein rangebound ya technical-led move reh sakta hai.`;
  if (overallSentiment === 'BULLISH') {
    predictionText = `News Prediction: BULLISH (${impactLevel} Impact, Score +${avgScore}) — ${bullCount} positive headlines market ko support kar rahi hain; dips par Call/buying strength aa sakti hai.`;
  } else if (overallSentiment === 'BEARISH') {
    predictionText = `News Prediction: BEARISH (${impactLevel} Impact, Score ${avgScore}) — ${bearCount} negative headlines selling pressure dikha rahi hain; bounces par Put/selling pressure aa sakta hai.`;
  }

  return {
    direction: overallSentiment,
    impactLevel,
    bullCount,
    bearCount,
    neutralCount,
    predictionText,
  };
}

async function getMarketNews(symbolConfig) {
  const cacheKey = symbolConfig.id;
  const cached = newsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  const query = encodeURIComponent(`${symbolConfig.newsQuery || symbolConfig.name} when:1d`);
  const googleUrl = `https://news.google.com/rss/search?q=${query}&hl=en-IN&gl=IN&ceid=IN:en`;
  const etUrl = 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms';

  try {
    const [gRes, etRes] = await Promise.allSettled([
      fetchRss(googleUrl, 'Google News'),
      fetchRss(etUrl, 'Economic Times'),
    ]);

    const combined = [
      ...(gRes.status === 'fulfilled' ? gRes.value : []),
      ...(etRes.status === 'fulfilled' ? etRes.value : []),
    ];

    if (combined.length === 0) throw new Error('No fresh RSS items parsed');

    // Deduplicate by normalized title and sort newest first
    const seen = new Set();
    const deduped = [];
    for (const item of combined.sort((a, b) => b.pubMs - a.pubMs)) {
      const key = item.title.toLowerCase().slice(0, 55);
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(item);
      }
    }
    const items = deduped.slice(0, 12);

    const totalScore = items.reduce((sum, item) => sum + item.score, 0);
    const avgScore = Number((totalScore / items.length).toFixed(2));
    let overallSentiment = 'NEUTRAL';
    if (avgScore >= 0.15) overallSentiment = 'BULLISH';
    else if (avgScore <= -0.15) overallSentiment = 'BEARISH';

    const newsPrediction = buildNewsPrediction(items, overallSentiment, avgScore, symbolConfig.id);

    const result = {
      source: 'LIVE_RSS',
      overallSentiment,
      sentimentScore: avgScore,
      newsPrediction,
      items,
      updatedAt: new Date().toISOString(),
    };
    newsCache.set(cacheKey, { ts: Date.now(), data: result });
    return result;
  } catch (err) {
    const fallbackItems = [
      {
        title: `${symbolConfig.name} sees steady institutional interest ahead of weekly expiry`,
        link: '#',
        pubDate: new Date().toUTCString(),
        source: 'Market Desk (Fallback)',
        sentiment: 'BULLISH',
        score: 1,
      },
      {
        title: `Global cues remain mixed as traders watch key support levels on ${symbolConfig.id}`,
        link: '#',
        pubDate: new Date(Date.now() - 3600000).toUTCString(),
        source: 'Market Desk (Fallback)',
        sentiment: 'NEUTRAL',
        score: 0,
      },
      {
        title: `Volatility index cools slightly; option writers active at ATM strikes`,
        link: '#',
        pubDate: new Date(Date.now() - 7200000).toUTCString(),
        source: 'Market Desk (Fallback)',
        sentiment: 'NEUTRAL',
        score: 0,
      },
    ];
    return {
      source: 'FALLBACK',
      overallSentiment: 'NEUTRAL',
      sentimentScore: 0.33,
      newsPrediction: buildNewsPrediction(fallbackItems, 'NEUTRAL', 0.33, symbolConfig.id),
      items: fallbackItems,
      updatedAt: new Date().toISOString(),
      error: err.message,
    };
  }
}

module.exports = { getMarketNews };
