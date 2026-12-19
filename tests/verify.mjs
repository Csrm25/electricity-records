import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const core = require('../app.js');

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`PASS: ${name}`);
  passed++;
}

// 1. Standing charge acceptance test: 10 kWh @ 28.391p + 61.18p = £3.45 (NEVER £4.06)
test('Standing charge £3.45 acceptance test', () => {
  const est = core.calculateElectricityEstimate(10, '2026-10-25', core.DEFAULT_TARIFFS);
  assert.equal(est.total_cost_pence, 345, 'total should be 345p (£3.45)');
  assert.equal(est.standing_charge_pence, 61, 'standing should be 61p (£0.61)');
  assert.equal(est.usage_cost_pence, 284, 'usage should be 284p (£2.84)');
  assert.equal(core.formatGBP(est.total_cost_pence), '£3.45');
  assert.equal(core.formatGBP(est.usage_cost_pence), '£2.84');
  assert.equal(core.formatGBP(est.standing_charge_pence), '£0.61');
  assert.equal(est.usage_cost_pence + est.standing_charge_pence, est.total_cost_pence);
  assert.notEqual(est.total_cost_pence, 406);
});

// 2. Segmented periods: pre-smart-meter, partial Oct 2026 (22nd-31st), Nov & Dec 2026
test('Segmented periods (pre-smart, partial Oct, Nov, Dec)', () => {
  const elec = [
    { date: '2026-09-09', usage_kwh: 9, total_cost_pence: 300 },
    { date: '2026-10-10', usage_kwh: 10, total_cost_pence: 345 },
    { date: '2026-10-22', usage_kwh: 10, total_cost_pence: 345 },
    { date: '2026-10-31', usage_kwh: 11, total_cost_pence: 373 },
    { date: '2026-11-15', usage_kwh: 12, total_cost_pence: 402 },
    { date: '2026-12-05', usage_kwh: 14, total_cost_pence: 459 }
  ];
  const gas = [
    { date: '2026-10-25', usage_kwh: 20, total_cost_pence: 180 },
    { date: '2026-11-15', usage_kwh: 30, total_cost_pence: 250 },
    { date: '2026-12-05', usage_kwh: 40, total_cost_pence: 330 }
  ];
  const periods = core.buildSegmentedPeriods(elec, gas, '2026-10-22');
  assert.equal(periods.length, 4);

  assert.equal(periods[0].label, 'Smart meter 前（非準確，分開計算）');
  assert.equal(periods[0].badge, '非準確');
  assert.equal(periods[0].days, 2);

  assert.equal(periods[1].start_date, '2026-10-22');
  assert.equal(periods[1].end_date, '2026-10-31');
  assert.equal(periods[1].days, 3);

  assert.equal(periods[2].label, '2026年11月');
  assert.equal(periods[2].badge, 'Smart meter 準確');

  assert.equal(periods[3].label, '2026年12月');
  assert.equal(periods[3].badge, 'Smart meter 準確');
});

// 3. CSV import parsing + duplicate date skip & overwrite
test('CSV parsing (9 September 2026 & ISO) + duplicate skip/overwrite', () => {
  const csv = [
    'Period,Electricity Cost (£),Electricity Consumption (kwh),Gas Cost (£),Gas Consumption (kwh)',
    '9 September 2026,3.02,9.0,1.50,15.0',
    '2026-10-25,3.45,10.0,2.00,20.0'
  ].join('\n');

  const parsed = core.parseCsvText(csv, '2026-10-22', core.DEFAULT_SETTINGS);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.elec.length, 2);
  assert.equal(parsed.gas.length, 2);
  assert.equal(parsed.elec[0].date, '2026-09-09');
  assert.equal(parsed.elec[0].note, core.PRE_SMART_NOTE);
  assert.equal(parsed.elec[1].date, '2026-10-25');
  assert.equal(parsed.elec[1].note, core.SMART_NOTE);
  assert.equal(parsed.gas[0].usage_m3, null, 'CSV gas must leave usage_m3 empty');

  const existing = [{ date: '2026-10-25', usage_kwh: 5.0, total_cost_pence: 200 }];
  const skipRes = core.applyImportMerge(existing, parsed.elec, 'skip');
  assert.equal(skipRes.skipped, 1);
  assert.equal(skipRes.added, 1);
  assert.equal(skipRes.records.find((r) => r.date === '2026-10-25').total_cost_pence, 200);

  const overwriteRes = core.applyImportMerge(existing, parsed.elec, 'overwrite');
  assert.equal(overwriteRes.overwritten, 1);
  assert.equal(overwriteRes.added, 1);
  assert.equal(overwriteRes.records.find((r) => r.date === '2026-10-25').total_cost_pence, 345);
});

