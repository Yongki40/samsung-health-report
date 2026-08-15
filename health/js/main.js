/*
 * Upload UI wiring: pick/drop a Samsung Health export .zip, unzip and
 * parse it entirely client-side (JSZip), run it through extractHealthData,
 * render the resulting dashboard in an iframe, and offer it as a
 * standalone-HTML download. No file ever leaves the browser.
 */

(function () {
  const els = {
    dropzone: document.getElementById('dropzone'),
    fileInput: document.getElementById('fileInput'),
    fileName: document.getElementById('fileName'),
    days: document.getElementById('daysSelect'),
    endDate: document.getElementById('endDate'),
    stepGoal: document.getElementById('stepGoal'),
    calorieGoal: document.getElementById('calorieGoal'),
    proteinGoal: document.getElementById('proteinGoal'),
    carbGoal: document.getElementById('carbGoal'),
    fatGoal: document.getElementById('fatGoal'),
    sleepGoal: document.getElementById('sleepGoal'),
    tzHours: document.getElementById('tzHours'),
    generateBtn: document.getElementById('generateBtn'),
    status: document.getElementById('status'),
    uploadScreen: document.getElementById('uploadScreen'),
    reportScreen: document.getElementById('reportScreen'),
    reportFrame: document.getElementById('reportFrame'),
    downloadBtn: document.getElementById('downloadBtn'),
    backBtn: document.getElementById('backBtn'),
    installBtn: document.getElementById('installBtn'),
  };

  let selectedFile = null;
  let lastHtml = null;

  function setStatus(msg, isError) {
    els.status.textContent = msg || '';
    els.status.classList.toggle('error', !!isError);
  }

  function pickFile(file) {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setStatus('Please choose a .zip file exported from Samsung Health.', true);
      return;
    }
    selectedFile = file;
    els.fileName.textContent = file.name + ' (' + (file.size / 1e6).toFixed(1) + ' MB)';
    els.generateBtn.disabled = false;
    setStatus('');
  }

  els.fileInput.addEventListener('change', e => pickFile(e.target.files[0]));

  ['dragenter', 'dragover'].forEach(evt => {
    els.dropzone.addEventListener(evt, e => {
      e.preventDefault(); e.stopPropagation();
      els.dropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach(evt => {
    els.dropzone.addEventListener(evt, e => {
      e.preventDefault(); e.stopPropagation();
      els.dropzone.classList.remove('dragover');
    });
  });
  els.dropzone.addEventListener('drop', e => {
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    pickFile(file);
  });
  els.dropzone.addEventListener('click', () => els.fileInput.click());

  function loadScriptTag(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.crossOrigin = 'anonymous';
      s.src = src; s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  function ensureJSZip() {
    if (window.JSZip) return Promise.resolve();
    const sources = [
      'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
      'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
      'https://unpkg.com/jszip@3.10.1/dist/jszip.min.js',
    ];
    let p = Promise.reject();
    for (const src of sources) p = p.catch(() => loadScriptTag(src));
    return p.then(() => { if (!window.JSZip) throw new Error('JSZip failed to load from all sources'); });
  }

  async function readCsvsFromZip(file) {
    const zip = await JSZip.loadAsync(file);
    const csvMap = {};
    const entries = Object.values(zip.files);
    const csvEntries = entries.filter(e =>
      !e.dir && /\.csv$/i.test(e.name) && !/(^|\/)jsons\//i.test(e.name)
    );
    if (!csvEntries.length) {
      throw new Error('No CSV files found in this zip. Make sure you uploaded the "Download personal data" export from Samsung Health.');
    }
    for (const entry of csvEntries) {
      const basename = entry.name.split('/').pop();
      csvMap[basename] = await entry.async('string');
    }
    return csvMap;
  }

  function collectGoals() {
    return {
      step_goal: Number(els.stepGoal.value) || 8000,
      calorie_goal: Number(els.calorieGoal.value) || 2400,
      protein_goal: Number(els.proteinGoal.value) || 140,
      carb_goal: Number(els.carbGoal.value) || 290,
      fat_goal: Number(els.fatGoal.value) || 70,
      sleep_goal: Number(els.sleepGoal.value) || 7.5,
    };
  }

  function summarizeMissing(found) {
    const labels = {
      steps: 'step count', activity: 'active/exercise minutes', nutrition: 'food logging',
      water: 'water intake', heart_rate: 'heart rate', stress: 'stress score',
      sleep: 'sleep', weight: 'weight', exercise: 'exercise sessions',
    };
    const missing = Object.keys(found).filter(k => !found[k]).map(k => labels[k]);
    return missing;
  }

  els.generateBtn.addEventListener('click', async () => {
    if (!selectedFile) return;
    els.generateBtn.disabled = true;
    try {
      setStatus('Loading zip reader…');
      await ensureJSZip();

      setStatus('Unzipping and reading CSVs…');
      const csvMap = await readCsvsFromZip(selectedFile);

      setStatus('Crunching numbers…');
      const opts = {
        days: Number(els.days.value),
        end: els.endDate.value || null,
        tzHours: Number(els.tzHours.value),
        goals: collectGoals(),
      };
      const data = extractHealthData(csvMap, opts);

      const missing = summarizeMissing(data._foundFiles);
      if (missing.length) {
        setStatus('Report ready. No data found for: ' + missing.join(', ') + ' — those sections will show as empty.');
      } else {
        setStatus('Report ready.');
      }

      lastHtml = buildStandaloneHtml(data);
      els.reportFrame.srcdoc = lastHtml;
      els.uploadScreen.classList.add('hidden');
      els.reportScreen.classList.remove('hidden');
    } catch (err) {
      console.error(err);
      setStatus('Error: ' + err.message, true);
    } finally {
      els.generateBtn.disabled = false;
    }
  });

  els.downloadBtn.addEventListener('click', () => {
    if (!lastHtml) return;
    const blob = new Blob([lastHtml], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'samsung_health_report.html';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  els.backBtn.addEventListener('click', () => {
    els.reportScreen.classList.add('hidden');
    els.uploadScreen.classList.remove('hidden');
  });

  // ---------- PWA: service worker + install prompt ----------
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(err => console.error('SW registration failed:', err));
    });
  }

  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstallPrompt = e;
    els.installBtn.classList.remove('hidden');
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    els.installBtn.classList.add('hidden');
  });
  if (els.installBtn) {
    els.installBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      els.installBtn.classList.add('hidden');
    });
  }
})();
