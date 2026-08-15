/*
 * Port of the Samsung Health export extractor to client-side JS.
 *
 * Format gotchas this replicates (each one learned by getting a wrong
 * number out first -- see samsung-health-report skill notes):
 *   - Row 1 of every CSV is a metadata comment, not the header (handled
 *     in csv.js via parseSamsungCsv).
 *   - Data rows are often one field longer than the header; the extra
 *     trailing field is dropped, not shifted (handled in csv.js).
 *   - Timestamps are naive local-ish strings with no offset applied.
 *     Only sleep needs an explicit tz-hours correction before bucketing
 *     by calendar day -- otherwise nights look like they start mid-afternoon.
 *   - Sleep has duplicate overlapping entries per night from repeated
 *     sensor syncs; we keep the single longest session per assigned night.
 *   - Duration units differ: exercise duration & activity active_time/
 *     exercise_time are milliseconds; sleep_duration is minutes.
 *   - Pedometer day summaries can have multiple rows per day (phone +
 *     watch); we take max(step_count) per day as a conservative de-dup.
 *
 * All date math is done in a fabricated "naive" epoch via Date.UTC so the
 * browser's local timezone never leaks into day-bucketing.
 */

const DAY_MS = 86400000;

function pad2(n) { return String(n).padStart(2, '0'); }

// Parse a Samsung Health timestamp string ("YYYY-MM-DD[ HH:mm:ss[.SSS]]",
// with optional 'T' separator) into a naive-epoch number (ms), or null.
function parseTs(s) {
  if (s === undefined || s === null || s === '') return null;
  const str = String(s).trim();
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m;
  return Date.UTC(+y, +mo - 1, +d, +(h || 0), +(mi || 0), +(se || 0));
}

function fmtYMD(ms) {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function dateOnly(ms) {
  const dt = new Date(ms);
  return Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
}

// Merge a night's raw sleep intervals into disjoint segments: intervals
// that overlap (typically repeated sensor syncs of the same session, one
// superseding the next with a longer end time) collapse into one; genuinely
// separate segments (e.g. a short wake-up gap mid-night) stay separate and
// their durations are summed. This is the fix for the "one long sync wins,
// the other segment is silently dropped" bug -- taking a naive max(duration)
// across raw rows undercounts nights with more than one real segment.
function mergeSleepIntervals(intervals) {
  const sorted = intervals.slice().sort((a, b) => a.start - b.start);
  const merged = [];
  for (const iv of sorted) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) {
      if (iv.end > last.end) last.end = iv.end;
      if (iv.score !== null) last.spans.push({ dur: iv.end - iv.start, score: iv.score });
    } else {
      merged.push({ start: iv.start, end: iv.end, spans: iv.score !== null ? [{ dur: iv.end - iv.start, score: iv.score }] : [] });
    }
  }
  let totalMin = 0;
  let bestScore = null, bestSpan = -1;
  for (const seg of merged) {
    totalMin += (seg.end - seg.start) / 60000;
    for (const c of seg.spans) {
      if (c.dur > bestSpan) { bestSpan = c.dur; bestScore = c.score; }
    }
  }
  return { totalMin, bestScore };
}

function dateRange(startMs, days) {
  const out = [];
  for (let i = 0; i < days; i++) out.push(fmtYMD(startMs + i * DAY_MS));
  return out;
}

// --- generic per-day aggregation helpers -----------------------------

function aggMaxByDate(rows, dateFn, valueCols) {
  const map = new Map();
  for (const r of rows) {
    const ms = dateFn(r);
    if (ms === null) continue;
    const key = fmtYMD(ms);
    let entry = map.get(key);
    if (!entry) { entry = {}; map.set(key, entry); }
    for (const col of valueCols) {
      const v = toNum(r[col]);
      if (Number.isNaN(v)) continue;
      if (entry[col] === undefined || v > entry[col]) entry[col] = v;
    }
  }
  return map;
}

function aggSumByDate(rows, dateFn, valueCols) {
  const map = new Map();
  for (const r of rows) {
    const ms = dateFn(r);
    if (ms === null) continue;
    const key = fmtYMD(ms);
    let entry = map.get(key);
    if (!entry) { entry = {}; map.set(key, entry); }
    for (const col of valueCols) {
      const v = toNum(r[col]);
      if (Number.isNaN(v)) continue;
      entry[col] = (entry[col] || 0) + v;
    }
  }
  return map;
}

