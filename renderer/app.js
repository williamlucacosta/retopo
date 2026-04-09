import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// ========== State ==========
const state = {
  originalMesh: null,
  resultMesh: null,
  inputFilePath: null,
  outputFilePath: null,
  isProcessing: false,
  wireframeEnabled: false,
  splitView: true,
  originalStats: null,
  resultStats: null,
  mode: 'decimate'
};

// ========== Three.js Setup ==========

function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setClearColor(0x1a1a2e);
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 0.4));

  const d1 = new THREE.DirectionalLight(0xffffff, 0.8);
  d1.position.set(5, 10, 7);
  scene.add(d1);

  const d2 = new THREE.DirectionalLight(0x4A9EFF, 0.3);
  d2.position.set(-5, -3, -5);
  scene.add(d2);

  scene.add(new THREE.GridHelper(10, 20, 0x2a3a5c, 0x1e2746));

  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
  camera.position.set(3, 2, 3);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.1;

  return { renderer, scene, camera, controls };
}

const originalView = createScene(document.getElementById('canvas-original'));
const resultView = createScene(document.getElementById('canvas-retopo'));

// ========== Resize ==========

function resizeViewport() {
  for (const { view, el } of [
    { view: originalView, el: document.getElementById('viewport-original') },
    { view: resultView, el: document.getElementById('viewport-retopo') }
  ]) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    view.renderer.setSize(r.width, r.height, false);
    view.camera.aspect = r.width / r.height;
    view.camera.updateProjectionMatrix();
  }
}

window.addEventListener('resize', resizeViewport);
new ResizeObserver(resizeViewport).observe(document.getElementById('viewport-container'));

// Sync cameras
originalView.controls.addEventListener('change', () => {
  resultView.camera.position.copy(originalView.camera.position);
  resultView.camera.quaternion.copy(originalView.camera.quaternion);
  resultView.controls.target.copy(originalView.controls.target);
});
resultView.controls.addEventListener('change', () => {
  originalView.camera.position.copy(resultView.camera.position);
  originalView.camera.quaternion.copy(resultView.camera.quaternion);
  originalView.controls.target.copy(resultView.controls.target);
});

// ========== Render Loop ==========

(function animate() {
  requestAnimationFrame(animate);
  originalView.controls.update();
  resultView.controls.update();
  originalView.renderer.render(originalView.scene, originalView.camera);
  if (state.splitView) resultView.renderer.render(resultView.scene, resultView.camera);
})();

setTimeout(resizeViewport, 100);

// ========== Materials ==========

const matOriginal = new THREE.MeshStandardMaterial({ color: 0x888899, roughness: 0.6 });
const matOriginalWire = new THREE.MeshStandardMaterial({ color: 0x888899, roughness: 0.6, wireframe: true });
const matResult = new THREE.MeshStandardMaterial({ color: 0x4A9EFF, roughness: 0.5, metalness: 0.15 });
const matResultWire = new THREE.MeshStandardMaterial({ color: 0x4A9EFF, roughness: 0.5, metalness: 0.15, wireframe: true });

// ========== Model Loading ==========

function ext(p) { return p.split('.').pop().toLowerCase(); }