// 4. Gas kWh-only, m3-only without factor, m3-only with factor
test('Gas kWh vs m3 separation with/without conversion factor', () => {
  const kwhOnly = core.getGasDisplayUsage({ usage_kwh: 25, usage_m3: null }, null);
  assert.equal(kwhOnly.kwh, 25);
  assert.equal(kwhOnly.m3, null);
  assert.equal(kwhOnly.needs_factor_prompt, false);

  const m3NoFactor = core.getGasDisplayUsage({ usage_kwh: null, usage_m3: 3.5 }, null);
  assert.equal(m3NoFactor.kwh, null);
  assert.equal(m3NoFactor.m3, 3.5);
  assert.equal(m3NoFactor.approx_kwh_from_m3, null);
  assert.equal(m3NoFactor.needs_factor_prompt, true);

  const m3WithFactor = core.getGasDisplayUsage({ usage_kwh: null, usage_m3: 3.5 }, 11.2);
  assert.equal(m3WithFactor.kwh, null);
  assert.equal(m3WithFactor.m3, 3.5);
  assert.ok(Math.abs(m3WithFactor.approx_kwh_from_m3 - 39.2) < 0.001);
  assert.equal(m3WithFactor.needs_factor_prompt, false);
});

// 5. Storage hygiene: sanitizeNote 300-char cap & formatBytes
test('Note 300-char cap and byte size formatting', () => {
  const longNote = '  ' + 'a'.repeat(350) + '  ';
  assert.equal(core.sanitizeNote(longNote).length, 300);
  assert.equal(core.formatBytes(4.2 * 1024 * 1024), '4.2 MB');
  assert.equal(core.formatBytes(165 * 1024), '165 KB');
});

// 6. BOM + whitespace + £ sign CSV import
test('CSV parsing with UTF-8 BOM, whitespace, and £ signs', () => {
  const csvWithBom = '\uFEFFPeriod, Electricity Cost (£), Electricity Consumption (kwh), Gas Cost (£), Gas Consumption (kwh)\r\n' +
    '  9 September 2026 , £3.02 , 9.0 , £1.50 , 15.0 \r\n' +
    '2026-10-25, £3.45 , 10.0 , , \r\n';
  const parsed = core.parseCsvText(csvWithBom, '2026-10-22', core.DEFAULT_SETTINGS);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.elec.length, 2);
  assert.equal(parsed.gas.length, 1);
  assert.equal(parsed.elec[0].total_cost_pence, 302);
  assert.equal(parsed.elec[1].total_cost_pence, 345);
});

// 7. Gas m3 CSV separation + N/A / - / — skipping + intra-CSV duplicate flag
test('CSV gas m3 separation, N/A skipping, and intra-CSV duplicate detection', () => {
  const csv = [
    'Period,Electricity Cost (£),Electricity Consumption (kwh),Gas Cost (£),Gas m3',
    '2026-11-01,N/A,-,£2.10,2.5',
    '2026-11-02,—,N/A,N/A,-',
    '2026-11-01,£3.45,10.0,,'
  ].join('\n');
  const parsed = core.parseCsvText(csv, '2026-10-22', core.DEFAULT_SETTINGS);
  assert.equal(parsed.gas.length, 1);
  assert.equal(parsed.gas[0].usage_m3, 2.5);
  assert.equal(parsed.gas[0].usage_kwh, null, 'm3 must NEVER map to usage_kwh');
  assert.equal(parsed.elec.length, 1, 'N/A/- row must be skipped');
  assert.equal(parsed.elec[0].usage_kwh, 10.0);
  assert.ok(parsed.dupDates.includes('2026-11-01'), 'must flag duplicate date inside same CSV');
});

// 8. Strict per-period tariff lookup (open-ended, pre-range, gap)
test('Strict per-period tariff lookup without silent wrong fallback', () => {
  const tariffs = [
    { start_date: '2026-09-08', end_date: '2026-09-30', unit_rate_p: 26.811, standing_charge_p: 60.31 },
    { start_date: '2026-10-05', end_date: null, unit_rate_p: 28.391, standing_charge_p: 61.18 }
  ];
  assert.equal(core.getTariffForDate('2026-09-01', tariffs), null, 'pre-range must return null');
  assert.equal(core.getTariffForDate('2026-10-02', tariffs), null, 'gap must return null');
  assert.equal(core.getTariffForDate('2026-09-15', tariffs).unit_rate_p, 26.811);
  assert.equal(core.getTariffForDate('2026-12-19', tariffs).unit_rate_p, 28.391, 'open-ended must match');
  assert.equal(core.getTariffForDate('2026-12-19', []), null, 'empty tariffs must return null');
});

console.log(`\nAll ${passed} tests passed.`);
