# 電費每日紀錄 (Daily Electricity & Gas Record)

Mobile-first, Traditional Chinese (HK Cantonese) static web app connected directly to Supabase (`bjovqfpsqedpbwhzbkkg`). Zero build step, iOS Safari compatible, GitHub Pages ready.

## Features
- **電費 / 煤氣 / 總覽** tabs with warm dark theme and large tabular GBP (£) numbers.
- **Standing charge reconciliation**: daily total already includes standing charge (e.g. `10 kWh @ 28.391p + 61.18p = £3.45`, split as `用電費 £2.84 + 基本費 £0.61 = £3.45`).
- **30-day interactive charts**: switch between **折線曲線 (Line)** and **柱狀圖 (Bar)**, and **金額 (£)** vs **用量 (kWh / m³)**.
- **CSV import & backup export**: supports `"9 September 2026"` and ISO dates, conflict preview (`skip` / `overwrite`), auto pre-/post-smart-meter notes.
- **Private photo upload**: `meter-photos` bucket (JPEG/PNG, max 5 MB) with Cantonese privacy reminder and `x-share-token` RLS scoping.
- **Segmented overview**: collapsed-by-default 「分段計算 · 撳嚟展開」 comparing pre-smart-meter, partial Oct 2026 (`22nd–31st`), and full months from Nov 2026 onward.

## 1. Apply Database Migration in Supabase
Open your Supabase project SQL Editor and run [`supabase/migrations/0001_initial_schema.sql`](./supabase/migrations/0001_initial_schema.sql).
This creates:
- Tables: `households`, `electricity_records`, `gas_records`, `settings` (RLS enabled on all 4)
- Share-token gated RPC functions (`create_household`, `get_household_data`, `upsert_*`, `delete_*`, `update_settings`, `keepalive_ping`)
- Private Storage bucket: `meter-photos` (JPEG/PNG, 5 MB limit)

## 2. Deploy to GitHub Pages
```bash
git init
git add .
git commit -m "Initial commit: 電費每日紀錄"
git branch -M main
git remote add origin https://github.com/Csrm25/<repo-name>.git
git push -u origin main
```
Then on GitHub: **Settings → Pages → Source: Deploy from a branch (`main` / `/ (root)`)**.
Your live site will be available at `https://csrm25.github.io/<repo-name>/`.
Clicking **分享** in the app copies a ready-to-use link with `?share=<share_token>`.

## 3. Keepalive Cron
`.github/workflows/supabase-keepalive.yml` runs automatically every 5 days (`0 9 */5 * *`) using the non-secret publishable key so the Free Supabase project stays active.

## 4. Run Automated Tests
```bash
node --check app.js
node tests/verify.mjs
```