async function loadModel(filePath) {
  const buffer = await window.api.readFile(filePath);
  const url = URL.createObjectURL(new Blob([buffer]));

  return new Promise((resolve, reject) => {
    const done = (result) => {
      URL.revokeObjectURL(url);
      let mesh;

      if (result.scene) {
        result.scene.traverse(c => { if (!mesh && c.isMesh) mesh = c; });
        if (!mesh) {
          const geoms = [];
          result.scene.traverse(c => { if (c.isMesh) geoms.push(c.geometry); });
          if (geoms.length) mesh = new THREE.Mesh(mergeGeometries(geoms, false));
        }
      } else if (result.isBufferGeometry) {
        mesh = new THREE.Mesh(result);
      } else if (result.isGroup || result.isObject3D) {
        result.traverse(c => { if (!mesh && c.isMesh) mesh = c; });
      }

      if (!mesh) { reject(new Error('No mesh in file')); return; }

      const geo = mesh.geometry.clone();
      geo.computeBoundingBox();
      const center = new THREE.Vector3();
      geo.boundingBox.getCenter(center);
      geo.translate(-center.x, -center.y, -center.z);

      const size = new THREE.Vector3();
      geo.boundingBox.getSize(size);
      const s = 2 / Math.max(size.x, size.y, size.z);
      if (isFinite(s)) geo.scale(s, s, s);

      geo.computeVertexNormals();
      resolve(geo);
    };

    const err = (e) => { URL.revokeObjectURL(url); reject(e); };
    const e = ext(filePath);

    if (e === 'obj') new OBJLoader().load(url, done, undefined, err);
    else if (e === 'fbx') new FBXLoader().load(url, done, undefined, err);
    else if (e === 'glb' || e === 'gltf') new GLTFLoader().load(url, done, undefined, err);
    else if (e === 'stl') new STLLoader().load(url, g => done(g), undefined, err);
    else reject(new Error('Unsupported: ' + e));
  });
}

function addMesh(view, geo, mat) {
  const m = new THREE.Mesh(geo, mat);
  view.scene.add(m);
  return m;
}

function removeMesh(view, m) {
  if (m) { view.scene.remove(m); m.geometry.dispose(); }
}

// ========== Stats ==========

function computeStats(geo) {
  const idx = geo.index;
  const pos = geo.attributes.position;
  const verts = pos.count;

  let tris = 0, edges = new Set(), areas = [], totalArea = 0;

  if (idx) {
    tris = idx.count / 3;
    for (let i = 0; i < idx.count; i += 3) {
      const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
      for (const [v1, v2] of [[a,b],[b,c],[c,a]]) edges.add(Math.min(v1,v2)+'_'+Math.max(v1,v2));
      const va = new THREE.Vector3().fromBufferAttribute(pos, a);
      const vb = new THREE.Vector3().fromBufferAttribute(pos, b);
      const vc = new THREE.Vector3().fromBufferAttribute(pos, c);
      const area = new THREE.Vector3().subVectors(vb, va).cross(new THREE.Vector3().subVectors(vc, va)).length() * 0.5;
      areas.push(area); totalArea += area;
    }
  } else {
    tris = verts / 3;
  }

  let areaVar = 0;
  if (areas.length > 0) {
    const mean = totalArea / areas.length;
    if (mean > 0) areaVar = Math.round(Math.sqrt(areas.reduce((s, a) => s + (a - mean) ** 2, 0) / areas.length) / mean * 1000) / 1000;
  }

  return {
    vertices: verts, edges: edges.size || Math.round(tris * 1.5),
    triangles: Math.round(tris), quads: 0, ngons: 0,
    totalFaces: Math.round(tris), quadPercentage: 0,
    nonManifoldEdges: 0, areaVariance: areaVar
  };
}

function updateStats() {
  const c = document.getElementById('stats-container');
  if (!state.originalStats && !state.resultStats) { c.innerHTML = '<div class="stats-empty">No model loaded</div>'; return; }

  let h = '';
  if (state.originalStats) h += statsHTML('Original Mesh', state.originalStats, '');
  if (state.resultStats) {
    if (state.originalStats) h += '<div class="stat-divider"></div>';
    h += statsHTML('Result', state.resultStats, 'color:#4A9EFF');
    if (state.originalStats) {
      const pr = state.originalStats.totalFaces > 0 ? ((1 - state.resultStats.totalFaces / state.originalStats.totalFaces) * 100).toFixed(1) : '0';
      const vr = state.originalStats.vertices > 0 ? ((1 - state.resultStats.vertices / state.originalStats.vertices) * 100).toFixed(1) : '0';
      h += '<div class="stat-divider"></div>';
      h += `<div class="stats-section"><div class="stats-section-title">Comparison</div>`;
      h += row('Polycount Reduction', pr + '%', parseFloat(pr) > 0 ? 'good' : '');
      h += row('Vertex Reduction', vr + '%', '');
      if (state.resultStats.processingTime) h += row('Processing Time', state.resultStats.processingTime.toFixed(2) + 's', '');
      h += `</div>`;
    }
  }
  c.innerHTML = h;
}

