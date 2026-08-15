/*
 * Dashboard rendering (Chart.js) + standalone single-file export.
 *
 * Design note: renderDashboard/ensureChartJs/fmtDate/fmtNum/bootDashboard
 * are plain named `function` declarations (not arrow fns/const) on purpose
 * -- buildStandaloneHtml() re-embeds their exact source via .toString()
 * into the downloadable report, so the live in-app view and the
 * downloaded standalone HTML file are always running identical code with
 * zero duplication.
 */

function fmtDate(d) {
  return new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
function fmtNum(n) { return n === null || n === undefined ? '—' : n.toLocaleString(); }

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    // crossOrigin makes this a CORS request (transparent response) instead
    // of the browser's default no-cors script load (opaque response) --
    // both are cacheable by the service worker, but a transparent response
    // lets it check res.ok instead of guessing from an opaque one.
    s.crossOrigin = 'anonymous';
    s.src = src; s.onload = resolve; s.onerror = reject;
    document.head.appendChild(s);
  });
}

function ensureChartJs() {
  if (window.Chart) return Promise.resolve();
  const sources = [
    'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.0/chart.umd.min.js',
    'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js',
    'https://unpkg.com/chart.js@4.4.0/dist/chart.umd.min.js',
  ];
  let p = Promise.reject();
  for (const src of sources) {
    p = p.catch(() => loadScript(src));
  }
  return p.then(() => { if (!window.Chart) throw new Error('Chart.js failed to load from all sources'); });
}

