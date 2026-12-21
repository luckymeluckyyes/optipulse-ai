# OptiPulse AI — 100% Free Always-Live Mobile Deployment Guide

Deploy your Paper Trading app to **Render.com (Free Tier)** + **UptimeRobot (Free Keep-Alive)** so you can start/control Paper Trading from your mobile even when your PC is completely OFF!

## Step 1: Push `options-trading-app` to GitHub (Free)
1. Create a free repository on [github.com](https://github.com) (e.g., `optipulse-ai`).
2. Upload/push the `options-trading-app` folder (excluding `node_modules/`).

## Step 2: Deploy on Render.com (Free Tier)
1. Go to [render.com](https://render.com) → Sign in with GitHub → **New +** → **Blueprint** (or **Web Service**).
2. Select your `optipulse-ai` repo — `render.yaml` is already included!
   - Build Command: `npm install && npm run build`
   - Start Command: `node server/index.js`
   - Plan: **Free**
3. Click **Deploy**. After ~2 minutes, you will get your permanent mobile URL, e.g.:
   `https://optipulse-ai.onrender.com`

## Step 3: Keep It Always Live 24/7 (Free, No Sleep!)
Render's free tier sleeps after 15 minutes of inactivity. To keep it **always awake**:
1. Go to [uptimerobot.com](https://uptimerobot.com) (100% Free account).
2. Click **Add New Monitor** → Type: **HTTP(s)**.
3. URL: `https://optipulse-ai.onrender.com/api/health`
4. Monitoring Interval: **5 minutes**.
5. Save! Your server will now stay awake **24/7 for free**.

## How to Use From Your Mobile (When PC is OFF):
1. Open `https://optipulse-ai.onrender.com` in your mobile browser.
2. Tap **`Auto-Buy Bot: ON`** and/or **`Auto-Protect: ON`** (both start **OFF** by default and work independently).
3. You can even lock your phone or close the browser — the cloud server keeps scanning, buying A+ setups, trailing SL, and exiting automatically!