function statsHTML(title, s, style) {
  return `<div class="stats-section"><div class="stats-section-title" style="${style}">${title}</div>
    ${row('Vertices', s.vertices.toLocaleString())}
    ${row('Faces', s.totalFaces.toLocaleString())}
    ${row('Triangles', s.triangles.toLocaleString())}
    ${row('Quads', s.quads.toLocaleString())}
    ${row('Edges', s.edges.toLocaleString())}
    ${row('Quad %', s.quadPercentage.toFixed(1) + '%', s.quadPercentage > 80 ? 'good' : s.quadPercentage > 40 ? 'warn' : '')}
    ${row('Non-manifold', String(s.nonManifoldEdges), s.nonManifoldEdges > 0 ? 'bad' : 'good')}
    ${row('Area Variance', String(s.areaVariance))}
  </div>`;
}

function row(label, value, cls) {
  return `<div class="stat-row"><span class="stat-label">${label}</span><span class="stat-value ${cls || ''}">${value}</span></div>`;
}

// ========== Import ==========

async function importFile(filePath) {
  try {
    setLog('Loading ' + filePath.split(/[\\/]/).pop() + '...');
    const geo = await loadModel(filePath);

    removeMesh(originalView, state.originalMesh);
    removeMesh(resultView, state.resultMesh);
    state.resultMesh = null;
    state.outputFilePath = null;
    state.resultStats = null;

    state.originalMesh = addMesh(originalView, geo, state.wireframeEnabled ? matOriginalWire : matOriginal);
    state.inputFilePath = filePath;
    state.originalStats = computeStats(geo);

    document.getElementById('btn-run').disabled = false;
    document.getElementById('btn-export').disabled = true;
    document.getElementById('no-model-placeholder').classList.add('hidden');

    updateStats();
    setLog('Loaded: ' + filePath.split(/[\\/]/).pop());
    setProgress(0, 'Ready');
  } catch (err) {
    setLog('Error: ' + err.message);
  }
}

// ========== Run Pipeline ==========

async function runPipeline() {
  if (!state.inputFilePath || state.isProcessing) return;

  state.isProcessing = true;
  document.getElementById('btn-run').style.display = 'none';
  document.getElementById('btn-cancel').style.display = '';
  setProgress(10, 'Processing...');

  const params = gatherParams();
  await window.api.saveSettings(params);

  const result = await window.api.runRetopo(state.inputFilePath, params);

  state.isProcessing = false;
  document.getElementById('btn-run').style.display = '';
  document.getElementById('btn-cancel').style.display = 'none';

  if (result.error) {
    setProgress(0, 'Error');
    setLog('Error: ' + result.error + (result.details ? ' — ' + result.details.substring(0, 200) : ''));
    return;
  }

  try {
    state.outputFilePath = result.outputPath;
    const geo = await loadModel(result.outputPath);

    removeMesh(resultView, state.resultMesh);
    state.resultMesh = addMesh(resultView, geo, state.wireframeEnabled ? matResultWire : matResult);

    state.resultStats = result.stats || computeStats(geo);
    if (result.processingTime) state.resultStats.processingTime = result.processingTime;

    document.getElementById('btn-export').disabled = false;
    updateStats();
    setProgress(100, 'Complete');
    setLog('Done in ' + (result.processingTime || 0).toFixed(2) + 's — ' + state.resultStats.totalFaces.toLocaleString() + ' faces');
  } catch (err) {
    setLog('Error loading result: ' + err.message);
    setProgress(0, 'Error');
  }
}