function renderDashboard() {
  // destroy any charts from a previous render (re-upload / regenerate)
  if (window.__healthCharts) window.__healthCharts.forEach(c => c.destroy());
  window.__healthCharts = [];
  const track = (c) => { window.__healthCharts.push(c); return c; };

  Chart.defaults.font.family = "'Inter',sans-serif";
  Chart.defaults.color = '#8996ab';
  Chart.defaults.font.size = 11;
  const GRID = 'rgba(255,255,255,0.06)';

  const days = DATA.days;
  const goals = DATA.goals || { step_goal: 8000, calorie_goal: 2400, protein_goal: 140, carb_goal: 290, fat_goal: 70, sleep_goal: 7.5 };
  const period = DATA.period_days || days.length;
  const shortDates = days.map(d => fmtDate(d.date));

  // ---------- Header ----------
  document.getElementById('pageTitle').textContent = period + '-DAY LOG';
  document.getElementById('rangeLabel').textContent = fmtDate(DATA.start) + ' → ' + fmtDate(DATA.end);

  // ---------- KPI strip ----------
  const s = DATA.summary;
  const kpis = [
    { label: 'Avg Steps/Day', value: fmtNum(s.avg_steps), sub: s.days_hit_step_goal + '/' + period + ' days hit ' + fmtNum(goals.step_goal) + ' goal', cls: 'amber' },
    { label: 'Avg Protein', value: (s.avg_protein || 0) + 'g', sub: 'vs ' + goals.protein_goal + 'g target · logged days only', cls: 'coral' },
    { label: 'Avg Sleep', value: (s.avg_sleep_hr !== null && s.avg_sleep_hr !== undefined ? s.avg_sleep_hr + 'h' : '—'), sub: s.nights_with_sleep_data + '/' + period + ' nights recorded', cls: 'blue' },
    { label: 'Exercise Sessions', value: s.total_exercise_sessions, sub: 'logged this period', cls: 'mint' },
  ];
  document.getElementById('kpiStrip').innerHTML = kpis.map(k =>
    '<div class="kpi ' + k.cls + '"><div class="bar"></div>' +
    '<div class="label">' + k.label + '</div>' +
    '<div class="value">' + k.value + '</div>' +
    '<div class="sub">' + k.sub + '</div></div>'
  ).join('');

  // ---------- Tabs ----------
  document.querySelectorAll('.tab').forEach(tab => {
    tab.onclick = () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById('panel-' + tab.dataset.tab).classList.add('active');
    };
  });

  // ---------- Steps ----------
  const bestSteps = days.length ? Math.max.apply(null, days.map(d => d.steps)) : 0;
  const totalSteps = days.reduce((sum, d) => sum + d.steps, 0);
  document.getElementById('stepsNote').textContent =
    'Dashed line = ' + fmtNum(goals.step_goal) + ' step target. Bars below the line are under-goal days.';
  document.getElementById('stepsFlag').innerHTML =
    '<span>' + (s.days_hit_step_goal === 0 ? '⚠' : '✓') + '</span><span><b>' + s.days_hit_step_goal + ' of ' + period + ' days</b> hit the ' + fmtNum(goals.step_goal) + '-step target. Best day was <b>' + fmtNum(bestSteps) + '</b> steps. Total: <b>' + fmtNum(totalSteps) + '</b> steps this period.</span>';

  track(new Chart(document.getElementById('chartSteps'), {
    type: 'bar',
    data: { labels: shortDates, datasets: [
      { data: days.map(d => d.steps), backgroundColor: days.map(d => d.steps >= goals.step_goal ? '#38d9a9' : '#ffb020'), borderRadius: 3, barThickness: period <= 7 ? 18 : 8 },
      { type: 'line', data: days.map(() => goals.step_goal), borderColor: '#ff6b5e', borderDash: [5, 4], pointRadius: 0, borderWidth: 1.5 },
    ] },
    options: {
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.datasetIndex === 0 ? c.parsed.y.toLocaleString() + ' steps' : fmtNum(goals.step_goal) + ' goal' } } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8, font: { size: 9 } } }, y: { grid: { color: GRID }, ticks: { font: { size: 9 } } } },
      responsive: true, maintainAspectRatio: false,
    },
  }));

  track(new Chart(document.getElementById('chartActive'), {
    type: 'bar',
    data: { labels: shortDates, datasets: [
      { label: 'Active min', data: days.map(d => d.active_time_min), backgroundColor: '#7c9cff', borderRadius: 3, barThickness: period <= 7 ? 14 : 6 },
      { label: 'Exercise min', data: days.map(d => d.exercise_time_min), backgroundColor: '#ffb020', borderRadius: 3, barThickness: period <= 7 ? 14 : 6 },
    ] },
    options: {
      plugins: { legend: { display: true, labels: { boxWidth: 10, font: { size: 10 } } } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8, font: { size: 9 } } }, y: { grid: { color: GRID }, ticks: { font: { size: 9 } } } },
      responsive: true, maintainAspectRatio: false,
    },
  }));

  const totalActiveMin = Math.round(days.reduce((sum, d) => sum + d.active_time_min, 0));
  const totalExerciseMin = Math.round(days.reduce((sum, d) => sum + d.exercise_time_min, 0));
  document.getElementById('activeStats').innerHTML =
    '<div class="stat-row"><span class="k">Total active minutes</span><span class="v">' + fmtNum(totalActiveMin) + ' min</span></div>' +
    '<div class="stat-row"><span class="k">Total exercise minutes</span><span class="v">' + fmtNum(totalExerciseMin) + ' min</span></div>';

  // ---------- Nutrition ----------
  document.getElementById('calNote').textContent =
    'Dashed line = ' + fmtNum(goals.calorie_goal) + ' kcal target. Gaps = days with no food logged.';

  track(new Chart(document.getElementById('chartCalories'), {
    type: 'line',
    data: { labels: shortDates, datasets: [
      { data: days.map(d => d.cal_in > 0 ? d.cal_in : null), borderColor: '#ffb020', backgroundColor: 'rgba(255,176,32,0.12)', fill: true, tension: 0.3, spanGaps: false, pointRadius: 3, pointBackgroundColor: '#ffb020' },
      { data: days.map(() => goals.calorie_goal), borderColor: '#ff6b5e', borderDash: [5, 4], pointRadius: 0, borderWidth: 1.5 },
    ] },
    options: {
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.datasetIndex === 0 ? c.parsed.y + ' kcal' : fmtNum(goals.calorie_goal) + ' goal' } } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8, font: { size: 9 } } }, y: { grid: { color: GRID }, ticks: { font: { size: 9 } } } },
      responsive: true, maintainAspectRatio: false,
    },
  }));

  const macroConf = {
    protein: { color: '#38d9a9', goal: goals.protein_goal, key: 'protein' },
    carb: { color: '#7c9cff', goal: goals.carb_goal, key: 'carb' },
    fat: { color: '#ffb020', goal: goals.fat_goal, key: 'fat' },
  };
  const macroChart = track(new Chart(document.getElementById('chartMacro'), {
    type: 'bar',
    data: { labels: shortDates, datasets: [
      { data: days.map(d => d.cal_in > 0 ? d.protein : null), backgroundColor: '#38d9a9', borderRadius: 3, barThickness: period <= 7 ? 18 : 8 },
      { type: 'line', data: days.map(() => goals.protein_goal), borderColor: '#ff6b5e', borderDash: [5, 4], pointRadius: 0, borderWidth: 1.5 },
    ] },
    options: {
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.datasetIndex === 0 ? c.parsed.y + 'g' : 'goal' } } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8, font: { size: 9 } } }, y: { grid: { color: GRID }, ticks: { font: { size: 9 } } } },
      responsive: true, maintainAspectRatio: false,
    },
  }));
  document.querySelectorAll('.toggle-btn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.toggle-btn').forEach(b => b.classList.remove('on'));
      btn.classList.add('on');
      const m = macroConf[btn.dataset.macro];
      macroChart.data.datasets[0].data = days.map(d => d.cal_in > 0 ? d[m.key] : null);
      macroChart.data.datasets[0].backgroundColor = m.color;
      macroChart.data.datasets[1].data = days.map(() => m.goal);
      macroChart.update();
    };
  });

  const loggedDays = days.filter(d => d.cal_in > 0);
  const shortfallPct = goals.protein_goal ? Math.round((1 - (s.avg_protein / goals.protein_goal)) * 100) : null;
  document.getElementById('macroFlag').innerHTML = loggedDays.length
    ? '<span>' + (shortfallPct > 10 ? '⚠' : '✓') + '</span><span>On logged days, protein averaged <b>' + s.avg_protein + 'g</b> against a ' + goals.protein_goal + 'g target' + (shortfallPct > 0 ? ' — a ' + shortfallPct + '% shortfall' : '') + '.</span>'
    : '<span>ⓘ</span><span>No food was logged this period, so macro trends can’t be shown.</span>';

  document.getElementById('nutritionStats').innerHTML =
    '<div class="stat-row"><span class="k">Days with food logged</span><span class="v">' + s.days_logged_food + ' / ' + period + '</span></div>' +
    '<div class="stat-row"><span class="k">Avg calories (logged days)</span><span class="v">' + fmtNum(s.avg_cal_in) + ' kcal</span></div>' +
    '<div class="stat-row"><span class="k">Avg protein (logged days)</span><span class="v">' + s.avg_protein + ' g</span></div>' +
    '<div class="stat-row"><span class="k">Days water logged</span><span class="v">' + s.total_water_days + ' / ' + period + '</span></div>';

  // ---------- Sleep ----------
  document.getElementById('sleepNote').textContent = 'Dashed line = ' + goals.sleep_goal + 'h reference. Gaps = no data that night.';
  track(new Chart(document.getElementById('chartSleep'), {
    type: 'bar',
    data: { labels: shortDates, datasets: [
      { data: days.map(d => d.sleep_hr), backgroundColor: days.map(d => d.sleep_hr !== null && d.sleep_hr < 6 ? '#ff6b5e' : '#7c9cff'), borderRadius: 3, barThickness: period <= 7 ? 18 : 8 },
      { type: 'line', data: days.map(() => goals.sleep_goal), borderColor: '#38d9a9', borderDash: [5, 4], pointRadius: 0, borderWidth: 1.5 },
    ] },
    options: {
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.datasetIndex === 0 ? (c.parsed.y !== null ? c.parsed.y + 'h' : 'no data') : goals.sleep_goal + 'h ref' } } },
      scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 8, font: { size: 9 } } }, y: { grid: { color: GRID }, ticks: { font: { size: 9 } }, suggestedMax: 9 } },
      responsive: true, maintainAspectRatio: false,
    },
  }));

  const sleepVals = days.filter(d => d.sleep_hr !== null);
  let sleepStatsHtml = '<div class="stat-row"><span class="k">Nights with data</span><span class="v">' + s.nights_with_sleep_data + ' / ' + period + '</span></div>';
  if (sleepVals.length) {
    const shortest = sleepVals.reduce((a, b) => a.sleep_hr < b.sleep_hr ? a : b);
    const longest = sleepVals.reduce((a, b) => a.sleep_hr > b.sleep_hr ? a : b);
    sleepStatsHtml +=
      '<div class="stat-row"><span class="k">Avg duration</span><span class="v">' + s.avg_sleep_hr + ' h</span></div>' +
      '<div class="stat-row"><span class="k">Shortest logged night</span><span class="v">' + shortest.sleep_hr + ' h (' + fmtDate(shortest.date) + ')</span></div>' +
      '<div class="stat-row"><span class="k">Longest logged night</span><span class="v">' + longest.sleep_hr + ' h (' + fmtDate(longest.date) + ')</span></div>';
  }
  document.getElementById('sleepStats').innerHTML = sleepStatsHtml;

  // ---------- Vitals ----------
  const hrDays = days.filter(d => d.avg_hr !== null && d.avg_hr !== undefined);
  track(new Chart(document.getElementById('chartHR'), {
    type: 'line',
    data: { labels: hrDays.map(d => fmtDate(d.date)), datasets: [
      { label: 'Max', data: hrDays.map(d => d.max_hr), borderColor: 'rgba(255,107,94,0.5)', backgroundColor: 'rgba(255,107,94,0.08)', fill: '+1', pointRadius: 2, tension: 0.3 },
      { label: 'Avg', data: hrDays.map(d => d.avg_hr), borderColor: '#ffb020', backgroundColor: 'transparent', pointRadius: 3, tension: 0.3, borderWidth: 2 },
      { label: 'Min', data: hrDays.map(d => d.min_hr), borderColor: 'rgba(124,156,255,0.5)', backgroundColor: 'rgba(124,156,255,0.08)', fill: false, pointRadius: 2, tension: 0.3 },
    ] },
    options: {
      plugins: { legend: { display: true, labels: { boxWidth: 10, font: { size: 10 } } } },
      scales: { x: { grid: { display: false }, ticks: { font: { size: 9 } } }, y: { grid: { color: GRID }, ticks: { font: { size: 9 } } } },
      responsive: true, maintainAspectRatio: false,
    },
  }));

  const stDays = days.filter(d => d.stress_avg !== null && d.stress_avg !== undefined);
  track(new Chart(document.getElementById('chartStress'), {
    type: 'bar',
    data: { labels: stDays.map(d => fmtDate(d.date)), datasets: [{ data: stDays.map(d => d.stress_avg), backgroundColor: '#b892ff', borderRadius: 3, barThickness: 20 }] },
    options: {
      plugins: { legend: { display: false } },
      scales: { x: { grid: { display: false }, ticks: { font: { size: 9 } } }, y: { grid: { color: GRID }, ticks: { font: { size: 9 } }, max: 100 } },
      responsive: true, maintainAspectRatio: false,
    },
  }));

  document.getElementById('vitalsFlag').innerHTML = hrDays.length
    ? '<span>ⓘ</span><span>Heart rate / stress sensor data exists for <b>' + hrDays.length + ' of ' + period + ' days</b> (' + hrDays.map(d => fmtDate(d.date)).join(', ') + ') — gaps usually mean the watch wasn’t worn.</span>'
    : '<span>ⓘ</span><span>No heart rate or stress sensor data was found in this window.</span>';

  // ---------- Exercise log ----------
  document.getElementById('exNote').textContent = 'Every logged session in the last ' + period + ' days.';
  document.getElementById('exTableBody').innerHTML = DATA.exercise_sessions.length
    ? DATA.exercise_sessions.map(e => {
        const cls = e.type === 'Walking' ? 'walk' : 'other';
        return '<tr><td>' + e.date + '</td><td><span class="pill ' + cls + '">' + e.type + '</span></td><td>' + (e.duration_min ?? '—') + ' min</td><td>' + (e.calorie ?? '—') + ' kcal</td></tr>';
      }).join('')
    : '<tr><td colspan="4" style="color:var(--muted);">No exercise sessions logged this period.</td></tr>';

  const walkCount = DATA.exercise_sessions.filter(e => e.type === 'Walking').length;
  document.getElementById('exFlag').innerHTML = DATA.exercise_sessions.length
    ? '<span>' + (DATA.exercise_sessions.length < period / 3 ? '⚠' : '✓') + '</span><span>' + DATA.exercise_sessions.length + ' session' + (DATA.exercise_sessions.length === 1 ? '' : 's') + ' logged in ' + period + ' days' + (walkCount === DATA.exercise_sessions.length ? ', all walking — no strength training recorded.' : '.') + '</span>'
    : '<span>⚠</span><span>No exercise sessions were logged this period.</span>';

  // ---------- Weight ----------
  const wpts = DATA.weight_points || [];
  document.getElementById('weightTableBody').innerHTML = wpts.length
    ? wpts.map(w => '<tr><td>' + w.date + '</td><td style="font-family:\'JetBrains Mono\',monospace; font-weight:700;">' + w.weight + ' kg</td></tr>').join('')
    : '<tr><td colspan="2" style="color:var(--muted);">No weigh-ins logged this period.</td></tr>';
  document.getElementById('weightNote').textContent = wpts.length <= 1
    ? (wpts.length === 1 ? 'Only one weigh-in was logged this period — too sparse to show a trend line.' : '')
    : wpts.length + ' weigh-ins logged — trend: ' + wpts[0].weight + 'kg → ' + wpts[wpts.length - 1].weight + 'kg.';

  document.getElementById('footerNote').innerHTML =
    'Built from a Samsung Health export, processed entirely in your browser · ' + DATA.start + ' to ' + DATA.end + '<br>Tap tabs above to browse each category';
}