function aggMeanByDate(rows, dateFn, col) {
  const sums = new Map();
  const counts = new Map();
  for (const r of rows) {
    const ms = dateFn(r);
    if (ms === null) continue;
    const key = fmtYMD(ms);
    const v = toNum(r[col]);
    if (Number.isNaN(v)) continue;
    sums.set(key, (sums.get(key) || 0) + v);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const out = new Map();
  for (const [k, sum] of sums) out.set(k, sum / counts.get(k));
  return out;
}

function inWindow(ms, startMs, endMs) {
  return ms !== null && ms >= startMs && ms <= endMs + DAY_MS;
}

// --- main entry point --------------------------------------------------

// csvMap: { basename: rawCsvText } for every .csv in the export (jsons/
// subfolder already excluded by the caller).
// opts: { days: 7|30, end: 'YYYY-MM-DD'|null, tzHours: number, goals: {...} }
function extractHealthData(csvMap, opts) {
  const tzMs = (opts.tzHours || 0) * 3600000;

  const stepsCsv = loadSamsungCsv(csvMap, /tracker\.pedometer_day_summary/);
  const actCsv = loadSamsungCsv(csvMap, /shealth\.activity\.day_summary/);
  const nutCsv = loadSamsungCsv(csvMap, /health\.nutrition\./);
  const waterCsv = loadSamsungCsv(csvMap, /health\.water_intake/);
  const hrCsv = loadSamsungCsv(csvMap, /tracker\.heart_rate/);
  const stressCsv = loadSamsungCsv(csvMap, /shealth\.stress\.\d/);
  const sleepCsv = loadSamsungCsv(csvMap, /shealth\.sleep\.\d/);
  const weightCsv = loadSamsungCsv(csvMap, /health\.weight\./);
  const exCsv = loadSamsungCsv(csvMap, /shealth\.exercise\.\d/);

  const foundFiles = {
    steps: !!stepsCsv, activity: !!actCsv, nutrition: !!nutCsv, water: !!waterCsv,
    heart_rate: !!hrCsv, stress: !!stressCsv, sleep: !!sleepCsv, weight: !!weightCsv,
    exercise: !!exCsv,
  };

  // ---- determine window ----
  let endMs;
  if (opts.end) {
    const [y, m, d] = opts.end.split('-').map(Number);
    endMs = Date.UTC(y, m - 1, d);
  } else if (stepsCsv && stepsCsv.rows.length) {
    let max = -Infinity;
    for (const r of stepsCsv.rows) {
      const ms = parseTs(r.day_time);
      if (ms !== null) max = Math.max(max, dateOnly(ms));
    }
    endMs = max === -Infinity ? dateOnly(Date.now()) : max;
  } else {
    endMs = dateOnly(Date.now());
  }
  const days = opts.days;
  const startMs = endMs - (days - 1) * DAY_MS;
  const dateStrs = dateRange(startMs, days);

  // ---- steps: groupby day, max(step_count), max(distance) ----
  const stepsDaily = stepsCsv
    ? aggMaxByDate(stepsCsv.rows.filter(r => inWindow(parseTs(r.day_time), startMs, endMs)),
        r => parseTs(r.day_time), ['step_count', 'distance'])
    : new Map();

  // ---- activity: groupby day, max(calorie/active_time/exercise_time) ----
  const actDaily = actCsv
    ? aggMaxByDate(actCsv.rows.filter(r => inWindow(parseTs(r.day_time), startMs, endMs)),
        r => parseTs(r.day_time), ['calorie', 'active_time', 'exercise_time'])
    : new Map();

  // ---- nutrition: groupby day, sum macros ----
  const nutDaily = nutCsv
    ? aggSumByDate(nutCsv.rows.filter(r => inWindow(parseTs(r.start_time), startMs, endMs)),
        r => parseTs(r.start_time), ['calorie', 'protein', 'carbohydrate', 'total_fat', 'dietary_fiber', 'sugar'])
    : new Map();

  // ---- water: groupby day, sum(amount) ----
  const waterDaily = waterCsv
    ? aggSumByDate(waterCsv.rows.filter(r => inWindow(parseTs(r.start_time), startMs, endMs)),
        r => parseTs(r.start_time), ['amount'])
    : new Map();

  // ---- heart rate ----
  const HR_START = 'com.samsung.health.heart_rate.start_time';
  const HR_AVG = 'com.samsung.health.heart_rate.heart_rate';
  const HR_MIN = 'com.samsung.health.heart_rate.min';
  const HR_MAX = 'com.samsung.health.heart_rate.max';
  let hrAvgDaily = new Map(), hrMinDaily = new Map(), hrMaxDaily = new Map();
  if (hrCsv && hrCsv.header.includes(HR_START)) {
    const hw = hrCsv.rows.filter(r => inWindow(parseTs(r[HR_START]), startMs, endMs));
    hrAvgDaily = aggMeanByDate(hw, r => parseTs(r[HR_START]), HR_AVG);
    const mins = new Map(), maxs = new Map();
    for (const r of hw) {
      const ms = parseTs(r[HR_START]);
      if (ms === null) continue;
      const key = fmtYMD(ms);
      const vmin = toNum(r[HR_MIN]), vmax = toNum(r[HR_MAX]);
      if (!Number.isNaN(vmin)) mins.set(key, mins.has(key) ? Math.min(mins.get(key), vmin) : vmin);
      if (!Number.isNaN(vmax)) maxs.set(key, maxs.has(key) ? Math.max(maxs.get(key), vmax) : vmax);
    }
    hrMinDaily = mins; hrMaxDaily = maxs;
  }

  // ---- stress: groupby day, mean(score) ----
  let stressDaily = new Map();
  if (stressCsv && stressCsv.header.includes('start_time')) {
    const stw = stressCsv.rows.filter(r => inWindow(parseTs(r.start_time), startMs, endMs));
    stressDaily = aggMeanByDate(stw, r => parseTs(r.start_time), 'score');
  }

  // ---- sleep: group by WAKE-UP date (not bedtime), merge overlapping
  // resync duplicates, sum genuinely separate segments within a night ----
  // Wake-date keying matches how people actually refer to a night's sleep
  // ("my Aug 14 sleep" = whatever I woke up from on the morning of Aug 14),
  // and matches the convention other sleep trackers (Fitbit, Apple Health,
  // Oura) use -- bedtime-date keying puts a session that runs past midnight
  // under the previous day, which reads as wrong to anyone checking "today".
  const SLEEP_START = 'com.samsung.health.sleep.start_time';
  const SLEEP_END = 'com.samsung.health.sleep.end_time';
  const sleepDurByNight = new Map(); // wake date -> {sleep_duration, sleep_score}
  if (sleepCsv && sleepCsv.header.includes(SLEEP_START)) {
    const byWakeDate = new Map(); // wake date -> raw {start, end, score}[]
    for (const r of sleepCsv.rows) {
      const rawStart = parseTs(r[SLEEP_START]);
      if (rawStart === null) continue;
      const localStart = rawStart + tzMs;
      const rawEnd = parseTs(r[SLEEP_END]);
      let localEnd;
      if (rawEnd !== null) {
        localEnd = rawEnd + tzMs;
      } else {
        const durMin = toNum(r.sleep_duration);
        if (Number.isNaN(durMin)) continue;
        localEnd = localStart + durMin * 60000;
      }
      if (localEnd <= localStart) continue;
      const wakeDate = fmtYMD(localEnd);
      if (!dateStrs.includes(wakeDate)) continue;
      const scoreVal = toNum(r.sleep_score);
      const list = byWakeDate.get(wakeDate) || [];
      list.push({ start: localStart, end: localEnd, score: Number.isNaN(scoreVal) ? null : scoreVal });
      byWakeDate.set(wakeDate, list);
    }
    for (const [wakeDate, intervals] of byWakeDate) {
      const { totalMin, bestScore } = mergeSleepIntervals(intervals);
      sleepDurByNight.set(wakeDate, { sleep_duration: totalMin, sleep_score: bestScore });
    }
  }

  // ---- weight points ----
  const weightPts = [];
  if (weightCsv) {
    for (const r of weightCsv.rows) {
      const ms = parseTs(r.start_time);
      const w = toNum(r.weight);
      if (ms !== null && !Number.isNaN(w) && inWindow(ms, startMs, endMs)) {
        weightPts.push({ date: fmtYMD(ms), weight: w });
      }
    }
    weightPts.sort((a, b) => a.date.localeCompare(b.date));
  }

  // ---- exercise sessions ----
  const exList = [];
  const EX_START = 'com.samsung.health.exercise.start_time';
  const EX_DUR = 'com.samsung.health.exercise.duration';
  const EX_CAL = 'com.samsung.health.exercise.calorie';
  const EX_TYPE = 'com.samsung.health.exercise.exercise_type';
  const typeMap = { '1001': 'Walking', '1002': 'Running', '0': 'Other/Custom' };
  if (exCsv && exCsv.header.includes(EX_START)) {
    const ew = exCsv.rows
      .map(r => ({ r, ms: parseTs(r[EX_START]) }))
      .filter(x => inWindow(x.ms, startMs, endMs))
      .sort((a, b) => a.ms - b.ms);
    for (const { r, ms } of ew) {
      const dur = toNum(r[EX_DUR]);
      const cal = toNum(r[EX_CAL]);
      const typeRaw = r[EX_TYPE];
      const dt = new Date(ms);
      const dateStr = `${fmtYMD(ms)} ${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}`;
      exList.push({
        date: dateStr,
        type: typeMap[String(typeRaw)] || String(typeRaw),
        duration_min: Number.isNaN(dur) ? null : Math.round((dur / 60000) * 10) / 10,
        calorie: Number.isNaN(cal) ? null : Math.round(cal * 10) / 10,
      });
    }
  }

  // ---- assemble per-day records ----
  const dayRecords = dateStrs.map(d => {
    const st = stepsDaily.get(d) || {};
    const ac = actDaily.get(d) || {};
    const nu = nutDaily.get(d) || {};
    const waEntry = waterDaily.get(d);
    const wa = waEntry ? waEntry.amount : 0;
    const sl = sleepDurByNight.get(d);
    const sleepMin = sl ? sl.sleep_duration : null;
    return {
      date: d,
      steps: Math.round(st.step_count || 0),
      distance_m: Math.round(st.distance || 0),
      active_calorie: Math.round(ac.calorie || 0),
      active_time_min: Math.round(((ac.active_time || 0) / 60000) * 10) / 10,
      exercise_time_min: Math.round(((ac.exercise_time || 0) / 60000) * 10) / 10,
      cal_in: Math.round(nu.calorie || 0),
      protein: Math.round((nu.protein || 0) * 10) / 10,
      carb: Math.round((nu.carbohydrate || 0) * 10) / 10,
      fat: Math.round((nu.total_fat || 0) * 10) / 10,
      fiber: Math.round((nu.dietary_fiber || 0) * 10) / 10,
      sugar: Math.round((nu.sugar || 0) * 10) / 10,
      water_ml: Math.round(wa || 0),
      sleep_hr: sleepMin !== null && sleepMin !== undefined ? Math.round((sleepMin / 60) * 100) / 100 : null,
      sleep_score: sl && sl.sleep_score !== null && sl.sleep_score !== undefined ? sl.sleep_score : null,
      avg_hr: hrAvgDaily.has(d) ? hrAvgDaily.get(d) : null,
      min_hr: hrMinDaily.has(d) ? hrMinDaily.get(d) : null,
      max_hr: hrMaxDaily.has(d) ? hrMaxDaily.get(d) : null,
      stress_avg: stressDaily.has(d) ? Math.round(stressDaily.get(d)) : null,
    };
  });

  const stepsArr = dayRecords.map(d => d.steps);
  const daysWithCal = dayRecords.filter(d => d.cal_in > 0);
  const sleepVals = dayRecords.filter(d => d.sleep_hr).map(d => d.sleep_hr);

  const avg = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

  const goals = opts.goals;
  const summary = {
    avg_steps: Math.round(avg(stepsArr)),
    days_hit_step_goal: stepsArr.filter(s => s >= goals.step_goal).length,
    avg_cal_in: daysWithCal.length ? Math.round(avg(daysWithCal.map(d => d.cal_in))) : 0,
    avg_protein: daysWithCal.length ? Math.round(avg(daysWithCal.map(d => d.protein)) * 10) / 10 : 0,
    days_logged_food: daysWithCal.length,
    avg_sleep_hr: sleepVals.length ? Math.round(avg(sleepVals) * 100) / 100 : null,
    nights_with_sleep_data: sleepVals.length,
    total_exercise_sessions: exList.length,
    total_water_days: dayRecords.filter(d => d.water_ml > 0).length,
  };

  return {
    start: dateStrs[0], end: dateStrs[dateStrs.length - 1], period_days: days,
    dates: dateStrs, days: dayRecords,
    weight_points: weightPts, exercise_sessions: exList,
    goals, summary, _foundFiles: foundFiles,
  };
}