// ========== Params ==========

function gatherParams() {
  return {
    mode: state.mode,
    targetFaces: parseInt(document.getElementById('targetFaces').value),
    targetError: parseFloat(document.getElementById('targetError').value),
    lockBorder: document.getElementById('lockBorder').checked,
    removeHidden: document.getElementById('removeHidden').checked,
    rayDensity: parseInt(document.getElementById('rayDensity').value),
    imTargetFaces: parseInt(document.getElementById('imTargetFaces').value),
    creaseAngle: parseInt(document.getElementById('creaseAngle').value),
    deterministic: document.getElementById('deterministic').checked,
    quadDominant: document.getElementById('quadDominant').checked,
    imSmooth: parseInt(document.getElementById('imSmooth').value)
  };
}

function applyParams(params) {
  if (params.mode) {
    state.mode = params.mode;
    setMode(params.mode);
  }
  for (const [key, val] of Object.entries(params)) {
    const el = document.getElementById(key);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = val;
    else {
      el.value = val;
      const n = document.getElementById(key + '-num');
      if (n) n.value = val;
    }
  }
}

// ========== UI ==========

function setProgress(p, t) {
  document.getElementById('progress-bar').style.width = p + '%';
  document.getElementById('progress-text').textContent = t || '';
}

function setLog(t) { document.getElementById('log-text').textContent = t; }

// Slider sync
for (const id of ['targetFaces', 'targetError', 'rayDensity', 'imTargetFaces', 'creaseAngle', 'imSmooth']) {
  const s = document.getElementById(id);
  const n = document.getElementById(id + '-num');
  if (!s || !n) continue;
  s.addEventListener('input', () => { n.value = s.value; });
  n.addEventListener('input', () => { s.value = Math.max(parseFloat(s.min), Math.min(parseFloat(s.max), parseFloat(n.value))); });
}

// Mode tabs
function setMode(mode) {
  state.mode = mode;
  document.getElementById('mode-decimate').style.display = mode === 'decimate' ? '' : 'none';
  document.getElementById('mode-quadretopo').style.display = mode === 'quadretopo' ? '' : 'none';
  document.querySelectorAll('.mode-tab').forEach(t => t.classList.toggle('active', t.dataset.mode === mode));
}

document.querySelectorAll('.mode-tab').forEach(t => {
  t.addEventListener('click', () => setMode(t.dataset.mode));
});

// Progress from main
window.api.onProgress((msg) => {
  const [stage, detail] = msg.split('|');
  const map = { decimate: 20, simplify: 50, occlusion: 70, convert: 15, quadremesh: 50, done: 95 };
  setProgress(map[stage] || 50, detail || stage);
  setLog(detail || stage);
});

// Buttons
document.getElementById('btn-import').addEventListener('click', async () => {
  const f = await window.api.importModel(); if (f) importFile(f);
});
document.getElementById('btn-export').addEventListener('click', async () => {
  if (state.outputFilePath) {
    const s = await window.api.exportModel(state.outputFilePath);
    if (s) setLog('Exported: ' + s);
  }
});
document.getElementById('btn-run').addEventListener('click', runPipeline);
document.getElementById('btn-cancel').addEventListener('click', async () => {
  await window.api.cancelRetopo();
  state.isProcessing = false;
  document.getElementById('btn-run').style.display = '';
  document.getElementById('btn-cancel').style.display = 'none';
  setProgress(0, 'Cancelled');
});

// Wireframe
document.getElementById('btn-wireframe').addEventListener('click', () => {
  state.wireframeEnabled = !state.wireframeEnabled;
  document.getElementById('btn-wireframe').classList.toggle('active', state.wireframeEnabled);
  if (state.originalMesh) state.originalMesh.material = state.wireframeEnabled ? matOriginalWire : matOriginal;
  if (state.resultMesh) state.resultMesh.material = state.wireframeEnabled ? matResultWire : matResult;
});

