'use strict';
/**
 * District dashboard views built ON TOP of the already-protected aggregates in district.js (overview, one village, map).
 * Nothing here reads a person: every number is picked from the output of villageHealth / outbreakTrends / maternalChild / highRisk /
 * medicines / allocation, so small-cell hiding and complementary suppression have already been applied across all villages
 * before one village is picked out. Do not compute a new count from ctx.patients in this file.
 */
const D = require('./district');
const { VILLAGES } = require('./geo');

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k] === undefined ? null : o[k]]));

function overview(ctx) {
  const health = D.villageHealth(ctx), mch = D.maternalChild(ctx), risk = D.highRisk(ctx), out = D.outbreakTrends(ctx.db, ctx.now), med = D.medicines(ctx), plan = D.allocation(ctx);
  const hosp = med.facilities.hospitals;
  const h = health.district, m = mch.district, r = risk.district;
  return {
    kpis: {
      registered: h.registered, screened: h.screened, coverage_pct: h.coverage_pct, high_or_urgent: h.high_or_urgent, high_pct: h.high_pct,
      priority_people: r.priority_people, priority_per_100: r.priority_per_100,
      active_pregnancies: m.active, high_risk_pregnancies: m.high_risk, immunised_pct: m.imm_pct, children_overdue_vaccine: m.vacc_overdue,
      fever_cases_14d: out.cases_14d, fever_trend: out.district_trend,
      hospitals_with_stockout: hosp.filter((x) => x.summary.out > 0).length, hospitals_total: hosp.length,
      stockout_items: hosp.reduce((s, x) => s + x.summary.out, 0), low_items: hosp.reduce((s, x) => s + x.summary.low, 0),
      stale_hospitals: hosp.filter((x) => x.summary.unknown > 0).length,
      home_low_supply_pct: med.household.district.low_supply_pct
    },
    alert_villages: out.alert_villages, watch_villages: out.watch_villages,
    top_villages: plan.villages.filter((v) => !v.low_data).slice(0, 5).map((v) => ({ ...pick(v, ['rank', 'village', 'score', 'band']), reasons: v.drivers.slice(0, 2).map((x) => x.text) })),
    low_data_villages: plan.villages.filter((v) => v.low_data).map((v) => v.village),
    district_actions: plan.district_actions.slice(0, 6)
  };
}

/** Where each village sits on a map. Positions are village centres, never a household. Villages with very few people get no score. */
function map(ctx) {
  const plan = D.allocation(ctx), risk = D.highRisk(ctx), out = D.outbreakTrends(ctx.db, ctx.now);
  const rr = new Map(risk.villages.map((v) => [v.village, v])), oo = new Map(out.villages.map((v) => [v.village, v]));
  const markers = [], offMap = [];
  for (const v of plan.villages) {
    const ll = VILLAGES[v.village];
    if (!ll) { offMap.push(v.village); continue; }
    markers.push({
      village: v.village, lat: ll[0], lng: ll[1], low_data: v.low_data,
      score: v.low_data ? null : v.score, band: v.low_data ? 'low_data' : v.band, rank: v.low_data ? null : v.rank,
      priority_per_100: v.low_data ? null : (rr.get(v.village) || {}).priority_per_100 ?? null,
      fever_status: (oo.get(v.village) || {}).status || 'normal'
    });
  }
  return { markers, villages_without_position: offMap };
}

/** Everything about one village, picked from the already-protected district tables. Returns null for a village that is not in the district. */
function village(ctx, name) {
  if (!ctx.villages.includes(name)) return null;
  const health = D.villageHealth(ctx), out = D.outbreakTrends(ctx.db, ctx.now), mch = D.maternalChild(ctx), risk = D.highRisk(ctx), plan = D.allocation(ctx);
  const of = (rows) => rows.find((r) => r.village === name) || null;
  const p = of(plan.villages), o = of(out.villages), keys = out.weeks.map((_, i) => `w${i}`);
  const low = !!(p && p.low_data);
  return {
    village: name, low_data: low,
    health: of(health.villages), mch: of(mch.villages), risk: of(risk.villages),
    outbreak: o && { status: o.status, trend: o.trend, times_normal: o.times_normal, total12: o.total12, weeks: out.weeks, counts: keys.map((k) => o[k]) },
    plan: p && { rank: low ? null : p.rank, score: low ? null : p.score, band: low ? 'low_data' : p.band, components: low ? null : p.components, weights: plan.weights, drivers: p.drivers, actions: p.actions },
    district: { health: health.district, mch: mch.district, risk: risk.district },
    note: 'Counts and rates only. A figure shown as hidden was too small to show without pointing at a person.'
  };
}

module.exports = { overview, map, village };
