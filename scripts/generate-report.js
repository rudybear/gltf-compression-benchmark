#!/usr/bin/env node

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_FILE = path.join(__dirname, '..', 'results', 'benchmark.json');
const REPORT_FILE = path.join(__dirname, '..', 'report', 'index.html');

function computeStats(results, getOriginal, getMethod) {
  const methods = ['draco', 'meshoptTransform', 'meshoptGltfpack'];
  const stats = {};

  for (const method of methods) {
    const successful = results.filter(r => {
      const orig = getOriginal(r);
      const m = getMethod(r, method);
      return orig > 0 && m?.size != null;
    });
    const savings = successful.map(r => (1 - getMethod(r, method).size / getOriginal(r)) * 100);

    const sorted = [...savings].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length === 0 ? 0
      : sorted.length % 2 ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;

    stats[method] = {
      count: successful.length,
      failed: results.filter(r => getMethod(r, method)?.error).length,
      avgSavings: savings.length > 0 ? savings.reduce((a, b) => a + b, 0) / savings.length : 0,
      medianSavings: median,
      minSavings: savings.length > 0 ? Math.min(...savings) : 0,
      maxSavings: savings.length > 0 ? Math.max(...savings) : 0,
    };
  }

  const wins = { draco: 0, meshoptTransform: 0, meshoptGltfpack: 0, tie: 0 };
  for (const r of results) {
    const sizes = {};
    for (const m of methods) {
      const val = getMethod(r, m);
      if (val?.size != null) sizes[m] = val.size;
    }
    if (Object.keys(sizes).length === 0) continue;
    const bestSize = Math.min(...Object.values(sizes));
    const winners = Object.entries(sizes).filter(([, s]) => s === bestSize);
    if (winners.length > 1) wins.tie++;
    else wins[winners[0][0]]++;
  }
  stats.wins = wins;

  return stats;
}

