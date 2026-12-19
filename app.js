(function (globalScope) {
  'use strict';

  // ---- Config (publishable / non-secret only) ----
  var SUPABASE_URL = 'https://bjovqfpsqedpbwhzbkkg.supabase.co';
  var SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_J6olQshZNdLX3QjZo3IcrQ_O_4EbZZs';

  var DEFAULT_TARIFFS = [
    { start_date: '2026-09-08', end_date: '2026-09-30', unit_rate_p: 26.811, standing_charge_p: 60.31 },
    { start_date: '2026-10-01', end_date: null, unit_rate_p: 28.391, standing_charge_p: 61.18 }
  ];

  var DEFAULT_SETTINGS = {
    electricity_tariffs: DEFAULT_TARIFFS,
    gas_unit_rate_p: null,
    gas_standing_charge_p: null,
    gas_m3_to_kwh_factor: null,
    smart_meter_start_date: '2026-10-22'
  };

  var PRE_SMART_NOTE = 'Smart meter 前，非準確紀錄，分開計算';
  var SMART_NOTE = 'Smart meter 準確紀錄';

  // ---- Pure Domain Helpers (exported for Node tests) ----
  function roundPence(val) {
    return Math.round(Number(val) || 0);
  }

  function formatGBP(pence) {
    var p = Number(pence) || 0;
    var sign = p < 0 ? '-' : '';
    return sign + '£' + (Math.abs(p) / 100).toFixed(2);
  }

  function formatNum(val, decimals) {
    if (val === null || val === undefined || val === '' || isNaN(Number(val))) return '—';
    return Number(val).toFixed(decimals === undefined ? 2 : decimals);
  }

  function sanitizeNote(note) {
    if (note === null || note === undefined) return '';
    return String(note).trim().slice(0, 300);
  }

  function formatBytes(bytes) {
    var b = Number(bytes) || 0;
    if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
    return Math.max(1, Math.round(b / 1024)) + ' KB';
  }

  function getLondonToday() {
    try {
      var fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/London',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      });
      return fmt.format(new Date());
    } catch (e) {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function getTariffForDate(dateStr, tariffs) {
    if (!dateStr || !Array.isArray(tariffs) || !tariffs.length) return null;
    var sorted = tariffs.slice().sort(function (a, b) {
      return String(a.start_date || '').localeCompare(String(b.start_date || ''));
    });
    for (var i = sorted.length - 1; i >= 0; i--) {
      var t = sorted[i];
      if (t && t.start_date && dateStr >= t.start_date) {
        if (!t.end_date || dateStr <= t.end_date) {
          return t;
        }
      }
    }
    return null;
  }

  function parseNullableNumber(raw, stripPound) {
    if (raw === null || raw === undefined) return null;
    var s = String(raw).trim();
    if (!s || s === '-' || s === '—' || s.toLowerCase() === 'n/a') return null;
    var cleaned = stripPound ? s.replace(/[£,]/g, '') : s.replace(/,/g, '');
    var n = parseFloat(cleaned);
    return isNaN(n) ? null : n;
  }

  // Critical rule: total_cost_pence ALREADY includes standing charge.
  // 10 kWh @ 28.391p + 61.18p = 345p (£3.45). Split: standing = 61p (£0.61), usage = 284p (£2.84).
  function calculateElectricityEstimate(usageKwh, dateStr, tariffs) {
    var t = getTariffForDate(dateStr, tariffs);
    if (!t || usageKwh === null || usageKwh === undefined || isNaN(Number(usageKwh))) {
      return null;
    }
    var usagePenceExact = Number(usageKwh) * Number(t.unit_rate_p || 0);
    var standingPenceExact = Number(t.standing_charge_p || 0);
    var totalPence = roundPence(usagePenceExact + standingPenceExact);
    var standingPence = roundPence(standingPenceExact);
    var usagePence = totalPence - standingPence;
    return {
      total_cost_pence: totalPence,
      standing_charge_pence: standingPence,
      usage_cost_pence: usagePence,
      unit_rate_p: Number(t.unit_rate_p || 0)
    };
  }

  function splitDailyCost(totalPence, standingPence) {
    var total = totalPence === null || totalPence === undefined ? 0 : roundPence(totalPence);
    var standing = standingPence === null || standingPence === undefined ? 0 : roundPence(standingPence);
    var usage = total - standing;
    return { total_pence: total, standing_pence: standing, usage_pence: usage };
  }

  function getGasDisplayUsage(record, factor) {
    var hasKwh = record.usage_kwh !== null && record.usage_kwh !== undefined && record.usage_kwh !== '';
    var hasM3 = record.usage_m3 !== null && record.usage_m3 !== undefined && record.usage_m3 !== '';
    var kwh = hasKwh ? Number(record.usage_kwh) : null;
    var m3 = hasM3 ? Number(record.usage_m3) : null;
    var hasFactor = factor !== null && factor !== undefined && factor !== '' && Number(factor) > 0;
    var approxKwhFromM3 = (!hasKwh && hasM3 && hasFactor) ? m3 * Number(factor) : null;
    return {
      kwh: kwh,
      m3: m3,
      approx_kwh_from_m3: approxKwhFromM3,
      needs_factor_prompt: !hasKwh && hasM3 && !hasFactor
    };
  }

  function parsePeriodDate(raw) {
    if (!raw) return null;
    var s = String(raw).trim().replace(/^"|"$/g, '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    var months = {
      january: '01', jan: '01', february: '02', feb: '02', march: '03', mar: '03',
      april: '04', apr: '04', may: '05', june: '06', jun: '06', july: '07', jul: '07',
      august: '08', aug: '08', september: '09', sep: '09', sept: '09',
      october: '10', oct: '10', november: '11', nov: '11', december: '12', dec: '12'
    };
    var m = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
    if (m) {
      var mm = months[m[2].toLowerCase()];
      if (mm) {
        var dd = m[1].length === 1 ? '0' + m[1] : m[1];
        return m[3] + '-' + mm + '-' + dd;
      }
    }
    var m2 = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m2) {
      var d2 = m2[1].length === 1 ? '0' + m2[1] : m2[1];
      var mo2 = m2[2].length === 1 ? '0' + m2[2] : m2[2];
      return m2[3] + '-' + mo2 + '-' + d2;
    }
    return null;
  }

  function splitCsvLine(line) {
    var result = [];
    var cur = '';
    var inQuotes = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
        else { inQuotes = !inQuotes; }
      } else if (ch === ',' && !inQuotes) {
        result.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    result.push(cur.trim());
    return result;
  }

  function parseCsvText(csvText, smartMeterStartDate, settings) {
    var start = smartMeterStartDate || '2026-10-22';
    var lines = String(csvText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(function (l) {
      return l.trim().length > 0;
    });
    if (lines.length < 2) return { elec: [], gas: [], errors: ['CSV 內容太短，搵唔到數據行。'] };

    var headers = splitCsvLine(lines[0]).map(function (h) { return h.toLowerCase(); });
    function colIdx(patterns) {
      for (var i = 0; i < headers.length; i++) {
        for (var j = 0; j < patterns.length; j++) {
          if (headers[i].indexOf(patterns[j]) !== -1) return i;
        }
      }
      return -1;
    }

    var idxPeriod = colIdx(['period', 'date', '日期']);
    var idxElecCost = colIdx(['electricity cost', 'elec cost', '電費']);
    var idxElecKwh = colIdx(['electricity consumption', 'elec kwh', '用電']);
    var idxGasCost = colIdx(['gas cost', '煤氣費']);
    var idxGasM3 = colIdx(['gas m3', 'gas m³', 'm3', 'm³']);
    var idxGasKwh = -1;
    for (var gi = 0; gi < headers.length; gi++) {
      var gh = headers[gi];
      if (gi === idxGasM3) continue;
      if (gh.indexOf('gas consumption') !== -1 || gh.indexOf('gas kwh') !== -1 || gh.indexOf('用氣') !== -1) {
        if (gh.indexOf('m3') === -1 && gh.indexOf('m³') === -1) {
          idxGasKwh = gi;
          break;
        }
      }
    }

    var elec = [];
    var gas = [];
    var errors = [];
    var dupDates = [];
    var seenDates = {};
    var elecTariffs = (settings && Array.isArray(settings.electricity_tariffs)) ? settings.electricity_tariffs : DEFAULT_TARIFFS;
    var gasTariffs = (settings && Array.isArray(settings.gas_tariffs)) ? settings.gas_tariffs : [];
    var legacyGasStanding = (settings && settings.gas_standing_charge_p !== null && settings.gas_standing_charge_p !== undefined)
      ? roundPence(settings.gas_standing_charge_p)
      : 0;

    for (var r = 1; r < lines.length; r++) {
      var cols = splitCsvLine(lines[r]);
      var dateStr = parsePeriodDate(idxPeriod >= 0 ? cols[idxPeriod] : cols[0]);
      if (!dateStr) {
        errors.push('第 ' + (r + 1) + ' 行日期無效：' + (cols[0] || ''));
        continue;
      }
      if (seenDates[dateStr]) {
        if (dupDates.indexOf(dateStr) === -1) dupDates.push(dateStr);
      } else {
        seenDates[dateStr] = true;
      }

      var autoNote = dateStr < start ? PRE_SMART_NOTE : SMART_NOTE;
      var et = getTariffForDate(dateStr, elecTariffs);
      var eStanding = et ? roundPence(et.standing_charge_p) : 0;
      var gt = getTariffForDate(dateStr, gasTariffs);
      var gStanding = gt ? roundPence(gt.standing_charge_p) : legacyGasStanding;

      var eCostVal = idxElecCost >= 0 ? parseNullableNumber(cols[idxElecCost], true) : null;
      var eKwhVal = idxElecKwh >= 0 ? parseNullableNumber(cols[idxElecKwh], false) : null;
      if (eCostVal !== null || eKwhVal !== null) {
        elec.push({
          date: dateStr,
          usage_kwh: eKwhVal,
          meter_reading_kwh: null,
          total_cost_pence: eCostVal === null ? null : roundPence(eCostVal * 100),
          standing_charge_pence: eStanding,
          note: autoNote,
          source: 'csv'
        });
      }

      var gCostVal = idxGasCost >= 0 ? parseNullableNumber(cols[idxGasCost], true) : null;
      var gKwhVal = idxGasKwh >= 0 ? parseNullableNumber(cols[idxGasKwh], false) : null;
      var gM3Val = idxGasM3 >= 0 ? parseNullableNumber(cols[idxGasM3], false) : null;
      if (gCostVal !== null || gKwhVal !== null || gM3Val !== null) {
        gas.push({
          date: dateStr,
          usage_kwh: gKwhVal,
          usage_m3: gM3Val,
          meter_reading_m3: null,
          total_cost_pence: gCostVal === null ? null : roundPence(gCostVal * 100),
          standing_charge_pence: gStanding,
          note: autoNote,
          source: 'csv'
        });
      }
    }
    return { elec: elec, gas: gas, errors: errors, dupDates: dupDates };
  }

  function applyImportMerge(existingRecords, incomingRecords, mode) {
    var byDate = {};
    existingRecords.forEach(function (r) { byDate[r.date] = Object.assign({}, r); });
    var added = 0;
    var overwritten = 0;
    var skipped = 0;

    incomingRecords.forEach(function (inc) {
      if (byDate[inc.date]) {
        if (mode === 'overwrite') {
          byDate[inc.date] = Object.assign({}, byDate[inc.date], inc);
          overwritten++;
        } else {
          skipped++;
        }
      } else {
        byDate[inc.date] = Object.assign({}, inc);
        added++;
      }
    });

    var merged = Object.keys(byDate).sort().reverse().map(function (d) { return byDate[d]; });
    return { records: merged, added: added, overwritten: overwritten, skipped: skipped };
  }

  function lastDayOfMonth(ym) {
    var parts = ym.split('-');
    var y = Number(parts[0]);
    var m = Number(parts[1]);
    var d = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return ym + '-' + (d < 10 ? '0' + d : String(d));
  }

  function buildSegmentedPeriods(elecRecords, gasRecords, smartMeterStartDate) {
    var start = smartMeterStartDate || '2026-10-22';
    var allDatesSet = {};
    elecRecords.forEach(function (r) { allDatesSet[r.date] = true; });
    gasRecords.forEach(function (r) { allDatesSet[r.date] = true; });
    var allDates = Object.keys(allDatesSet).sort();
    if (!allDates.length) return [];

    function summarize(recsE, recsG) {
      var daysSet = {};
      var eCost = 0, eKwh = 0, gCost = 0, gKwh = 0;
      recsE.forEach(function (r) {
        daysSet[r.date] = true;
        eCost += Number(r.total_cost_pence || 0);
        eKwh += Number(r.usage_kwh || 0);
      });
      recsG.forEach(function (r) {
        daysSet[r.date] = true;
        gCost += Number(r.total_cost_pence || 0);
        gKwh += Number(r.usage_kwh || 0);
      });
      var days = Object.keys(daysSet).length;
      var combined = eCost + gCost;
      return {
        days: days,
        elec_cost_pence: eCost,
        elec_kwh: eKwh,
        gas_cost_pence: gCost,
        gas_kwh: gKwh,
        combined_cost_pence: combined,
        daily_avg_pence: days > 0 ? Math.round(combined / days) : 0
      };
    }

    var periods = [];

    // 1. Before smart meter start date
    var preE = elecRecords.filter(function (r) { return r.date < start; });
    var preG = gasRecords.filter(function (r) { return r.date < start; });
    if (preE.length || preG.length) {
      var preDates = preE.concat(preG).map(function (r) { return r.date; }).sort();
      periods.push(Object.assign({
        key: 'pre-smart',
        label: 'Smart meter 前（非準確，分開計算）',
        badge: '非準確',
        badgeType: 'warn',
        start_date: preDates[0],
        end_date: preDates[preDates.length - 1]
      }, summarize(preE, preG)));
    }

    // 2. Smart meter months from smart_meter_start_date onwards
    var postMonthsSet = {};
    elecRecords.concat(gasRecords).forEach(function (r) {
      if (r.date >= start) postMonthsSet[r.date.slice(0, 7)] = true;
    });
    var startYm = start.slice(0, 7);
    var postMonths = Object.keys(postMonthsSet).sort();

    postMonths.forEach(function (ym) {
      var isPartialStart = ym === startYm && start.slice(8, 10) !== '01';
      var rangeStart = isPartialStart ? start : ym + '-01';
      var rangeEnd = lastDayOfMonth(ym);
      var mE = elecRecords.filter(function (r) { return r.date >= rangeStart && r.date <= rangeEnd; });
      var mG = gasRecords.filter(function (r) { return r.date >= rangeStart && r.date <= rangeEnd; });
      var y = ym.slice(0, 4);
      var mo = String(Number(ym.slice(5, 7)));
      periods.push(Object.assign({
        key: ym + (isPartialStart ? '-partial' : ''),
        label: isPartialStart ? (y + '年' + mo + '月（部分月份）') : (y + '年' + mo + '月'),
        badge: isPartialStart ? 'Smart meter 準確 · 部分' : 'Smart meter 準確',
        badgeType: 'ok',
        start_date: rangeStart,
        end_date: rangeEnd
      }, summarize(mE, mG)));
    });

    return periods;
  }

  var CORE = {
    DEFAULT_TARIFFS: DEFAULT_TARIFFS,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    PRE_SMART_NOTE: PRE_SMART_NOTE,
    SMART_NOTE: SMART_NOTE,
    formatGBP: formatGBP,
    formatNum: formatNum,
    sanitizeNote: sanitizeNote,
    formatBytes: formatBytes,
    getTariffForDate: getTariffForDate,
    calculateElectricityEstimate: calculateElectricityEstimate,
    splitDailyCost: splitDailyCost,
    getGasDisplayUsage: getGasDisplayUsage,
    parsePeriodDate: parsePeriodDate,
    parseCsvText: parseCsvText,
    applyImportMerge: applyImportMerge,
    buildSegmentedPeriods: buildSegmentedPeriods
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CORE;
    return;
  }

  // ---- Browser App State ----
  var state = {
    client: null,
    shareToken: null,
    household: null,
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    elecRecords: [],
    gasRecords: [],
    activeTab: 'electricity',
    selectedMonth: getLondonToday().slice(0, 7),
    demoMode: false,
    charts: {
      elec: { kind: 'line', metric: 'cost' },
      gas: { kind: 'line', metric: 'cost' },
      overview: { kind: 'bar', metric: 'cost' }
    },
    pendingCsv: null,
    pendingPhotoTarget: 'electricity'
  };

  function $(id) { return document.getElementById(id); }

  function showToast(msg) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  function setBanner(text, type, showExitDemo) {
    var banner = $('statusBanner');
    var txt = $('statusBannerText');
    var exitBtn = $('btnExitDemo');
    if (!banner) return;
    if (!text) {
      banner.classList.add('hidden');
      return;
    }
    banner.className = 'status-banner' + (type ? ' ' + type : '');
    txt.textContent = text;
    exitBtn.classList.toggle('hidden', !showExitDemo);
  }

  function showLockScreen(errMsg) {
    var ls = $('lockScreen');
    var app = $('appShell');
    if (ls) ls.classList.remove('hidden');
    if (app) app.classList.add('hidden');
    var errEl = $('lockError');
    if (errEl) {
      if (errMsg) {
        errEl.textContent = errMsg;
        errEl.classList.remove('hidden');
      } else {
        errEl.textContent = '';
        errEl.classList.add('hidden');
      }
    }
  }

  function showAppShell() {
    var ls = $('lockScreen');
    var app = $('appShell');
    if (ls) ls.classList.add('hidden');
    if (app) app.classList.remove('hidden');
  }

  function getShareTokenFromUrl() {
    try {
      var params = new URLSearchParams(window.location.search);
      return params.get('share') ||
        localStorage.getItem('elec_app_share_token') ||
        sessionStorage.getItem('elec_app_share_token') ||
        null;
    } catch (e) {
      return null;
    }
  }

  function saveShareToken(token, remember) {
    state.shareToken = token;
    try {
      if (token) {
        if (remember === false) {
          sessionStorage.setItem('elec_app_share_token', token);
          localStorage.removeItem('elec_app_share_token');
        } else {
          localStorage.setItem('elec_app_share_token', token);
          sessionStorage.removeItem('elec_app_share_token');
        }
      } else {
        localStorage.removeItem('elec_app_share_token');
        sessionStorage.removeItem('elec_app_share_token');
      }
      var url = new URL(window.location.href);
      if (token) url.searchParams.set('share', token);
      else url.searchParams.delete('share');
      window.history.replaceState({}, '', url.toString());
    } catch (e) {}
  }

  function clearSessionAndLock() {
    saveShareToken(null);
    state.household = null;
    state.elecRecords = [];
    state.gasRecords = [];
    state.demoMode = false;
    var modal = $('settingsModal');
    if (modal) modal.classList.remove('open');
    var pw = $('lockPasswordInput');
    if (pw) pw.value = '';
    showLockScreen('');
  }

  function initSupabaseClient(token) {
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      setBanner('未能載入 Supabase SDK，請檢查網絡連線。', 'error', false);
      return null;
    }
    var opts = token ? { global: { headers: { 'x-share-token': token } } } : {};
    return window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, opts);
  }

  function buildShareUrl() {
    var url = new URL(window.location.href);
    if (state.shareToken) url.searchParams.set('share', state.shareToken);
    return url.toString();
  }

  // ---- Local-only Demo Data (never written to Supabase) ----
  function loadDemoData() {
    state.demoMode = true;
    state.elecRecords = [
      { id: 'd-e-1', date: '2026-10-15', usage_kwh: 11.2, meter_reading_kwh: 1000, total_cost_pence: 379, standing_charge_pence: 61, note: PRE_SMART_NOTE, source: 'manual' },
      { id: 'd-e-2', date: '2026-10-25', usage_kwh: 10.0, meter_reading_kwh: 1098, total_cost_pence: 345, standing_charge_pence: 61, note: SMART_NOTE, source: 'manual' },
      { id: 'd-e-3', date: '2026-11-12', usage_kwh: 12.5, meter_reading_kwh: 1280, total_cost_pence: 416, standing_charge_pence: 61, note: SMART_NOTE, source: 'csv' },
      { id: 'd-e-4', date: '2026-12-05', usage_kwh: 13.0, meter_reading_kwh: 1410, total_cost_pence: 430, standing_charge_pence: 61, note: SMART_NOTE, source: 'manual' },
      { id: 'd-e-5', date: '2026-12-18', usage_kwh: 9.8, meter_reading_kwh: 1525, total_cost_pence: 339, standing_charge_pence: 61, note: SMART_NOTE, source: 'manual' }
    ];
    state.gasRecords = [
      { id: 'd-g-1', date: '2026-10-25', usage_kwh: 20.0, usage_m3: null, meter_reading_m3: null, total_cost_pence: 180, standing_charge_pence: 0, note: SMART_NOTE, source: 'csv' },
      { id: 'd-g-2', date: '2026-11-12', usage_kwh: 38.0, usage_m3: null, meter_reading_m3: null, total_cost_pence: 320, standing_charge_pence: 0, note: SMART_NOTE, source: 'csv' },
      { id: 'd-g-3', date: '2026-12-05', usage_kwh: 44.0, usage_m3: null, meter_reading_m3: null, total_cost_pence: 365, standing_charge_pence: 0, note: SMART_NOTE, source: 'manual' },
      { id: 'd-g-4', date: '2026-12-18', usage_kwh: null, usage_m3: 3.5, meter_reading_m3: 412.5, total_cost_pence: 310, standing_charge_pence: 0, note: SMART_NOTE, source: 'manual' }
    ];
    setBanner('示範模式：現時顯示本地假數據，絕對唔會寫入 Supabase。', 'demo', true);
    showAppShell();
    renderAll();
  }

  async function exitDemoMode() {
    state.demoMode = false;
    setBanner('', '', false);
    await bootstrapRemote();
  }

  // ---- Remote Supabase Sync ----
  async function bootstrapRemote() {
    try {
      var token = getShareTokenFromUrl();
      state.client = initSupabaseClient(token);
      if (!state.client) {
        showLockScreen('未能載入 Supabase SDK，請檢查網絡連線。');
        return;
      }

      if (!token) {
        showLockScreen('');
        return;
      }

      var res = await state.client.rpc('get_household_data', { p_share_token: token });
      if (res.error) {
        saveShareToken(null);
        showLockScreen('登入已過期或分享連結無效，請重新輸入密碼。');
        return;
      }
      state.shareToken = token;
      state.household = res.data.household;
      state.settings = Object.assign({}, DEFAULT_SETTINGS, res.data.settings || {});
      state.elecRecords = res.data.electricity_records || [];
      state.gasRecords = res.data.gas_records || [];
      setBanner('', '', false);
      showAppShell();
      renderAll();
    } catch (e) {
      showLockScreen('連線錯誤：' + (e.message || e));
    }
  }

  // ---- Rendering ----
  function renderMonthLabel() {
    var parts = state.selectedMonth.split('-');
    $('currentMonthLabel').textContent = parts[0] + '年' + Number(parts[1]) + '月';
  }

  function recordsInMonth(records, ym) {
    return records.filter(function (r) { return String(r.date || '').slice(0, 7) === ym; });
  }

  function prevMonthOf(ym) {
    var p = ym.split('-');
    var y = Number(p[0]), m = Number(p[1]) - 1;
    if (m === 0) { y--; m = 12; }
    return y + '-' + (m < 10 ? '0' + m : String(m));
  }

  function nextMonthOf(ym) {
    var p = ym.split('-');
    var y = Number(p[0]), m = Number(p[1]) + 1;
    if (m === 13) { y++; m = 1; }
    return y + '-' + (m < 10 ? '0' + m : String(m));
  }

  function renderElectricity() {
    var recs = recordsInMonth(state.elecRecords, state.selectedMonth);
    var totalPence = 0, standingPence = 0, totalKwh = 0;
    recs.forEach(function (r) {
      totalPence += Number(r.total_cost_pence || 0);
      standingPence += Number(r.standing_charge_pence || 0);
      totalKwh += Number(r.usage_kwh || 0);
    });
    var usagePence = totalPence - standingPence;
    var days = recs.length;
    var avgCost = days > 0 ? Math.round(totalPence / days) : 0;
    var avgKwh = days > 0 ? totalKwh / days : 0;

    $('elecKpis').innerHTML =
      kpiHtml('本月總收費', formatGBP(totalPence), days + ' 日紀錄', 'accent-elec') +
      kpiHtml('本月總用電', formatNum(totalKwh, 2) + ' kWh', '日均 ' + formatNum(avgKwh, 2) + ' kWh') +
      kpiHtml('日均電費', formatGBP(avgCost), '按已紀錄日數計');

    $('elecSplitBar').innerHTML =
      '<span>用電費 <strong>' + formatGBP(usagePence) + '</strong> ＋ 基本費 <strong>' + formatGBP(standingPence) + '</strong></span>' +
      '<span>＝ 總收費 <strong class="accent-elec">' + formatGBP(totalPence) + '</strong></span>';

    // Latest reading
    var latestReading = state.elecRecords.find(function (r) { return r.meter_reading_kwh !== null && r.meter_reading_kwh !== undefined; });
    $('elecLatestSummary').textContent = latestReading
      ? '最新讀數：' + formatNum(latestReading.meter_reading_kwh, 2) + ' kWh (' + latestReading.date + ')'
      : '未有錶讀數';

    // Chart
    var cfg = state.charts.elec;
    var series = buildLast30Days(state.elecRecords, 'electricity');
    renderSingleChart('elecChartSvg', 'elecChartTooltip', series, cfg.kind, cfg.metric, '#f59e0b', 'kWh');

    // History
    var list = $('elecHistoryList');
    if (!recs.length) {
      list.innerHTML = '<p class="hint-text">今個月仲未有電費紀錄，用上面表單加第一筆啦。</p>';
      return;
    }
    list.innerHTML = recs.slice().sort(function (a, b) { return b.date.localeCompare(a.date); }).map(function (r) {
      var sp = splitDailyCost(r.total_cost_pence, r.standing_charge_pence);
      var isPre = r.date < (state.settings.smart_meter_start_date || '2026-10-22');
      var badge = isPre ? '<span class="badge warn">非準確</span>' : '';
      var estBadge = (r.note && r.note.indexOf('估算') !== -1) ? '<span class="badge est">估算</span>' : '';
      return '<div class="history-item">' +
        '<div class="history-top">' +
          '<span class="history-date tabular">' + r.date + ' ' + badge + ' ' + estBadge + '</span>' +
          '<span class="history-cost accent-elec tabular">' + formatGBP(sp.total_pence) + '</span>' +
        '</div>' +
        '<div class="history-meta tabular">' +
          '<span>用電 ' + formatNum(r.usage_kwh, 2) + ' kWh</span>' +
          (r.meter_reading_kwh !== null && r.meter_reading_kwh !== undefined ? '<span>讀數 ' + formatNum(r.meter_reading_kwh, 2) + '</span>' : '') +
          '<span>電費 ' + formatGBP(sp.usage_pence) + ' + 基本費 ' + formatGBP(sp.standing_pence) + '</span>' +
        '</div>' +
        (r.note ? '<div class="history-note">' + escapeHtml(r.note) + '</div>' : '') +
        '<div class="history-actions">' +
          '<button class="btn-secondary" type="button" data-edit-elec="' + r.id + '" style="min-height:38px;padding:0 12px;">編輯</button>' +
          '<button class="btn-danger" type="button" data-del-elec="' + r.id + '">刪除</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderGas() {
    var recs = recordsInMonth(state.gasRecords, state.selectedMonth);
    var factor = state.settings.gas_m3_to_kwh_factor;
    var totalPence = 0, standingPence = 0, totalKwh = 0, totalM3 = 0, hasAnyM3 = false;
    recs.forEach(function (r) {
      totalPence += Number(r.total_cost_pence || 0);
      standingPence += Number(r.standing_charge_pence || 0);
      var u = getGasDisplayUsage(r, factor);
      if (u.kwh !== null) totalKwh += u.kwh;
      else if (u.approx_kwh_from_m3 !== null) totalKwh += u.approx_kwh_from_m3;
      if (u.m3 !== null) { totalM3 += u.m3; hasAnyM3 = true; }
    });
    var usagePence = totalPence - standingPence;
    var days = recs.length;
    var avgCost = days > 0 ? Math.round(totalPence / days) : 0;

    $('gasKpis').innerHTML =
      kpiHtml('本月總收費', formatGBP(totalPence), days + ' 日紀錄', 'accent-gas') +
      kpiHtml('本月用氣 (kWh)', formatNum(totalKwh, 2) + ' kWh', hasAnyM3 ? ('獨立 m³: ' + formatNum(totalM3, 2)) : '按已紀錄計算') +
      kpiHtml('日均煤氣費', formatGBP(avgCost), '按已紀錄日數計');

    $('gasSplitBar').innerHTML =
      '<span>用氣費 <strong>' + formatGBP(usagePence) + '</strong> ＋ 基本費 <strong>' + formatGBP(standingPence) + '</strong></span>' +
      '<span>＝ 總收費 <strong class="accent-gas">' + formatGBP(totalPence) + '</strong></span>';

    $('gasFactorHint').textContent = factor
      ? '已設定 m³→kWh 換算系數：' + factor + '（kWh 同 m³ 仍分開儲存）。'
      : '未設定 m³→kWh 換算系數：如果只填 m³，系統會淨顯示 m³，可到右上角「設定」填寫。';

    var latest = state.gasRecords.find(function (r) { return r.meter_reading_m3 !== null && r.meter_reading_m3 !== undefined; });
    $('gasLatestSummary').textContent = latest
      ? '最新讀數：' + formatNum(latest.meter_reading_m3, 2) + ' m³ (' + latest.date + ')'
      : '未有錶讀數';

    var cfg = state.charts.gas;
    var series = buildLast30Days(state.gasRecords, 'gas');
    renderSingleChart('gasChartSvg', 'gasChartTooltip', series, cfg.kind, cfg.metric, '#14b8a6', cfg.metric === 'm3' ? 'm³' : 'kWh');

    var list = $('gasHistoryList');
    if (!recs.length) {
      list.innerHTML = '<p class="hint-text">今個月仲未有煤氣紀錄。</p>';
      return;
    }
    list.innerHTML = recs.slice().sort(function (a, b) { return b.date.localeCompare(a.date); }).map(function (r) {
      var sp = splitDailyCost(r.total_cost_pence, r.standing_charge_pence);
      var u = getGasDisplayUsage(r, factor);
      var usageParts = [];
      if (u.kwh !== null) usageParts.push(formatNum(u.kwh, 2) + ' kWh');
      if (u.m3 !== null) {
        usageParts.push(formatNum(u.m3, 2) + ' m³' + (u.approx_kwh_from_m3 !== null ? ' (約 ' + formatNum(u.approx_kwh_from_m3, 1) + ' kWh)' : ''));
      }
      if (u.needs_factor_prompt) usageParts.push('（可於設定填入換算系數）');
      return '<div class="history-item">' +
        '<div class="history-top">' +
          '<span class="history-date tabular">' + r.date + '</span>' +
          '<span class="history-cost accent-gas tabular">' + formatGBP(sp.total_pence) + '</span>' +
        '</div>' +
        '<div class="history-meta tabular">' +
          '<span>' + (usageParts.join(' · ') || '未填用量') + '</span>' +
          '<span>氣費 ' + formatGBP(sp.usage_pence) + ' + 基本費 ' + formatGBP(sp.standing_pence) + '</span>' +
        '</div>' +
        (r.note ? '<div class="history-note">' + escapeHtml(r.note) + '</div>' : '') +
        '<div class="history-actions">' +
          '<button class="btn-secondary" type="button" data-edit-gas="' + r.id + '" style="min-height:38px;padding:0 12px;">編輯</button>' +
          '<button class="btn-danger" type="button" data-del-gas="' + r.id + '">刪除</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function renderOverview() {
    var eRecs = recordsInMonth(state.elecRecords, state.selectedMonth);
    var gRecs = recordsInMonth(state.gasRecords, state.selectedMonth);
    var eCost = 0, eKwh = 0, gCost = 0, gKwh = 0;
    var daysSet = {};
    eRecs.forEach(function (r) { eCost += Number(r.total_cost_pence || 0); eKwh += Number(r.usage_kwh || 0); daysSet[r.date] = true; });
    gRecs.forEach(function (r) {
      gCost += Number(r.total_cost_pence || 0);
      var u = getGasDisplayUsage(r, state.settings.gas_m3_to_kwh_factor);
      gKwh += Number(u.kwh !== null ? u.kwh : (u.approx_kwh_from_m3 || 0));
      daysSet[r.date] = true;
    });
    var total = eCost + gCost;
    var days = Object.keys(daysSet).length;
    var dailyAvg = days > 0 ? Math.round(total / days) : 0;

    // Month-on-month diff
    var pm = prevMonthOf(state.selectedMonth);
    var pmTotal = 0;
    recordsInMonth(state.elecRecords, pm).forEach(function (r) { pmTotal += Number(r.total_cost_pence || 0); });
    recordsInMonth(state.gasRecords, pm).forEach(function (r) { pmTotal += Number(r.total_cost_pence || 0); });
    var momBadge = $('overviewMomBadge');
    if (pmTotal > 0) {
      var diff = total - pmTotal;
      var pct = ((diff / pmTotal) * 100).toFixed(1);
      momBadge.textContent = '按月 ' + (diff >= 0 ? '+' : '') + formatGBP(diff) + ' (' + (diff >= 0 ? '+' : '') + pct + '%)';
      momBadge.className = 'badge ' + (diff > 0 ? 'warn' : 'ok');
    } else {
      momBadge.textContent = '上月無數據';
      momBadge.className = 'badge';
    }

    $('overviewKpis').innerHTML =
      kpiHtml('電＋煤氣總收費', formatGBP(total), days + ' 日紀錄') +
      kpiHtml('電費', formatGBP(eCost), formatNum(eKwh, 1) + ' kWh', 'accent-elec') +
      kpiHtml('煤氣', formatGBP(gCost), formatNum(gKwh, 1) + ' kWh', 'accent-gas');

    $('overviewSplitBar').innerHTML =
      '<span>日均合計 <strong>' + formatGBP(dailyAvg) + '</strong></span>' +
      '<span>電費 ' + formatGBP(eCost) + ' · 煤氣 ' + formatGBP(gCost) + '</span>';

    renderOverviewChart();

    // Segmented periods (collapsed by default)
    var periods = buildSegmentedPeriods(state.elecRecords, state.gasRecords, state.settings.smart_meter_start_date);
    var segEl = $('segmentedList');
    if (!periods.length) {
      segEl.innerHTML = '<p class="hint-text">未有足夠紀錄作分段計算。</p>';
      return;
    }
    segEl.innerHTML = periods.map(function (p) {
      return '<div class="period-card">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
          '<strong>' + escapeHtml(p.label) + '</strong>' +
          '<span class="badge ' + p.badgeType + '">' + escapeHtml(p.badge) + '</span>' +
        '</div>' +
        '<div class="hint-text tabular">' + p.start_date + ' 至 ' + p.end_date + '（' + p.days + ' 日）</div>' +
        '<div class="period-total tabular">' + formatGBP(p.combined_cost_pence) + '</div>' +
        '<div class="history-meta tabular">' +
          '<span class="accent-elec">電 ' + formatGBP(p.elec_cost_pence) + ' / ' + formatNum(p.elec_kwh, 1) + ' kWh</span>' +
          '<span class="accent-gas">煤 ' + formatGBP(p.gas_cost_pence) + ' / ' + formatNum(p.gas_kwh, 1) + ' kWh</span>' +
          '<span>日均 ' + formatGBP(p.daily_avg_pence) + '</span>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function kpiHtml(label, value, sub, extraClass) {
    return '<div class="kpi">' +
      '<div class="kpi-label">' + escapeHtml(label) + '</div>' +
      '<div class="kpi-value tabular ' + (extraClass || '') + '">' + escapeHtml(value) + '</div>' +
      '<div class="kpi-sub tabular">' + escapeHtml(sub || '') + '</div>' +
    '</div>';
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---- Interactive 30-day SVG Charts ----
  function buildLast30Days(records, type) {
    var byDate = {};
    records.forEach(function (r) { byDate[r.date] = r; });
    var end = new Date(getLondonToday() + 'T12:00:00Z');
    var arr = [];
    for (var i = 29; i >= 0; i--) {
      var d = new Date(end.getTime() - i * 86400000);
      var key = d.toISOString().slice(0, 10);
      var rec = byDate[key];
      arr.push({
        date: key,
        rec: rec || null,
        cost: rec ? Number(rec.total_cost_pence || 0) / 100 : 0,
        usage: rec ? Number(rec.usage_kwh || 0) : 0,
        m3: rec && type === 'gas' ? Number(rec.usage_m3 || 0) : 0
      });
    }
    return arr;
  }

  function getChartWidth(svg) {
    var rect = svg.getBoundingClientRect();
    var w = Math.round(rect && rect.width ? rect.width : 0);
    return w >= 240 ? w : 600;
  }

  function renderSingleChart(svgId, tooltipId, series, kind, metric, color, unit) {
    var svg = $(svgId);
    var tip = $(tooltipId);
    if (!svg) return;
    var W = getChartWidth(svg), H = 220, padL = 48, padR = 14, padT = 16, padB = 32;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var maxVal = 0;
    series.forEach(function (pt) {
      if (!pt.rec) return;
      var v = metric === 'cost' ? pt.cost : (metric === 'm3' ? pt.m3 : pt.usage);
      if (v > maxVal) maxVal = v;
    });
    if (maxVal <= 0) maxVal = 1;

    var parts = [];
    for (var g = 0; g <= 2; g++) {
      var y = padT + (plotH * g / 2);
      var labelVal = maxVal * (1 - g / 2);
      var labelStr = metric === 'cost' ? ('£' + labelVal.toFixed(1)) : labelVal.toFixed(1);
      parts.push('<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="rgba(255,255,255,0.08)" stroke-dasharray="3,3" />');
      parts.push('<text x="' + (padL - 8) + '" y="' + (y + 4) + '" text-anchor="end" fill="#a49688" font-size="12">' + labelStr + '</text>');
    }

    var step = plotW / series.length;
    if (kind === 'bar') {
      series.forEach(function (pt, idx) {
        if (!pt.rec) return;
        var v = metric === 'cost' ? pt.cost : (metric === 'm3' ? pt.m3 : pt.usage);
        var bh = (v / maxVal) * plotH;
        var x = padL + idx * step + 1.5;
        var bw = Math.max(4, step - 3);
        var y = padT + plotH - bh;
        parts.push('<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="3" fill="' + color + '" opacity="0.92" data-idx="' + idx + '" style="cursor:pointer" />');
      });
    } else {
      // Broken path segments for missing days (never drop to 0)
      var dAttr = '';
      var penDown = false;
      series.forEach(function (pt, idx) {
        if (!pt.rec) { penDown = false; return; }
        var v = metric === 'cost' ? pt.cost : (metric === 'm3' ? pt.m3 : pt.usage);
        var cx = padL + idx * step + step / 2;
        var cy = padT + plotH - (v / maxVal) * plotH;
        dAttr += (penDown ? 'L' : 'M') + cx.toFixed(1) + ',' + cy.toFixed(1) + ' ';
        penDown = true;
      });
      if (dAttr) {
        parts.push('<path d="' + dAttr + '" fill="none" stroke="' + color + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />');
      }
      series.forEach(function (pt, idx) {
        if (!pt.rec) return;
        var v = metric === 'cost' ? pt.cost : (metric === 'm3' ? pt.m3 : pt.usage);
        var cx = padL + idx * step + step / 2;
        var cy = padT + plotH - (v / maxVal) * plotH;
        parts.push('<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="4" fill="' + color + '" />');
        parts.push('<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="12" fill="transparent" data-idx="' + idx + '" style="cursor:pointer" />');
      });
    }

    // 5 evenly spaced X axis dates
    [0, 7, 14, 21, 29].forEach(function (idx) {
      var cx = padL + idx * step + step / 2;
      parts.push('<text x="' + cx.toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#a49688" font-size="12">' + series[idx].date.slice(5) + '</text>');
    });

    svg.innerHTML = parts.join('');

    svg.querySelectorAll('[data-idx]').forEach(function (el) {
      el.addEventListener('click', function () {
        var pt = series[Number(el.getAttribute('data-idx'))];
        if (!pt.rec) {
          tip.textContent = pt.date + '：未有紀錄';
          return;
        }
        var sp = splitDailyCost(pt.rec.total_cost_pence, pt.rec.standing_charge_pence);
        tip.textContent = pt.date + ' · ' + formatNum(metric === 'm3' ? pt.m3 : pt.usage, 2) + ' ' + unit +
          ' · 用量費 ' + formatGBP(sp.usage_pence) + ' + 基本費 ' + formatGBP(sp.standing_pence) + ' = ' + formatGBP(sp.total_pence);
      });
    });
  }

  function renderOverviewChart() {
    var svg = $('overviewChartSvg');
    var tip = $('overviewChartTooltip');
    if (!svg) return;
    var cfg = state.charts.overview;
    var eSeries = buildLast30Days(state.elecRecords, 'electricity');
    var gSeries = buildLast30Days(state.gasRecords, 'gas');
    var W = getChartWidth(svg), H = 220, padL = 48, padR = 14, padT = 16, padB = 32;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var maxVal = 0;
    for (var i = 0; i < 30; i++) {
      var ev = eSeries[i].rec ? (cfg.metric === 'cost' ? eSeries[i].cost : eSeries[i].usage) : 0;
      var gv = gSeries[i].rec ? (cfg.metric === 'cost' ? gSeries[i].cost : gSeries[i].usage) : 0;
      var sum = cfg.kind === 'bar' ? (ev + gv) : Math.max(ev, gv);
      if (sum > maxVal) maxVal = sum;
    }
    if (maxVal <= 0) maxVal = 1;

    var parts = [];
    for (var g = 0; g <= 2; g++) {
      var y = padT + (plotH * g / 2);
      var lv = maxVal * (1 - g / 2);
      parts.push('<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="rgba(255,255,255,0.08)" stroke-dasharray="3,3" />');
      parts.push('<text x="' + (padL - 8) + '" y="' + (y + 4) + '" text-anchor="end" fill="#a49688" font-size="12">' + (cfg.metric === 'cost' ? '£' + lv.toFixed(1) : lv.toFixed(1)) + '</text>');
    }

    var step = plotW / 30;
    if (cfg.kind === 'bar') {
      for (var j = 0; j < 30; j++) {
        var ev2 = eSeries[j].rec ? (cfg.metric === 'cost' ? eSeries[j].cost : eSeries[j].usage) : 0;
        var gv2 = gSeries[j].rec ? (cfg.metric === 'cost' ? gSeries[j].cost : gSeries[j].usage) : 0;
        var x = padL + j * step + 1.5;
        var bw = Math.max(4, step - 3);
        var eh = (ev2 / maxVal) * plotH;
        var gh = (gv2 / maxVal) * plotH;
        var ey = padT + plotH - eh;
        var gy = ey - gh;
        if (eh > 0) parts.push('<rect x="' + x.toFixed(1) + '" y="' + ey.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + eh.toFixed(1) + '" fill="#f59e0b" data-oidx="' + j + '" style="cursor:pointer" />');
        if (gh > 0) parts.push('<rect x="' + x.toFixed(1) + '" y="' + gy.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + gh.toFixed(1) + '" fill="#14b8a6" data-oidx="' + j + '" style="cursor:pointer" />');
      }
    } else {
      var dE = '', dG = '', penE = false, penG = false;
      for (var k = 0; k < 30; k++) {
        var cx = padL + k * step + step / 2;
        if (eSeries[k].rec) {
          var eVal = cfg.metric === 'cost' ? eSeries[k].cost : eSeries[k].usage;
          dE += (penE ? 'L' : 'M') + cx.toFixed(1) + ',' + (padT + plotH - (eVal / maxVal) * plotH).toFixed(1) + ' ';
          penE = true;
        } else { penE = false; }
        if (gSeries[k].rec) {
          var gVal = cfg.metric === 'cost' ? gSeries[k].cost : gSeries[k].usage;
          dG += (penG ? 'L' : 'M') + cx.toFixed(1) + ',' + (padT + plotH - (gVal / maxVal) * plotH).toFixed(1) + ' ';
          penG = true;
        } else { penG = false; }
      }
      if (dE) parts.push('<path d="' + dE + '" fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />');
      if (dG) parts.push('<path d="' + dG + '" fill="none" stroke="#14b8a6" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />');
      for (var m = 0; m < 30; m++) {
        var mx = padL + m * step + step / 2;
        if (eSeries[m].rec) {
          var eV = cfg.metric === 'cost' ? eSeries[m].cost : eSeries[m].usage;
          var eY = padT + plotH - (eV / maxVal) * plotH;
          parts.push('<circle cx="' + mx.toFixed(1) + '" cy="' + eY.toFixed(1) + '" r="4" fill="#f59e0b" />');
          parts.push('<circle cx="' + mx.toFixed(1) + '" cy="' + eY.toFixed(1) + '" r="12" fill="transparent" data-oidx="' + m + '" style="cursor:pointer" />');
        }
        if (gSeries[m].rec) {
          var gV = cfg.metric === 'cost' ? gSeries[m].cost : gSeries[m].usage;
          var gY = padT + plotH - (gV / maxVal) * plotH;
          parts.push('<circle cx="' + mx.toFixed(1) + '" cy="' + gY.toFixed(1) + '" r="4" fill="#14b8a6" />');
          parts.push('<circle cx="' + mx.toFixed(1) + '" cy="' + gY.toFixed(1) + '" r="12" fill="transparent" data-oidx="' + m + '" style="cursor:pointer" />');
        }
      }
    }

    [0, 7, 14, 21, 29].forEach(function (idx) {
      var cx = padL + idx * step + step / 2;
      parts.push('<text x="' + cx.toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#a49688" font-size="12">' + eSeries[idx].date.slice(5) + '</text>');
    });

    svg.innerHTML = parts.join('');
    svg.querySelectorAll('[data-oidx]').forEach(function (el) {
      el.addEventListener('click', function () {
        var idx = Number(el.getAttribute('data-oidx'));
        var ePt = eSeries[idx];
        var gPt = gSeries[idx];
        tip.textContent = ePt.date + ' · 電費 £' + ePt.cost.toFixed(2) + ' (' + ePt.usage.toFixed(1) + ' kWh) · 煤氣 £' + gPt.cost.toFixed(2) + ' (' + gPt.usage.toFixed(1) + ' kWh)';
      });
    });
  }

  function renderAll() {
    renderMonthLabel();
    renderElectricity();
    renderGas();
    renderOverview();
  }

  // ---- Forms & Persistence ----
  async function handleSaveElectricity(e) {
    e.preventDefault();
    var date = $('elecDate').value;
    if (!date) { showToast('請揀日期'); return; }
    var editId = $('elecEditId').value;
    var existing = state.elecRecords.find(function (r) { return r.date === date; });
    if (existing && (!editId || existing.id !== editId)) {
      if (!confirm('日期 ' + date + ' 已經有電費紀錄，確定要覆蓋舊紀錄？')) return;
    }

    var usageVal = $('elecUsageKwh').value === '' ? null : Number($('elecUsageKwh').value);
    var readingVal = $('elecReadingKwh').value === '' ? null : Number($('elecReadingKwh').value);
    var totalCostVal = $('elecTotalCost').value === '' ? null : Number($('elecTotalCost').value);
    var note = sanitizeNote($('elecNote').value);

    // Derive usage from previous meter reading if usage blank
    if (usageVal === null && readingVal !== null) {
      var prev = state.elecRecords
        .filter(function (r) { return r.date < date && r.meter_reading_kwh !== null && r.meter_reading_kwh !== undefined; })
        .sort(function (a, b) { return b.date.localeCompare(a.date); })[0];
      if (prev && readingVal >= Number(prev.meter_reading_kwh)) {
        usageVal = Number((readingVal - Number(prev.meter_reading_kwh)).toFixed(2));
      }
    }

    var tariff = getTariffForDate(date, state.settings.electricity_tariffs);
    var standingPence = tariff ? roundPence(tariff.standing_charge_p) : 0;
    var totalPence = totalCostVal !== null ? roundPence(totalCostVal * 100) : null;

    if (totalPence === null && usageVal !== null) {
      var est = calculateElectricityEstimate(usageVal, date, state.settings.electricity_tariffs);
      if (est) {
        totalPence = est.total_cost_pence;
        standingPence = est.standing_charge_pence;
        if (note.indexOf('估算') === -1) note = (note ? note + ' · ' : '') + '估算';
      }
    }

    var payload = {
      id: editId || ('local-' + Date.now()),
      date: date,
      usage_kwh: usageVal,
      meter_reading_kwh: readingVal,
      total_cost_pence: totalPence,
      standing_charge_pence: standingPence,
      note: note || (date < (state.settings.smart_meter_start_date || '2026-10-22') ? PRE_SMART_NOTE : SMART_NOTE),
      source: 'manual'
    };

    if (state.demoMode || !state.shareToken) {
      var merged = applyImportMerge(state.elecRecords, [payload], 'overwrite');
      state.elecRecords = merged.records;
      resetElecForm();
      renderAll();
      showToast('已儲存（本地）');
      return;
    }

    var res = await state.client.rpc('upsert_electricity_record', {
      p_share_token: state.shareToken,
      p_date: payload.date,
      p_usage_kwh: payload.usage_kwh,
      p_meter_reading_kwh: payload.meter_reading_kwh,
      p_total_cost_pence: payload.total_cost_pence,
      p_standing_charge_pence: payload.standing_charge_pence,
      p_note: payload.note,
      p_source: payload.source
    });
    if (res.error) { showToast('儲存失敗：' + res.error.message); return; }
    state.elecRecords = applyImportMerge(state.elecRecords, [res.data], 'overwrite').records;
    resetElecForm();
    renderAll();
    showToast('已儲存到 Supabase');
  }

  function resetElecForm() {
    $('elecEditId').value = '';
    $('elecForm').reset();
    $('elecDate').value = getLondonToday();
    $('elecEditingBadge').classList.add('hidden');
    $('elecCancelEdit').classList.add('hidden');
  }

  async function handleSaveGas(e) {
    e.preventDefault();
    var date = $('gasDate').value;
    if (!date) { showToast('請揀日期'); return; }
    var editId = $('gasEditId').value;
    var existing = state.gasRecords.find(function (r) { return r.date === date; });
    if (existing && (!editId || existing.id !== editId)) {
      if (!confirm('日期 ' + date + ' 已經有煤氣紀錄，確定要覆蓋舊紀錄？')) return;
    }

    var usageKwh = $('gasUsageKwh').value === '' ? null : Number($('gasUsageKwh').value);
    var usageM3 = $('gasUsageM3').value === '' ? null : Number($('gasUsageM3').value);
    var readingM3 = $('gasReadingM3').value === '' ? null : Number($('gasReadingM3').value);
    var totalCostVal = $('gasTotalCost').value === '' ? null : Number($('gasTotalCost').value);
    var note = sanitizeNote($('gasNote').value);

    if (usageM3 === null && readingM3 !== null) {
      var prev = state.gasRecords
        .filter(function (r) { return r.date < date && r.meter_reading_m3 !== null && r.meter_reading_m3 !== undefined; })
        .sort(function (a, b) { return b.date.localeCompare(a.date); })[0];
      if (prev && readingM3 >= Number(prev.meter_reading_m3)) {
        usageM3 = Number((readingM3 - Number(prev.meter_reading_m3)).toFixed(2));
      }
    }

    var standingPence = state.settings.gas_standing_charge_p !== null && state.settings.gas_standing_charge_p !== undefined
      ? roundPence(state.settings.gas_standing_charge_p)
      : 0;
    var totalPence = totalCostVal !== null ? roundPence(totalCostVal * 100) : null;

    var payload = {
      id: editId || ('local-' + Date.now()),
      date: date,
      usage_kwh: usageKwh,
      usage_m3: usageM3,
      meter_reading_m3: readingM3,
      total_cost_pence: totalPence,
      standing_charge_pence: standingPence,
      note: note || (date < (state.settings.smart_meter_start_date || '2026-10-22') ? PRE_SMART_NOTE : SMART_NOTE),
      source: 'manual'
    };

    if (state.demoMode || !state.shareToken) {
      state.gasRecords = applyImportMerge(state.gasRecords, [payload], 'overwrite').records;
      resetGasForm();
      renderAll();
      showToast('已儲存煤氣（本地）');
      return;
    }

    var res = await state.client.rpc('upsert_gas_record', {
      p_share_token: state.shareToken,
      p_date: payload.date,
      p_usage_kwh: payload.usage_kwh,
      p_usage_m3: payload.usage_m3,
      p_meter_reading_m3: payload.meter_reading_m3,
      p_total_cost_pence: payload.total_cost_pence,
      p_standing_charge_pence: payload.standing_charge_pence,
      p_note: payload.note,
      p_source: payload.source
    });
    if (res.error) { showToast('儲存失敗：' + res.error.message); return; }
    state.gasRecords = applyImportMerge(state.gasRecords, [res.data], 'overwrite').records;
    resetGasForm();
    renderAll();
    showToast('已儲存煤氣到 Supabase');
  }

  function resetGasForm() {
    $('gasEditId').value = '';
    $('gasForm').reset();
    $('gasDate').value = getLondonToday();
    $('gasEditingBadge').classList.add('hidden');
    $('gasCancelEdit').classList.add('hidden');
  }

  // ---- Settings Modal ----
  function updateStorageMeter() {
    var el = $('storageMeterText');
    if (!el) return;
    var totalRecords = state.elecRecords.length + state.gasRecords.length;
    var estDbKb = Math.max(1, Math.round(totalRecords * 0.4));
    var photoPaths = [];
    state.elecRecords.concat(state.gasRecords).forEach(function (r) {
      if (r.photo_path) photoPaths.push(r.photo_path);
    });
    var estPhotoMb = ((photoPaths.length * 0.18)).toFixed(1);
    el.textContent = '儲存空間：' + totalRecords + ' 筆紀錄（約 ' + estDbKb + ' KB）· ' + photoPaths.length + ' 張相（約 ' + estPhotoMb + ' / 1024 MB）';
  }

  function findTariffOverlap(list, label) {
    var sorted = (list || []).slice().sort(function (a, b) {
      return String(a.start_date || '').localeCompare(String(b.start_date || ''));
    });
    for (var i = 0; i < sorted.length; i++) {
      var cur = sorted[i];
      if (!cur.start_date) continue;
      if (cur.end_date && cur.end_date < cur.start_date) {
        return label + '：結束日期 (' + cur.end_date + ') 唔可以早過開始日期 (' + cur.start_date + ')';
      }
      if (i > 0) {
        var prev = sorted[i - 1];
        var prevEnd = prev.end_date || '9999-12-31';
        if (cur.start_date <= prevEnd) {
          return label + '：日期期間重疊（' + prev.start_date + ' 至 ' + (prev.end_date || '至今適用') + ' 與 ' + cur.start_date + ' 起重疊）';
        }
      }
    }
    return null;
  }

  function loadGasTariffsLocal() {
    try {
      var raw = localStorage.getItem('elec_app_gas_tariffs');
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {}
    return [];
  }

  function saveGasTariffsLocal(list) {
    try {
      localStorage.setItem('elec_app_gas_tariffs', JSON.stringify(list || []));
    } catch (e) {}
  }

  function renderTariffRowList(containerId, tariffs) {
    var box = $(containerId);
    if (!box) return;
    if (!tariffs || !tariffs.length) {
      box.innerHTML = '<p class="hint-text" style="margin:2px 0 6px;">尚未設定費率期間。</p>';
      return;
    }
    box.innerHTML = tariffs.map(function (t, i) {
      return '<div class="tariff-row" data-tidx="' + i + '">' +
        '<input type="date" data-tf="start_date" value="' + (t.start_date || '') + '" aria-label="開始日期" />' +
        '<input type="date" data-tf="end_date" value="' + (t.end_date || '') + '" placeholder="至今適用" aria-label="結束日期" />' +
        '<input type="number" step="0.001" data-tf="unit_rate_p" value="' + (t.unit_rate_p !== undefined && t.unit_rate_p !== null ? t.unit_rate_p : '') + '" placeholder="p/kWh" />' +
        '<input type="number" step="0.01" data-tf="standing_charge_p" value="' + (t.standing_charge_p !== undefined && t.standing_charge_p !== null ? t.standing_charge_p : '') + '" placeholder="p/日" />' +
        '<button type="button" class="btn-danger" data-del-tariff="' + i + '">✕</button>' +
      '</div>';
    }).join('');
    box.querySelectorAll('[data-del-tariff]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var row = btn.closest('.tariff-row');
        if (row) row.remove();
      });
    });
  }

  function openSettingsModal() {
    $('settingSmartMeterDate').value = state.settings.smart_meter_start_date || '2026-10-22';
    $('settingGasFactor').value = state.settings.gas_m3_to_kwh_factor === null || state.settings.gas_m3_to_kwh_factor === undefined ? '' : state.settings.gas_m3_to_kwh_factor;
    renderTariffRowList('tariffRowsContainer', state.settings.electricity_tariffs || DEFAULT_TARIFFS);
    var gasTariffs = state.settings.gas_tariffs || loadGasTariffsLocal();
    renderTariffRowList('gasTariffRowsContainer', gasTariffs);
    var errEl = $('tariffOverlapError');
    if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
    updateStorageMeter();
    $('settingsModal').classList.add('open');
  }

  function readTariffRows(containerId) {
    var box = $(containerId);
    if (!box) return [];
    return Array.prototype.slice.call(box.querySelectorAll('.tariff-row')).map(function (row) {
      var rateVal = row.querySelector('[data-tf="unit_rate_p"]').value;
      var standVal = row.querySelector('[data-tf="standing_charge_p"]').value;
      return {
        start_date: row.querySelector('[data-tf="start_date"]').value || null,
        end_date: row.querySelector('[data-tf="end_date"]').value || null,
        unit_rate_p: rateVal === '' ? null : Number(rateVal),
        standing_charge_p: standVal === '' ? null : Number(standVal)
      };
    }).filter(function (t) { return !!t.start_date; });
  }

  async function saveSettings() {
    var errEl = $('tariffOverlapError');
    if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }

    var tariffs = readTariffRows('tariffRowsContainer');
    var gasTariffs = readTariffRows('gasTariffRowsContainer');

    var overlapMsg = findTariffOverlap(tariffs, '電費費率') || findTariffOverlap(gasTariffs, '煤氣費率');
    if (overlapMsg) {
      if (errEl) { errEl.textContent = overlapMsg; errEl.classList.remove('hidden'); }
      showToast(overlapMsg);
      return;
    }

    var latestGas = gasTariffs.length
      ? gasTariffs.slice().sort(function (a, b) { return String(b.start_date).localeCompare(String(a.start_date)); })[0]
      : null;

    var newSettings = {
      electricity_tariffs: tariffs,
      gas_tariffs: gasTariffs,
      gas_unit_rate_p: latestGas ? latestGas.unit_rate_p : null,
      gas_standing_charge_p: latestGas ? latestGas.standing_charge_p : null,
      gas_m3_to_kwh_factor: $('settingGasFactor').value === '' ? null : Number($('settingGasFactor').value),
      smart_meter_start_date: $('settingSmartMeterDate').value || '2026-10-22'
    };

    saveGasTariffsLocal(gasTariffs);
    state.settings = newSettings;
    if (!state.demoMode && state.shareToken) {
      var res = await state.client.rpc('update_settings', {
        p_share_token: state.shareToken,
        p_electricity_tariffs: newSettings.electricity_tariffs,
        p_gas_unit_rate_p: newSettings.gas_unit_rate_p,
        p_gas_standing_charge_p: newSettings.gas_standing_charge_p,
        p_gas_m3_to_kwh_factor: newSettings.gas_m3_to_kwh_factor,
        p_smart_meter_start_date: newSettings.smart_meter_start_date
      });
      if (res.error) { showToast('設定儲存失敗：' + res.error.message); return; }
    }
    $('settingsModal').classList.remove('open');
    renderAll();
    showToast('已儲存設定');
  }

  // ---- CSV Export ----
  function exportFullCsv() {
    var datesSet = {};
    var eMap = {}, gMap = {};
    state.elecRecords.forEach(function (r) { datesSet[r.date] = true; eMap[r.date] = r; });
    state.gasRecords.forEach(function (r) { datesSet[r.date] = true; gMap[r.date] = r; });
    var dates = Object.keys(datesSet).sort();
    var lines = ['Period,Electricity Cost (£),Electricity Consumption (kwh),Gas Cost (£),Gas Consumption (kwh),Gas Consumption (m3),Note'];
    dates.forEach(function (d) {
      var er = eMap[d] || {};
      var gr = gMap[d] || {};
      lines.push([
        d,
        er.total_cost_pence !== null && er.total_cost_pence !== undefined ? (er.total_cost_pence / 100).toFixed(2) : '',
        er.usage_kwh !== null && er.usage_kwh !== undefined ? er.usage_kwh : '',
        gr.total_cost_pence !== null && gr.total_cost_pence !== undefined ? (gr.total_cost_pence / 100).toFixed(2) : '',
        gr.usage_kwh !== null && gr.usage_kwh !== undefined ? gr.usage_kwh : '',
        gr.usage_m3 !== null && gr.usage_m3 !== undefined ? gr.usage_m3 : '',
        '"' + String(er.note || gr.note || '').replace(/"/g, '""') + '"'
      ].join(','));
    });
    var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'electricity-gas-backup-' + getLondonToday() + '.csv';
    a.click();
    URL.revokeObjectURL(url);
    showToast('已匯出 CSV 備份');
  }

  // ---- Event Wiring ----
  function bindEvents() {
    $('elecDate').value = getLondonToday();
    $('gasDate').value = getLondonToday();

    // Password-only lock screen events
    if ($('btnTogglePassword')) {
      $('btnTogglePassword').addEventListener('click', function () {
        var inp = $('lockPasswordInput');
        if (!inp) return;
        inp.type = inp.type === 'password' ? 'text' : 'password';
      });
    }

    if ($('lockForm')) {
      $('lockForm').addEventListener('submit', async function (e) {
        e.preventDefault();
        var inp = $('lockPasswordInput');
        var btn = $('btnUnlock');
        var remember = $('lockRemember') ? $('lockRemember').checked : true;
        var pw = inp ? inp.value : '';
        if (!pw) {
          showLockScreen('請輸入密碼');
          return;
        }
        btn.disabled = true;
        btn.textContent = '解鎖緊...';
        try {
          if (!state.client) state.client = initSupabaseClient(null);
          if (!state.client) throw new Error('未能初始化 Supabase 用戶端');
          var res = await state.client.rpc('unlock_with_password', { p_password: pw });
          if (res.error) {
            var emsg = res.error.message || '';
            if (emsg.indexOf('INVALID_PASSWORD') !== -1) {
              showLockScreen('密碼錯誤，請再試一次');
            } else {
              showLockScreen('解鎖錯誤：' + emsg + (res.error.code ? ' (' + res.error.code + ')' : ''));
            }
            return;
          }
          if (!res.data || !res.data.share_token) {
            showLockScreen('密碼錯誤，請再試一次');
            return;
          }
          saveShareToken(res.data.share_token, remember);
          state.client = initSupabaseClient(res.data.share_token);
          if (inp) inp.value = '';
          await bootstrapRemote();
        } catch (err) {
          showLockScreen('解鎖錯誤：' + (err && err.message ? err.message : String(err)));
        } finally {
          btn.disabled = false;
          btn.textContent = '解鎖';
        }
      });
    }

    if ($('btnLockLogout')) {
      $('btnLockLogout').addEventListener('click', clearSessionAndLock);
    }

    if ($('btnLockDemo')) {
      $('btnLockDemo').addEventListener('click', loadDemoData);
    }

    // Close modals on backdrop click or Escape key
    document.querySelectorAll('.modal-backdrop').forEach(function (bd) {
      bd.addEventListener('click', function (e) {
        if (e.target === bd) bd.classList.remove('open');
      });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop.open').forEach(function (m) {
          m.classList.remove('open');
        });
      }
    });

    // ResizeObserver for crisp 1:1 chart viewBox width across mobile/iPad/desktop
    if (typeof ResizeObserver !== 'undefined') {
      var chartRO = new ResizeObserver(function () {
        if (!state.activeTab || state.activeTab === 'electricity') renderElectricity();
        else if (state.activeTab === 'gas') renderGas();
        else renderOverview();
      });
      ['elecChartSvg', 'gasChartSvg', 'overviewChartSvg'].forEach(function (id) {
        var el = $(id);
        if (el) chartRO.observe(el);
      });
    }

    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tab = btn.getAttribute('data-tab');
        state.activeTab = tab;
        document.querySelectorAll('.tab-btn').forEach(function (b) {
          var active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        $('tabElectricity').classList.toggle('hidden', tab !== 'electricity');
        $('tabGas').classList.toggle('hidden', tab !== 'gas');
        $('tabOverview').classList.toggle('hidden', tab !== 'overview');
      });
    });

    $('btnPrevMonth').addEventListener('click', function () { state.selectedMonth = prevMonthOf(state.selectedMonth); renderAll(); });
    $('btnNextMonth').addEventListener('click', function () { state.selectedMonth = nextMonthOf(state.selectedMonth); renderAll(); });
    $('btnThisMonth').addEventListener('click', function () { state.selectedMonth = getLondonToday().slice(0, 7); renderAll(); });

    $('btnShareLink').addEventListener('click', async function () {
      var url = buildShareUrl();
      try {
        await navigator.clipboard.writeText(url);
        showToast('已複製分享連結');
      } catch (e) {
        prompt('複製分享連結：', url);
      }
    });

    $('btnOpenSettings').addEventListener('click', openSettingsModal);
    $('btnSaveSettings').addEventListener('click', saveSettings);
    $('btnExportCsv').addEventListener('click', exportFullCsv);
    $('btnToggleDemo').addEventListener('click', function () {
      $('settingsModal').classList.remove('open');
      if (state.demoMode) exitDemoMode();
      else loadDemoData();
    });
    $('btnExitDemo').addEventListener('click', exitDemoMode);
    function appendTariffRow(containerId) {
      var box = $(containerId);
      if (!box) return;
      var emptyHint = box.querySelector('p.hint-text');
      if (emptyHint) emptyHint.remove();
      var div = document.createElement('div');
      div.className = 'tariff-row';
      div.innerHTML =
        '<input type="date" data-tf="start_date" aria-label="開始日期" />' +
        '<input type="date" data-tf="end_date" placeholder="至今適用" aria-label="結束日期" />' +
        '<input type="number" step="0.001" data-tf="unit_rate_p" placeholder="p/kWh" />' +
        '<input type="number" step="0.01" data-tf="standing_charge_p" placeholder="p/日" />' +
        '<button type="button" class="btn-danger">✕</button>';
      div.querySelector('.btn-danger').addEventListener('click', function () { div.remove(); });
      box.appendChild(div);
    }

    $('btnAddTariffRow').addEventListener('click', function () { appendTariffRow('tariffRowsContainer'); });
    if ($('btnAddGasTariffRow')) {
      $('btnAddGasTariffRow').addEventListener('click', function () { appendTariffRow('gasTariffRowsContainer'); });
    }

    document.querySelectorAll('[data-close-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        $(btn.getAttribute('data-close-modal')).classList.remove('open');
      });
    });

    document.querySelectorAll('[data-scroll-form]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var el = $(btn.getAttribute('data-scroll-form'));
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });

    // Chart switchers
    document.querySelectorAll('[data-chart]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var chart = btn.getAttribute('data-chart');
        var kind = btn.getAttribute('data-kind');
        var metric = btn.getAttribute('data-metric');
        if (kind) state.charts[chart].kind = kind;
        if (metric) state.charts[chart].metric = metric;
        var group = btn.parentElement;
        group.querySelectorAll('.pill-btn').forEach(function (b) { b.classList.remove('active'); });
        btn.classList.add('active');
        if (chart === 'elec') renderElectricity();
        else if (chart === 'gas') renderGas();
        else renderOverview();
      });
    });

    $('elecForm').addEventListener('submit', handleSaveElectricity);
    $('elecCancelEdit').addEventListener('click', resetElecForm);
    $('gasForm').addEventListener('submit', handleSaveGas);
    $('gasCancelEdit').addEventListener('click', resetGasForm);

    // Edit/Delete delegation
    $('elecHistoryList').addEventListener('click', async function (e) {
      var editId = e.target.getAttribute('data-edit-elec');
      var delId = e.target.getAttribute('data-del-elec');
      if (editId) {
        var r = state.elecRecords.find(function (x) { return x.id === editId; });
        if (!r) return;
        $('elecEditId').value = r.id;
        $('elecDate').value = r.date;
        $('elecUsageKwh').value = r.usage_kwh !== null && r.usage_kwh !== undefined ? r.usage_kwh : '';
        $('elecReadingKwh').value = r.meter_reading_kwh !== null && r.meter_reading_kwh !== undefined ? r.meter_reading_kwh : '';
        $('elecTotalCost').value = r.total_cost_pence !== null && r.total_cost_pence !== undefined ? (r.total_cost_pence / 100).toFixed(2) : '';
        $('elecNote').value = r.note || '';
        $('elecEditingBadge').classList.remove('hidden');
        $('elecCancelEdit').classList.remove('hidden');
        $('elecFormCard').scrollIntoView({ behavior: 'smooth' });
      } else if (delId) {
        if (!confirm('確定要刪除呢筆電費紀錄？')) return;
        var recToDel = state.elecRecords.find(function (x) { return x.id === delId; });
        if (!state.demoMode && state.shareToken) {
          if (recToDel && recToDel.photo_path) {
            await state.client.storage.from('meter-photos').remove([recToDel.photo_path]);
          }
          var res = await state.client.rpc('delete_electricity_record', { p_share_token: state.shareToken, p_id: delId });
          if (res.error) { showToast('刪除失敗'); return; }
        }
        state.elecRecords = state.elecRecords.filter(function (x) { return x.id !== delId; });
        renderAll();
        showToast('已刪除');
      }
    });

    $('gasHistoryList').addEventListener('click', async function (e) {
      var editId = e.target.getAttribute('data-edit-gas');
      var delId = e.target.getAttribute('data-del-gas');
      if (editId) {
        var r = state.gasRecords.find(function (x) { return x.id === editId; });
        if (!r) return;
        $('gasEditId').value = r.id;
        $('gasDate').value = r.date;
        $('gasUsageKwh').value = r.usage_kwh !== null && r.usage_kwh !== undefined ? r.usage_kwh : '';
        $('gasUsageM3').value = r.usage_m3 !== null && r.usage_m3 !== undefined ? r.usage_m3 : '';
        $('gasReadingM3').value = r.meter_reading_m3 !== null && r.meter_reading_m3 !== undefined ? r.meter_reading_m3 : '';
        $('gasTotalCost').value = r.total_cost_pence !== null && r.total_cost_pence !== undefined ? (r.total_cost_pence / 100).toFixed(2) : '';
        $('gasNote').value = r.note || '';
        $('gasEditingBadge').classList.remove('hidden');
        $('gasCancelEdit').classList.remove('hidden');
        $('gasFormCard').scrollIntoView({ behavior: 'smooth' });
      } else if (delId) {
        if (!confirm('確定要刪除呢筆煤氣紀錄？')) return;
        var recToDelG = state.gasRecords.find(function (x) { return x.id === delId; });
        if (!state.demoMode && state.shareToken) {
          if (recToDelG && recToDelG.photo_path) {
            await state.client.storage.from('meter-photos').remove([recToDelG.photo_path]);
          }
          var res = await state.client.rpc('delete_gas_record', { p_share_token: state.shareToken, p_id: delId });
          if (res.error) { showToast('刪除失敗'); return; }
        }
        state.gasRecords = state.gasRecords.filter(function (x) { return x.id !== delId; });
        renderAll();
        showToast('已刪除');
      }
    });

    // CSV import
    $('btnElecCsv').addEventListener('click', function () { $('csvFileInput').click(); });
    $('btnGasCsv').addEventListener('click', function () { $('csvFileInput').click(); });
    $('csvFileInput').addEventListener('change', function (e) {
      var file = e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var parsed = parseCsvText(reader.result, state.settings.smart_meter_start_date, state.settings);
        state.pendingCsv = parsed;
        var errBox = $('csvErrorMsg');
        if (errBox) { errBox.textContent = ''; errBox.classList.add('hidden'); }
        var confirmBtn = $('btnConfirmCsvImport');
        if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = '確認匯入'; }
        var conflicts = parsed.elec.filter(function (x) { return state.elecRecords.some(function (r) { return r.date === x.date; }); }).length +
                        parsed.gas.filter(function (x) { return state.gasRecords.some(function (r) { return r.date === x.date; }); }).length;
        var allDates = parsed.elec.concat(parsed.gas).map(function (x) { return x.date; }).sort();
        var rangeText = allDates.length ? (allDates[0] + ' 至 ' + allDates[allDates.length - 1]) : '無';
        $('csvPreviewBody').innerHTML =
          '<p>日期範圍：<strong>' + rangeText + '</strong></p>' +
          '<p>電費紀錄：<strong>' + parsed.elec.length + '</strong> 筆 · 煤氣紀錄：<strong>' + parsed.gas.length + '</strong> 筆</p>' +
          '<p>日期衝突：<strong>' + conflicts + '</strong> 筆</p>' +
          (parsed.errors.length ? '<p style="color:#fecaca;">格式提示：' + escapeHtml(parsed.errors.join('；')) + '</p>' : '');
        $('csvModal').classList.add('open');
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    $('btnConfirmCsvImport').addEventListener('click', async function () {
      var btn = $('btnConfirmCsvImport');
      var errBox = $('csvErrorMsg');
      function showCsvError(msg) {
        if (errBox) {
          errBox.textContent = '匯入失敗：' + msg;
          errBox.classList.remove('hidden');
        }
        showToast('匯入失敗：' + msg);
      }
      if (errBox) { errBox.textContent = ''; errBox.classList.add('hidden'); }
      if (!state.pendingCsv || (!state.pendingCsv.elec.length && !state.pendingCsv.gas.length)) {
        showCsvError('冇可匯入嘅有效紀錄');
        return;
      }

      var mode = $('csvConflictMode').value;
      var existingElecDates = {};
      state.elecRecords.forEach(function (r) { existingElecDates[r.date] = true; });
      var existingGasDates = {};
      state.gasRecords.forEach(function (r) { existingGasDates[r.date] = true; });

      var elecToSend = state.pendingCsv.elec.filter(function (er) {
        return mode === 'overwrite' || !existingElecDates[er.date];
      });
      var gasToSend = state.pendingCsv.gas.filter(function (gr) {
        return mode === 'overwrite' || !existingGasDates[gr.date];
      });

      btn.disabled = true;
      btn.textContent = '匯入緊...';
      try {
        // Auto-bootstrap household if not in demo mode and shareToken missing
        if (!state.demoMode && !state.shareToken) {
          if (!state.client) state.client = initSupabaseClient(null);
          if (!state.client) throw new Error('未能初始化 Supabase 用戶端');
          var created = await state.client.rpc('create_household', { p_name: '我嘅屋企' });
          if (created.error) throw new Error(created.error.message || '建立家庭空間失敗');
          state.household = created.data.household;
          state.settings = Object.assign({}, DEFAULT_SETTINGS, created.data.settings || {});
          saveShareToken(created.data.household.share_token);
          state.client = initSupabaseClient(created.data.household.share_token);
        }

        if (!state.demoMode && state.shareToken) {
          var savedElec = [];
          for (var i = 0; i < elecToSend.length; i++) {
            var er = elecToSend[i];
            var erRes = await state.client.rpc('upsert_electricity_record', {
              p_share_token: state.shareToken,
              p_date: er.date,
              p_usage_kwh: er.usage_kwh,
              p_meter_reading_kwh: er.meter_reading_kwh,
              p_total_cost_pence: er.total_cost_pence,
              p_standing_charge_pence: er.standing_charge_pence,
              p_note: sanitizeNote(er.note),
              p_source: 'csv'
            });
            if (erRes.error) throw new Error('電費 ' + er.date + '：' + erRes.error.message);
            savedElec.push(erRes.data);
          }

          var savedGas = [];
          for (var j = 0; j < gasToSend.length; j++) {
            var gr = gasToSend[j];
            var grRes = await state.client.rpc('upsert_gas_record', {
              p_share_token: state.shareToken,
              p_date: gr.date,
              p_usage_kwh: gr.usage_kwh,
              p_usage_m3: null,
              p_meter_reading_m3: null,
              p_total_cost_pence: gr.total_cost_pence,
              p_standing_charge_pence: gr.standing_charge_pence,
              p_note: sanitizeNote(gr.note),
              p_source: 'csv'
            });
            if (grRes.error) throw new Error('煤氣 ' + gr.date + '：' + grRes.error.message);
            savedGas.push(grRes.data);
          }

          state.elecRecords = applyImportMerge(state.elecRecords, savedElec, 'overwrite').records;
          state.gasRecords = applyImportMerge(state.gasRecords, savedGas, 'overwrite').records;
        } else {
          state.elecRecords = applyImportMerge(state.elecRecords, state.pendingCsv.elec, mode).records;
          state.gasRecords = applyImportMerge(state.gasRecords, state.pendingCsv.gas, mode).records;
        }

        var summaryMsg = '匯入完成：電 ' + elecToSend.length + ' 筆 / 煤 ' + gasToSend.length + ' 筆';
        $('csvModal').classList.remove('open');
        state.pendingCsv = null;
        renderAll();
        showToast(summaryMsg);
      } catch (err) {
        showCsvError(err && err.message ? err.message : String(err));
      } finally {
        btn.disabled = false;
        btn.textContent = '確認匯入';
      }
    });

    // Client-side JPEG compression (max 1280px longest edge, quality 0.72, strips EXIF/GPS)
    function compressPhotoToJpeg(file, maxEdge, quality) {
      return new Promise(function (resolve, reject) {
        var img = new Image();
        var objUrl = URL.createObjectURL(file);
        img.onload = function () {
          URL.revokeObjectURL(objUrl);
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          var scale = Math.min(1, maxEdge / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * scale));
          var ch = Math.max(1, Math.round(h * scale));
          var canvas = document.createElement('canvas');
          canvas.width = cw;
          canvas.height = ch;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, cw, ch);
          canvas.toBlob(function (blob) {
            if (!blob) reject(new Error('壓縮失敗'));
            else resolve(blob);
          }, 'image/jpeg', quality);
        };
        img.onerror = function () {
          URL.revokeObjectURL(objUrl);
          reject(new Error('未能讀取相片'));
        };
        img.src = objUrl;
      });
    }

    // Cleanup 6-month-old photos while keeping text records
    $('btnCleanupOldPhotos').addEventListener('click', async function () {
      var cutoff = new Date(getLondonToday() + 'T12:00:00Z');
      cutoff.setUTCMonth(cutoff.getUTCMonth() - 6);
      var cutoffStr = cutoff.toISOString().slice(0, 10);
      var oldPaths = [];
      state.elecRecords.concat(state.gasRecords).forEach(function (r) {
        if (r.photo_path && r.date < cutoffStr) oldPaths.push(r.photo_path);
      });
      if (!oldPaths.length) {
        showToast('冇 6 個月前嘅舊相需要清理');
        return;
      }
      if (!confirm('確定要清理 ' + oldPaths.length + ' 張 6 個月前（' + cutoffStr + ' 之前）嘅舊相？文字紀錄會保留。')) return;
      if (!state.demoMode && state.shareToken) {
        await state.client.storage.from('meter-photos').remove(oldPaths);
      }
      state.elecRecords.forEach(function (r) { if (r.photo_path && r.date < cutoffStr) r.photo_path = null; });
      state.gasRecords.forEach(function (r) { if (r.photo_path && r.date < cutoffStr) r.photo_path = null; });
      updateStorageMeter();
      showToast('已清理 ' + oldPaths.length + ' 張舊相');
    });

    // Photo upload (private meter-photos bucket with privacy reminder)
    $('btnElecPhoto').addEventListener('click', function () { state.pendingPhotoTarget = 'electricity'; $('photoModal').classList.add('open'); });
    $('btnGasPhoto').addEventListener('click', function () { state.pendingPhotoTarget = 'gas'; $('photoModal').classList.add('open'); });
    $('btnChoosePhotoFile').addEventListener('click', function () { $('photoFileInput').click(); });
    $('photoFileInput').addEventListener('change', async function (e) {
      var file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      if (['image/jpeg', 'image/png'].indexOf(file.type) === -1 || file.size > 5242880) {
        $('photoOcrStatus').textContent = '只支援 JPEG/PNG，而且上限 5 MB。';
        return;
      }
      var skipUpload = $('photoSkipUpload') && $('photoSkipUpload').checked;
      if (skipUpload) {
        $('photoOcrStatus').textContent = '已選擇唔保留原圖（0 KB 已上傳）。請核對下方表單數值並撳「儲存」。';
        showToast('唔保留原圖（0 KB）');
        return;
      }
      try {
        $('photoOcrStatus').textContent = '正在壓縮相片（最長邊 1280px，清除 EXIF/GPS）…';
        var compressed = await compressPhotoToJpeg(file, 1280, 0.72);
        var sizeMsg = formatBytes(file.size) + ' → ' + formatBytes(compressed.size);
        if (!state.demoMode && state.shareToken && state.household && state.household.id) {
          var path = state.household.id + '/' + state.pendingPhotoTarget + '-' + Date.now() + '.jpg';
          var up = await state.client.storage.from('meter-photos').upload(path, compressed, { contentType: 'image/jpeg' });
          if (up.error) {
            $('photoOcrStatus').textContent = '上傳失敗：' + up.error.message;
            return;
          }
        }
        $('photoOcrStatus').textContent = '壓縮完成：' + sizeMsg + '。請核對下方表單數值並撳「儲存」。';
        showToast('已壓縮並上傳：' + sizeMsg);
      } catch (err) {
        $('photoOcrStatus').textContent = '處理失敗：' + (err.message || err);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bindEvents();
    bootstrapRemote();
  });
})(typeof window !== 'undefined' ? window : globalThis);