function bootDashboard() {
  ensureChartJs().then(renderDashboard).catch(function (err) {
    const wrap = document.querySelector('.wrap');
    if (wrap) {
      wrap.insertAdjacentHTML('afterbegin',
        '<div class="flag" style="margin-bottom:16px;"><span>⚠</span><span>Charts library failed to load (no internet reaching CDN). Data tables below still work.</span></div>');
    }
    console.error(err);
  });
}

// The dashboard markup + styles, verbatim from the reporting skill's
// template. Kept free of backticks/${} so it's safe as a template literal.
const DASHBOARD_SHELL = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Health Log</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700;800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;700&display=swap" rel="stylesheet">
<style>
  :root{
    --ink:#0f1420; --panel:#171e2c; --panel-2:#1e2738; --line:#2a3446;
    --text:#eef2f7; --muted:#8996ab;
    --amber:#ffb020; --mint:#38d9a9; --coral:#ff6b5e; --blue:#7c9cff; --violet:#b892ff;
  }
  *{box-sizing:border-box; margin:0; padding:0;}
  body{
    background:
      radial-gradient(1200px 600px at 90% -10%, rgba(255,176,32,0.08), transparent 60%),
      radial-gradient(900px 500px at -10% 10%, rgba(124,156,255,0.06), transparent 60%),
      var(--ink);
    color:var(--text); font-family:'Inter',sans-serif;
    padding:18px 14px 60px; min-height:100vh;
  }
  .wrap{max-width:720px; margin:0 auto;}
  header{margin-bottom:18px;}
  .eyebrow{font-family:'JetBrains Mono',monospace; font-size:11px; letter-spacing:0.14em; text-transform:uppercase; color:var(--amber); margin-bottom:6px;}
  h1{font-family:'Barlow Condensed',sans-serif; font-weight:800; font-size:38px; line-height:0.95; letter-spacing:0.01em;}
  .range{color:var(--muted); font-size:13px; margin-top:6px; font-family:'JetBrains Mono',monospace;}
  .kpis{display:grid; grid-template-columns:repeat(2,1fr); gap:8px; margin:18px 0 20px;}
  .kpi{background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:12px 13px; position:relative; overflow:hidden;}
  .kpi .bar{position:absolute; left:0; top:0; bottom:0; width:3px;}
  .kpi .label{font-size:10.5px; color:var(--muted); text-transform:uppercase; letter-spacing:0.08em; font-weight:600; margin-bottom:5px;}
  .kpi .value{font-family:'JetBrains Mono',monospace; font-weight:700; font-size:22px; line-height:1;}
  .kpi .sub{font-size:11px; color:var(--muted); margin-top:4px;}
  .kpi.amber .bar{background:var(--amber);} .kpi.amber .value{color:var(--amber);}
  .kpi.mint .bar{background:var(--mint);} .kpi.mint .value{color:var(--mint);}
  .kpi.blue .bar{background:var(--blue);} .kpi.blue .value{color:var(--blue);}
  .kpi.coral .bar{background:var(--coral);} .kpi.coral .value{color:var(--coral);}
  .tabs{display:flex; gap:6px; overflow-x:auto; padding-bottom:2px; margin-bottom:16px; -webkit-overflow-scrolling:touch;}
  .tabs::-webkit-scrollbar{display:none;}
  .tab{flex:0 0 auto; font-family:'JetBrains Mono',monospace; font-size:12px; font-weight:500; color:var(--muted); background:var(--panel); border:1px solid var(--line); padding:8px 13px; border-radius:20px; cursor:pointer; white-space:nowrap; transition:all .15s ease;}
  .tab.active{background:var(--amber); color:#1a1400; border-color:var(--amber); font-weight:700;}
  .panel{display:none;} .panel.active{display:block; animation:fade .25s ease;}
  @keyframes fade{from{opacity:0; transform:translateY(4px);} to{opacity:1; transform:none;}}
  .card{background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:16px; margin-bottom:14px;}
  .card h2{font-family:'Barlow Condensed',sans-serif; font-weight:700; font-size:19px; margin-bottom:2px;}
  .card .note{font-size:12px; color:var(--muted); margin-bottom:12px; line-height:1.5;}
  .chart-box{position:relative; height:220px;}
  .toggle-row{display:flex; gap:6px; margin-bottom:12px;}
  .toggle-btn{font-family:'JetBrains Mono',monospace; font-size:11px; font-weight:600; background:var(--panel-2); color:var(--muted); border:1px solid var(--line); padding:5px 10px; border-radius:6px; cursor:pointer;}
  .toggle-btn.on{background:var(--amber); color:#1a1400; border-color:var(--amber);}
  .stat-row{display:flex; justify-content:space-between; padding:9px 0; border-bottom:1px solid var(--line); font-size:13px;}
  .stat-row:last-child{border-bottom:none;}
  .stat-row .k{color:var(--muted);}
  .stat-row .v{font-family:'JetBrains Mono',monospace; font-weight:600;}
  .flag{display:flex; gap:8px; align-items:flex-start; background:var(--panel-2); border-left:3px solid var(--coral); padding:10px 12px; border-radius:6px; font-size:12.5px; line-height:1.5; color:var(--text); margin-top:10px;}
  .flag b{color:var(--coral);}
  .flag.info{border-left-color:var(--blue);} .flag.info b{color:var(--blue);}
  .flag.good{border-left-color:var(--mint);} .flag.good b{color:var(--mint);}
  table{width:100%; border-collapse:collapse; font-size:12.5px;}
  th{text-align:left; font-family:'JetBrains Mono',monospace; font-size:10.5px; text-transform:uppercase; letter-spacing:0.05em; color:var(--muted); padding:6px 6px; border-bottom:1px solid var(--line);}
  td{padding:8px 6px; border-bottom:1px solid var(--line); vertical-align:top;}
  tr:last-child td{border-bottom:none;}
  .pill{font-family:'JetBrains Mono',monospace; font-size:10.5px; font-weight:700; padding:2px 7px; border-radius:10px; display:inline-block;}
  .pill.walk{background:rgba(56,217,169,0.15); color:var(--mint);}
  .pill.other{background:rgba(255,176,32,0.15); color:var(--amber);}
  footer{text-align:center; color:var(--muted); font-size:11px; font-family:'JetBrains Mono',monospace; margin-top:24px; line-height:1.6;}
</style>
</head>
<body>
<div class="wrap">

  <header>
    <div class="eyebrow">Samsung Health Export</div>
    <h1 id="pageTitle">HEALTH LOG</h1>
    <div class="range" id="rangeLabel">—</div>
  </header>

  <div class="kpis" id="kpiStrip"></div>

  <div class="tabs">
    <div class="tab active" data-tab="activity">Activity</div>
    <div class="tab" data-tab="nutrition">Nutrition</div>
    <div class="tab" data-tab="sleep">Sleep</div>
    <div class="tab" data-tab="vitals">Heart &amp; Stress</div>
    <div class="tab" data-tab="log">Log</div>
  </div>

  <div class="panel active" id="panel-activity">
    <div class="card">
      <h2>Daily Steps</h2>
      <div class="note" id="stepsNote"></div>
      <div class="chart-box"><canvas id="chartSteps"></canvas></div>
      <div class="flag" id="stepsFlag"></div>
    </div>
    <div class="card">
      <h2>Active &amp; Exercise Minutes</h2>
      <div class="note">Active time = any movement detected. Exercise time = a logged session.</div>
      <div class="chart-box"><canvas id="chartActive"></canvas></div>
      <div id="activeStats"></div>
    </div>
  </div>

  <div class="panel" id="panel-nutrition">
    <div class="card">
      <h2>Calories In vs Goal</h2>
      <div class="note" id="calNote"></div>
      <div class="chart-box"><canvas id="chartCalories"></canvas></div>
    </div>
    <div class="card">
      <h2>Macros vs Target</h2>
      <div class="toggle-row">
        <button class="toggle-btn on" data-macro="protein">Protein</button>
        <button class="toggle-btn" data-macro="carb">Carbs</button>
        <button class="toggle-btn" data-macro="fat">Fat</button>
      </div>
      <div class="chart-box"><canvas id="chartMacro"></canvas></div>
      <div class="flag" id="macroFlag"></div>
    </div>
    <div class="card">
      <h2>Logging Consistency</h2>
      <div id="nutritionStats"></div>
    </div>
  </div>

  <div class="panel" id="panel-sleep">
    <div class="card">
      <h2>Nightly Sleep Duration</h2>
      <div class="note" id="sleepNote"></div>
      <div class="chart-box"><canvas id="chartSleep"></canvas></div>
      <div class="flag info"><span>ⓘ</span><span>Samsung Health exports often contain overlapping duplicate sleep entries from repeated sensor syncs. Each night below uses the single longest recorded session as the best estimate — treat exact values as approximate.</span></div>
    </div>
    <div class="card">
      <h2>Sleep Summary</h2>
      <div id="sleepStats"></div>
    </div>
  </div>

  <div class="panel" id="panel-vitals">
    <div class="card">
      <h2>Heart Rate Range</h2>
      <div class="note">Daily average with min–max band. Only days with sensor readings shown.</div>
      <div class="chart-box"><canvas id="chartHR"></canvas></div>
    </div>
    <div class="card">
      <h2>Stress Score</h2>
      <div class="note">0–100 scale, daily average of hourly readings.</div>
      <div class="chart-box"><canvas id="chartStress"></canvas></div>
    </div>
    <div class="flag info" id="vitalsFlag"></div>
  </div>

  <div class="panel" id="panel-log">
    <div class="card">
      <h2>Exercise Sessions</h2>
      <div class="note" id="exNote"></div>
      <table>
        <thead><tr><th>Date</th><th>Type</th><th>Dur</th><th>Kcal</th></tr></thead>
        <tbody id="exTableBody"></tbody>
      </table>
      <div class="flag" id="exFlag"></div>
    </div>
    <div class="card">
      <h2>Weight</h2>
      <table>
        <thead><tr><th>Date</th><th>Weight</th></tr></thead>
        <tbody id="weightTableBody"></tbody>
      </table>
      <div class="note" id="weightNote" style="margin-top:10px;"></div>
    </div>
  </div>

  <footer id="footerNote"></footer>

</div>
__SCRIPT__
</body>
</html>`;

// Build a fully self-contained HTML document string for the given DATA
// object -- suitable for saving to disk and opening/sharing on its own.
function buildStandaloneHtml(data) {
  // NB: the closing tag below is written as '<' + '/script>' (split apart,
  // not the literal joined string) so this file stays safe to inline into
  // another page's own inline script block -- an unescaped occurrence of
  // that closing-tag text anywhere in a script's text content, even inside
  // a JS string literal or a comment, makes the HTML parser end the
  // enclosing script element early.
  const script = '<script>\n' +
    'const DATA = ' + JSON.stringify(data) + ';\n' +
    fmtDate.toString() + '\n' +
    fmtNum.toString() + '\n' +
    loadScript.toString() + '\n' +
    ensureChartJs.toString() + '\n' +
    renderDashboard.toString() + '\n' +
    bootDashboard.toString() + '\n' +
    'bootDashboard();\n' +
    '<' + '/script>';
  return DASHBOARD_SHELL.replace('__SCRIPT__', script);
}