function generateHTML(results) {
  const valid = results.filter(r => r.originalSize != null);

  // Total stats
  const totalStats = computeStats(valid,
    r => r.originalSize,
    (r, m) => r[m],
  );

  // Geometry stats
  const geoValid = valid.filter(r => r.geometry?.originalSize > 0);
  const geoStats = computeStats(geoValid,
    r => r.geometry.originalSize,
    (r, m) => r.geometry?.[m],
  );

  // Prepare table data: both total and geometry columns
  const sorted = [...valid].sort((a, b) => b.originalSize - a.originalSize);
  const tableData = sorted.map(r => ({
    name: r.name,
    // Total
    originalSize: r.originalSize,
    draco: r.draco?.size ?? null,
    dracoError: r.draco?.error ?? null,
    meshoptT: r.meshoptTransform?.size ?? null,
    meshoptTError: r.meshoptTransform?.error ?? null,
    meshoptG: r.meshoptGltfpack?.size ?? null,
    meshoptGError: r.meshoptGltfpack?.error ?? null,
    // Geometry only
    geoOriginal: r.geometry?.originalSize ?? null,
    geoDraco: r.geometry?.draco?.size ?? null,
    geoDracoError: r.geometry?.draco?.error ?? null,
    geoMeshoptT: r.geometry?.meshoptTransform?.size ?? null,
    geoMeshoptTError: r.geometry?.meshoptTransform?.error ?? null,
    geoMeshoptG: r.geometry?.meshoptGltfpack?.size ?? null,
    geoMeshoptGError: r.geometry?.meshoptGltfpack?.error ?? null,
  }));

  const totalModels = results.length;
  const readableModels = valid.length;
  const geoModels = geoValid.length;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>glTF Compression Benchmark</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    margin: 0; padding: 24px; background: #f0f2f5; color: #1a1a2e;
    line-height: 1.5;
  }
  .container { max-width: 1600px; margin: 0 auto; }
  h1 { margin: 0 0 8px; font-size: 28px; }
  .subtitle { color: #666; margin: 0 0 24px; font-size: 14px; }
  .grid { display: grid; gap: 20px; }
  .grid-4 { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
  .grid-2 { grid-template-columns: 1fr 1fr; }
  @media (max-width: 900px) { .grid-2 { grid-template-columns: 1fr; } }
  .card {
    background: #fff; border-radius: 12px; padding: 20px;
    box-shadow: 0 1px 3px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.06);
  }
  .card h2 { margin: 0 0 16px; font-size: 16px; color: #444; font-weight: 600; }
  .stat-value { font-size: 32px; font-weight: 700; }
  .stat-label { font-size: 13px; color: #888; margin-top: 4px; }
  .stat-detail { font-size: 12px; color: #aaa; margin-top: 2px; }
  .color-draco { color: #4285F4; }
  .color-meshopt-t { color: #34A853; }
  .color-meshopt-g { color: #F59E0B; }
  .chart-container { position: relative; width: 100%; }
  .chart-container canvas { width: 100% !important; }

  /* Tabs */
  .tabs {
    display: inline-flex; background: #e4e7eb; border-radius: 10px; padding: 3px;
    margin-bottom: 20px;
  }
  .tab-btn {
    padding: 8px 20px; border: none; border-radius: 8px; cursor: pointer;
    font-size: 14px; font-weight: 600; background: transparent; color: #555;
    transition: all 0.2s;
  }
  .tab-btn.active { background: #fff; color: #1a1a2e; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
  .tab-btn:hover:not(.active) { color: #1a1a2e; }

  /* Table */
  .table-controls { display: flex; gap: 12px; align-items: center; margin-bottom: 12px; flex-wrap: wrap; }
  .search-input {
    padding: 8px 12px; border: 1px solid #ddd; border-radius: 8px;
    font-size: 14px; width: 260px; outline: none;
  }
  .search-input:focus { border-color: #4285F4; box-shadow: 0 0 0 3px rgba(66,133,244,0.15); }
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  thead th {
    position: sticky; top: 0; background: #f8f9fa;
    padding: 10px 12px; text-align: right; border-bottom: 2px solid #e0e0e0;
    cursor: pointer; user-select: none; white-space: nowrap; font-weight: 600;
  }
  thead th:first-child { text-align: left; }
  thead th:hover { background: #eef1f5; }
  thead th .sort-arrow { font-size: 10px; margin-left: 4px; opacity: 0.4; }
  thead th.sorted .sort-arrow { opacity: 1; }
  tbody td {
    padding: 8px 12px; text-align: right; border-bottom: 1px solid #f0f0f0;
    white-space: nowrap;
  }
  tbody td:first-child { text-align: left; font-weight: 500; }
  tbody tr:hover { background: #f8f9fb; }
  .best-cell { background: #e8f5e9; font-weight: 600; }
  .error-cell { color: #d32f2f; font-size: 11px; }
  .negative { color: #d32f2f; }
  .badge {
    display: inline-block; padding: 2px 8px; border-radius: 10px;
    font-size: 11px; font-weight: 600; color: #fff;
  }
  .badge-draco { background: #4285F4; }
  .badge-meshopt-t { background: #34A853; }
  .badge-meshopt-g { background: #F59E0B; }
  .badge-tie { background: #999; }

  .methodology { font-size: 13px; color: #666; }
  .methodology h3 { font-size: 14px; color: #444; margin: 12px 0 4px; }
  .methodology ul { margin: 4px 0; padding-left: 20px; }
  .section-label {
    font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em;
    color: #999; margin-bottom: 8px;
  }
</style>
</head>
<body>
<div class="container">
  <h1>glTF Compression Benchmark</h1>
  <p class="subtitle">
    Comparing Draco &amp; Meshopt compression across ${totalModels} glTF Sample Assets &bull;
    Generated ${new Date().toISOString().split('T')[0]}
  </p>

  <!-- View toggle -->
  <div class="tabs">
    <button class="tab-btn active" data-view="total">Total File Size</button>
    <button class="tab-btn" data-view="geometry">Geometry Only</button>
  </div>

  <!-- Summary cards -->
  <div class="grid grid-4" id="summaryCards"></div>

  <!-- Charts -->
  <div class="grid grid-2" style="margin-top: 20px">
    <div class="card">
      <h2>Compression Savings Distribution</h2>
      <div class="chart-container"><canvas id="savingsChart"></canvas></div>
    </div>
    <div class="card">
      <h2>Best Method Per Model</h2>
      <div class="chart-container" style="max-width:360px;margin:0 auto"><canvas id="winsChart"></canvas></div>
    </div>
  </div>

  <div class="card" style="margin-top: 20px">
    <h2 id="topChartTitle">Top 30 Models by Original Size</h2>
    <div class="chart-container" style="height:600px"><canvas id="topModelsChart"></canvas></div>
  </div>

  <!-- Table -->
  <div class="card" style="margin-top: 20px">
    <h2>All Results</h2>
    <div class="table-controls">
      <input type="text" class="search-input" id="search" placeholder="Search models...">
      <span style="color:#888;font-size:13px" id="rowCount"></span>
    </div>
    <div class="table-wrap">
      <table>
        <thead id="thead"></thead>
        <tbody id="tbody"></tbody>
      </table>
    </div>
  </div>

  <!-- Methodology -->
  <div class="card methodology" style="margin-top: 20px">
    <h2>Methodology</h2>
    <div class="methodology">
      <h3>Baseline</h3>
      <p>Each model is loaded from the glTF Sample Assets repository and re-packed as an uncompressed .glb file. This normalized size is the baseline for all comparisons.</p>
      <h3>Two Measurement Modes</h3>
      <ul>
        <li><strong>Total File Size</strong> &mdash; Full .glb including textures, animations, and all embedded data.</li>
        <li><strong>Geometry Only</strong> &mdash; Textures and animations are stripped before measurement. This isolates the actual mesh compression efficiency without texture data diluting the results.</li>
      </ul>
      <h3>Compression Methods</h3>
      <ul>
        <li><strong>Draco</strong> (KHR_draco_mesh_compression) &mdash; via gltf-transform, edgebreaker method, default quantization</li>
        <li><strong>Meshopt (gltf-transform)</strong> (EXT_meshopt_compression) &mdash; via gltf-transform meshopt function, includes quantization + reorder</li>
        <li><strong>Meshopt (gltfpack)</strong> (EXT_meshopt_compression) &mdash; via gltfpack -cc, includes mesh optimization + quantization + compression</li>
      </ul>
      <h3>Notes</h3>
      <ul>
        <li>Savings percentage = (1 &minus; compressed/original) &times; 100. Negative means the file grew.</li>
        <li>Some models have no mesh geometry (e.g., extension test scenes) &mdash; compression may have little or no effect.</li>
        <li>gltfpack applies additional mesh optimizations (vertex cache, overdraw) beyond compression, which may affect results.</li>
        <li>In "Total" mode, texture data is included in file sizes but not compressed differently by these mesh compression methods, so savings appear lower for texture-heavy models.</li>
      </ul>
    </div>
  </div>
</div>

<script>
const DATA = ${JSON.stringify(tableData)};

const STATS = {
  total: ${JSON.stringify(totalStats)},
  geometry: ${JSON.stringify(geoStats)},
};
const MODEL_COUNTS = { total: ${readableModels}, geo: ${geoModels}, failed: ${totalModels - readableModels} };

let currentView = 'total';

// ── Helpers ──
function fmtSize(b) {
  if (b == null) return '\\u2014';
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(2) + ' MB';
}
function pctVal(orig, comp) {
  if (orig == null || comp == null || orig === 0) return null;
  return (1 - comp / orig) * 100;
}

// ── View accessors ──
function origSize(d) { return currentView === 'total' ? d.originalSize : d.geoOriginal; }
function mSize(d, m) {
  if (currentView === 'total') {
    return m === 'draco' ? d.draco : m === 'meshoptT' ? d.meshoptT : d.meshoptG;
  }
  return m === 'draco' ? d.geoDraco : m === 'meshoptT' ? d.geoMeshoptT : d.geoMeshoptG;
}
function mError(d, m) {
  if (currentView === 'total') {
    return m === 'draco' ? d.dracoError : m === 'meshoptT' ? d.meshoptTError : d.meshoptGError;
  }
  return m === 'draco' ? d.geoDracoError : m === 'meshoptT' ? d.geoMeshoptTError : d.geoMeshoptGError;
}
function bestMethod(d) {
  const methods = ['draco','meshoptT','meshoptG'];
  const candidates = [];
  for (const m of methods) {
    const s = mSize(d, m);
    if (s != null) candidates.push({ m, s });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.s - b.s);
  if (candidates.length > 1 && candidates[0].s === candidates[1].s) return 'tie';
  return candidates[0].m;
}

// ── Summary cards ──
function renderSummary() {
  const s = currentView === 'total' ? STATS.total : STATS.geometry;
  const count = currentView === 'total' ? MODEL_COUNTS.total : MODEL_COUNTS.geo;
  document.getElementById('summaryCards').innerHTML = [
    cardHTML(count, 'Models Tested', MODEL_COUNTS.failed + ' could not be read', ''),
    cardHTML(s.draco.avgSavings.toFixed(1) + '%', 'Avg Draco Savings',
      'Median: ' + s.draco.medianSavings.toFixed(1) + '% &bull; ' + s.draco.count + ' succeeded', 'color-draco'),
    cardHTML(s.meshoptTransform.avgSavings.toFixed(1) + '%', 'Avg Meshopt (gltf-transform)',
      'Median: ' + s.meshoptTransform.medianSavings.toFixed(1) + '% &bull; ' + s.meshoptTransform.count + ' succeeded', 'color-meshopt-t'),
    cardHTML(s.meshoptGltfpack.avgSavings.toFixed(1) + '%', 'Avg Meshopt (gltfpack)',
      'Median: ' + s.meshoptGltfpack.medianSavings.toFixed(1) + '% &bull; ' + s.meshoptGltfpack.count + ' succeeded', 'color-meshopt-g'),
  ].join('');
}
function cardHTML(value, label, detail, cls) {
  return '<div class="card"><div class="stat-value ' + cls + '">' + value +
    '</div><div class="stat-label">' + label + '</div><div class="stat-detail">' + detail + '</div></div>';
}

// ── Charts ──
let savingsChart, winsChart, topChart;

function initCharts() {
  savingsChart = new Chart(document.getElementById('savingsChart'), {
    type: 'bar',
    data: { labels: ['Average', 'Median', 'Max'], datasets: [] },
    options: {
      responsive: true,
      plugins: { legend: { position: 'bottom' } },
      scales: { y: { beginAtZero: true, title: { display: true, text: 'Savings (%)' } } },
    },
  });
  winsChart = new Chart(document.getElementById('winsChart'), {
    type: 'doughnut',
    data: { labels: ['Draco','Meshopt (gltf-transform)','Meshopt (gltfpack)','Tie'], datasets: [{ data: [0,0,0,0], backgroundColor: ['#4285F4','#34A853','#F59E0B','#999'] }] },
    options: { responsive: true, plugins: { legend: { position: 'bottom' } } },
  });
  topChart = new Chart(document.getElementById('topModelsChart'), {
    type: 'bar',
    data: { labels: [], datasets: [] },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom' },
        tooltip: { callbacks: { label: ctx => ctx.dataset.label + ': ' + fmtSize(ctx.raw) } },
      },
      scales: { x: { title: { display: true, text: 'File Size (bytes)' }, ticks: { callback: v => fmtSize(v) } } },
    },
  });
}

function updateCharts() {
  const s = currentView === 'total' ? STATS.total : STATS.geometry;

  // Savings chart
  savingsChart.data.datasets = [
    { label: 'Draco', data: [s.draco.avgSavings, s.draco.medianSavings, s.draco.maxSavings], backgroundColor: 'rgba(66,133,244,0.8)' },
    { label: 'Meshopt (gltf-transform)', data: [s.meshoptTransform.avgSavings, s.meshoptTransform.medianSavings, s.meshoptTransform.maxSavings], backgroundColor: 'rgba(52,168,83,0.8)' },
    { label: 'Meshopt (gltfpack)', data: [s.meshoptGltfpack.avgSavings, s.meshoptGltfpack.medianSavings, s.meshoptGltfpack.maxSavings], backgroundColor: 'rgba(245,158,11,0.8)' },
  ];
  savingsChart.update();

  // Wins chart
  winsChart.data.datasets[0].data = [s.wins.draco, s.wins.meshoptTransform, s.wins.meshoptGltfpack, s.wins.tie];
  winsChart.update();

  // Top models chart
  const filtered = DATA.filter(d => {
    const o = origSize(d);
    return o != null && o > 0;
  }).sort((a, b) => origSize(b) - origSize(a)).slice(0, 30);

  const title = currentView === 'total'
    ? 'Top 30 Models by Total Size'
    : 'Top 30 Models by Geometry Size';
  document.getElementById('topChartTitle').textContent = title;

  topChart.data.labels = filtered.map(d => d.name);
  topChart.data.datasets = [
    { label: 'Original', data: filtered.map(d => origSize(d)), backgroundColor: 'rgba(150,150,150,0.4)' },
    { label: 'Draco', data: filtered.map(d => mSize(d, 'draco')), backgroundColor: 'rgba(66,133,244,0.8)' },
    { label: 'Meshopt (gltf-transform)', data: filtered.map(d => mSize(d, 'meshoptT')), backgroundColor: 'rgba(52,168,83,0.8)' },
    { label: 'Meshopt (gltfpack)', data: filtered.map(d => mSize(d, 'meshoptG')), backgroundColor: 'rgba(245,158,11,0.8)' },
  ];
  topChart.update();
}

// ── Table ──
const searchInput = document.getElementById('search');
const rowCountEl = document.getElementById('rowCount');
let sortCol = 'originalSize';
let sortAsc = false;

function badgeName(m) {
  if (m === 'draco') return '<span class="badge badge-draco">Draco</span>';
  if (m === 'meshoptT') return '<span class="badge badge-meshopt-t">Meshopt (gt)</span>';
  if (m === 'meshoptG') return '<span class="badge badge-meshopt-g">Meshopt (gp)</span>';
  if (m === 'tie') return '<span class="badge badge-tie">Tie</span>';
  return '\\u2014';
}
function sizeCell(size, error, best) {
  if (error) return '<td class="error-cell" title="' + error.replace(/"/g, '&quot;') + '">Error</td>';
  if (size == null) return '<td>\\u2014</td>';
  return '<td' + (best ? ' class="best-cell"' : '') + '>' + fmtSize(size) + '</td>';
}
function pctCell(orig, comp, best) {
  const v = pctVal(orig, comp);
  if (v == null) return '<td>\\u2014</td>';
  const cls = [];
  if (best) cls.push('best-cell');
  if (v < 0) cls.push('negative');
  const attr = cls.length ? ' class="' + cls.join(' ') + '"' : '';
  return '<td' + attr + '>' + v.toFixed(1) + '%</td>';
}

function sortVal(d, col) {
  const o = origSize(d);
  switch (col) {
    case 'name': return d.name.toLowerCase();
    case 'originalSize': return o ?? -1;
    case 'draco': return mSize(d,'draco') ?? Infinity;
    case 'dracoSavings': return pctVal(o, mSize(d,'draco')) ?? -Infinity;
    case 'meshoptT': return mSize(d,'meshoptT') ?? Infinity;
    case 'meshoptTSavings': return pctVal(o, mSize(d,'meshoptT')) ?? -Infinity;
    case 'meshoptG': return mSize(d,'meshoptG') ?? Infinity;
    case 'meshoptGSavings': return pctVal(o, mSize(d,'meshoptG')) ?? -Infinity;
    case 'best': return bestMethod(d) ?? 'zzz';
    default: return 0;
  }
}

function renderTableHead() {
  const label = currentView === 'total' ? 'Original' : 'Geo Original';
  document.getElementById('thead').innerHTML = '<tr>'
    + '<th data-col="name">Model <span class="sort-arrow">&#9650;</span></th>'
    + '<th data-col="originalSize">' + label + ' <span class="sort-arrow">&#9650;</span></th>'
    + '<th data-col="draco">Draco <span class="sort-arrow">&#9650;</span></th>'
    + '<th data-col="dracoSavings">Savings <span class="sort-arrow">&#9650;</span></th>'
    + '<th data-col="meshoptT">Meshopt (gt) <span class="sort-arrow">&#9650;</span></th>'
    + '<th data-col="meshoptTSavings">Savings <span class="sort-arrow">&#9650;</span></th>'
    + '<th data-col="meshoptG">Meshopt (gp) <span class="sort-arrow">&#9650;</span></th>'
    + '<th data-col="meshoptGSavings">Savings <span class="sort-arrow">&#9650;</span></th>'
    + '<th data-col="best">Best <span class="sort-arrow">&#9650;</span></th>'
    + '</tr>';

  // Re-bind sort handlers
  document.querySelectorAll('#thead th').forEach(th => {
    th.addEventListener('click', () => {
      const col = th.dataset.col;
      if (sortCol === col) sortAsc = !sortAsc;
      else { sortCol = col; sortAsc = true; }
      document.querySelectorAll('#thead th').forEach(h => h.classList.remove('sorted'));
      th.classList.add('sorted');
      th.querySelector('.sort-arrow').textContent = sortAsc ? '\\u25B2' : '\\u25BC';
      renderTableBody();
    });
  });
}

function renderTableBody() {
  const q = searchInput.value.toLowerCase();
  let filtered = DATA.filter(d => {
    if (!d.name.toLowerCase().includes(q)) return false;
    // In geometry mode, only show models that have geometry data
    if (currentView === 'geometry' && d.geoOriginal == null) return false;
    return true;
  });
  filtered.sort((a, b) => {
    const va = sortVal(a, sortCol), vb = sortVal(b, sortCol);
    const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
    return sortAsc ? cmp : -cmp;
  });
  rowCountEl.textContent = filtered.length + ' models';
  document.getElementById('tbody').innerHTML = filtered.map(d => {
    const o = origSize(d);
    const best = bestMethod(d);
    return '<tr>'
      + '<td>' + d.name + '</td>'
      + '<td>' + fmtSize(o) + '</td>'
      + sizeCell(mSize(d,'draco'), mError(d,'draco'), best === 'draco')
      + pctCell(o, mSize(d,'draco'), best === 'draco')
      + sizeCell(mSize(d,'meshoptT'), mError(d,'meshoptT'), best === 'meshoptT')
      + pctCell(o, mSize(d,'meshoptT'), best === 'meshoptT')
      + sizeCell(mSize(d,'meshoptG'), mError(d,'meshoptG'), best === 'meshoptG')
      + pctCell(o, mSize(d,'meshoptG'), best === 'meshoptG')
      + '<td>' + badgeName(best) + '</td>'
      + '</tr>';
  }).join('');
}

// ── View switching ──
function switchView(view) {
  currentView = view;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  renderSummary();
  updateCharts();
  renderTableHead();
  renderTableBody();
}

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => switchView(btn.dataset.view));
});
searchInput.addEventListener('input', renderTableBody);

// ── Init ──
initCharts();
switchView('total');
</script>
</body>
</html>`;
}

function main() {
  if (!fs.existsSync(RESULTS_FILE)) {
    console.error('Results file not found: ' + RESULTS_FILE);
    console.error('Run "npm run benchmark" first.');
    process.exit(1);
  }

  const results = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf-8'));
  const html = generateHTML(results);

  fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true });
  fs.writeFileSync(REPORT_FILE, html);

  const valid = results.filter(r => r.originalSize != null);
  const geo = valid.filter(r => r.geometry?.originalSize > 0);
  console.log('Report generated: ' + REPORT_FILE);
  console.log(valid.length + ' models total, ' + geo.length + ' with geometry data');
}

main();