// Split view
document.getElementById('btn-split').addEventListener('click', () => {
  state.splitView = !state.splitView;
  document.getElementById('btn-split').classList.toggle('active', state.splitView);
  document.getElementById('viewport-container').classList.toggle('single-view', !state.splitView);
  setTimeout(resizeViewport, 50);
});

// Settings
document.getElementById('btn-settings').addEventListener('click', () => document.getElementById('settings-modal').style.display = 'flex');
document.getElementById('btn-close-settings').addEventListener('click', () => document.getElementById('settings-modal').style.display = 'none');
document.getElementById('settings-modal').addEventListener('click', (e) => { if (e.target.id === 'settings-modal') e.target.style.display = 'none'; });
document.getElementById('btn-browse-blender').addEventListener('click', async () => {
  const p = await window.api.setBlenderPath();
  if (p) { document.getElementById('blender-path-input').value = p; checkTools(); }
});

// Presets
document.getElementById('btn-save-preset').addEventListener('click', async () => {
  const n = prompt('Preset name:'); if (!n) return;
  await window.api.savePreset(n, gatherParams()); await refreshPresets(); setLog('Saved: ' + n);
});
document.getElementById('btn-load-preset').addEventListener('click', async () => {
  const n = document.getElementById('preset-select').value; if (!n) return;
  const p = await window.api.loadPresets(); if (p[n]) { applyParams(p[n]); setLog('Loaded: ' + n); }
});
document.getElementById('btn-delete-preset').addEventListener('click', async () => {
  const n = document.getElementById('preset-select').value; if (!n) return;
  await window.api.deletePreset(n); await refreshPresets(); setLog('Deleted: ' + n);
});
document.getElementById('btn-export-preset').addEventListener('click', () => window.api.exportPreset(gatherParams()));
document.getElementById('btn-import-preset').addEventListener('click', async () => {
  const d = await window.api.importPreset(); if (d) { applyParams(d); setLog('Preset imported'); }
});

async function refreshPresets() {
  const presets = await window.api.loadPresets();
  const sel = document.getElementById('preset-select');
  sel.innerHTML = '<option value="">-- Select Preset --</option>';
  for (const n of Object.keys(presets)) { const o = document.createElement('option'); o.value = n; o.textContent = n; sel.appendChild(o); }
}

// Drag & drop
const vc = document.getElementById('viewport-container');
const dov = document.getElementById('drop-overlay');
let dc = 0;
vc.addEventListener('dragenter', (e) => { e.preventDefault(); dc++; dov.classList.add('active'); });
vc.addEventListener('dragleave', (e) => { e.preventDefault(); dc--; if (dc <= 0) { dc = 0; dov.classList.remove('active'); } });
vc.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
vc.addEventListener('drop', (e) => {
  e.preventDefault(); dc = 0; dov.classList.remove('active');
  if (e.dataTransfer.files.length > 0) {
    const f = e.dataTransfer.files[0].path;
    if (['obj','fbx','glb','gltf','stl'].includes(ext(f))) importFile(f);
    else setLog('Unsupported format');
  }
});

// Tool detection
async function checkTools() {
  const im = await window.api.getInstantMeshesPath();
  document.getElementById('im-indicator').className = 'indicator ' + (im ? 'indicator-ok' : 'indicator-error');
  document.getElementById('im-text').textContent = im ? 'Instant Meshes OK' : 'IM Missing';

  const bl = await window.api.getBlenderPath();
  document.getElementById('blender-indicator').className = 'indicator ' + (bl ? 'indicator-ok' : 'indicator-warning');
  document.getElementById('blender-text').textContent = bl ? 'Blender OK' : 'Blender (optional)';
  document.getElementById('blender-path-input').value = bl || '';
}

// Init
(async () => {
  await checkTools();
  const saved = await window.api.getSettings();
  if (saved) applyParams(saved);
  await refreshPresets();
  resizeViewport();
})();
