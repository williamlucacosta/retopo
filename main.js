const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const Store = require('electron-store');

const store = new Store({
  defaults: {
    blenderPath: '',
    lastParams: {
      mode: 'decimate',
      // Decimation params
      targetFaces: 3000,
      targetError: 0.01,
      lockBorder: true,
      removeHidden: false,
      rayDensity: 128,
      // Instant Meshes params
      imTargetFaces: 5000,
      creaseAngle: 30,
      deterministic: true,
      quadDominant: false,
      imSmooth: 2
    },
    presets: {}
  }
});

let mainWindow;
let activeProcess = null;
let cancelled = false;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1200,
    minHeight: 700,
    title: 'AutoRetopo',
    backgroundColor: '#1a1a2e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.setMenuBarVisibility(false);
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (activeProcess) activeProcess.kill();
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// ==============================
// OBJ Parser / Writer
// ==============================

function parseOBJ(text) {
  const positions = [];
  const normals = [];
  const faces = [];

  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'v' && parts.length >= 4) {
      positions.push(parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3]));
    } else if (parts[0] === 'vn' && parts.length >= 4) {
      normals.push(parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3]));
    } else if (parts[0] === 'f') {
      const faceVerts = [];
      for (let i = 1; i < parts.length; i++) {
        const idx = parseInt(parts[i].split('/')[0]) - 1;
        faceVerts.push(idx);
      }
      // Triangulate n-gon faces
      for (let i = 1; i < faceVerts.length - 1; i++) {
        faces.push(faceVerts[0], faceVerts[i], faceVerts[i + 1]);
      }
    }
  }

  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(faces),
    vertexCount: positions.length / 3,
    triangleCount: faces.length / 3
  };
}

function writeOBJ(positions, indices, outputPath) {
  const lines = ['# AutoRetopo - meshoptimizer output'];

  const vertCount = positions.length / 3;
  for (let i = 0; i < vertCount; i++) {
    lines.push(`v ${positions[i * 3].toFixed(6)} ${positions[i * 3 + 1].toFixed(6)} ${positions[i * 3 + 2].toFixed(6)}`);
  }

  const triCount = indices.length / 3;
  for (let i = 0; i < triCount; i++) {
    // OBJ is 1-indexed
    lines.push(`f ${indices[i * 3] + 1} ${indices[i * 3 + 1] + 1} ${indices[i * 3 + 2] + 1}`);
  }

  fs.writeFileSync(outputPath, lines.join('\n') + '\n');
}

// ==============================
// Hidden Face Removal (Occlusion Culling)
// Uses multi-directional raycasting to find interior faces
// that are never visible from any external viewpoint.
// ==============================

function removeHiddenFaces(positions, indices, rayDensity) {
  const triCount = indices.length / 3;
  if (triCount === 0) return indices;

  // Compute bounding box
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const usedVerts = new Set(indices);
  for (const vi of usedVerts) {
    const x = positions[vi * 3], y = positions[vi * 3 + 1], z = positions[vi * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  const pad = Math.max(maxX - minX, maxY - minY, maxZ - minZ) * 0.1;
  minX -= pad; minY -= pad; minZ -= pad;
  maxX += pad; maxY += pad; maxZ += pad;

  // Precompute triangle data
  const tris = [];
  for (let i = 0; i < triCount; i++) {
    const ai = indices[i * 3], bi = indices[i * 3 + 1], ci = indices[i * 3 + 2];
    const ax = positions[ai * 3], ay = positions[ai * 3 + 1], az = positions[ai * 3 + 2];
    const bx = positions[bi * 3], by = positions[bi * 3 + 1], bz = positions[bi * 3 + 2];
    const cx = positions[ci * 3], cy = positions[ci * 3 + 1], cz = positions[ci * 3 + 2];

    // Face center
    const centerX = (ax + bx + cx) / 3;
    const centerY = (ay + by + cy) / 3;
    const centerZ = (az + bz + cz) / 3;

    // Face normal (cross product of edges)
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);

    tris.push({
      idx: i,
      v0: [ax, ay, az], v1: [bx, by, bz], v2: [cx, cy, cz],
      center: [centerX, centerY, centerZ],
      normal: nl > 0 ? [nx / nl, ny / nl, nz / nl] : [0, 1, 0],
      e1: [e1x, e1y, e1z], e2: [e2x, e2y, e2z]
    });
  }

  // Moller-Trumbore ray-triangle intersection
  function rayTriIntersect(ox, oy, oz, dx, dy, dz, tri) {
    const EPSILON = 1e-8;
    const e1x = tri.e1[0], e1y = tri.e1[1], e1z = tri.e1[2];
    const e2x = tri.e2[0], e2y = tri.e2[1], e2z = tri.e2[2];

    const hx = dy * e2z - dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y - dy * e2x;

    const a = e1x * hx + e1y * hy + e1z * hz;
    if (a > -EPSILON && a < EPSILON) return -1;

    const f = 1.0 / a;
    const sx = ox - tri.v0[0], sy = oy - tri.v0[1], sz = oz - tri.v0[2];
    const u = f * (sx * hx + sy * hy + sz * hz);
    if (u < 0 || u > 1) return -1;

    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = f * (dx * qx + dy * qy + dz * qz);
    if (v < 0 || u + v > 1) return -1;

    const t = f * (e2x * qx + e2y * qy + e2z * qz);
    return t > EPSILON ? t : -1;
  }

  // For each triangle, shoot rays from outside the bbox toward its center.
  // If all rays are blocked by other triangles, the face is hidden.
  const visible = new Uint8Array(triCount); // 0 = hidden, 1 = visible

  // Generate ray directions: fibonacci sphere for uniform coverage
  const numDirs = Math.max(32, Math.min(256, rayDensity));
  const directions = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < numDirs; i++) {
    const y = 1 - (i / (numDirs - 1)) * 2; // -1 to 1
    const radius = Math.sqrt(1 - y * y);
    const theta = goldenAngle * i;
    directions.push([Math.cos(theta) * radius, y, Math.sin(theta) * radius]);
  }

  // For each face, check if any external ray can reach it
  for (let fi = 0; fi < triCount; fi++) {
    const tri = tris[fi];
    const cx = tri.center[0], cy = tri.center[1], cz = tri.center[2];
    const nx = tri.normal[0], ny = tri.normal[1], nz = tri.normal[2];

    let isVisible = false;

    for (const dir of directions) {
      // Only check directions that face roughly toward the normal side
      // (a face can only be seen from its front side)
      const dot = dir[0] * nx + dir[1] * ny + dir[2] * nz;
      if (dot < 0.05) continue; // ray coming from behind the face

      // Ray origin: far away along -dir from center
      const dist = Math.max(maxX - minX, maxY - minY, maxZ - minZ) * 2;
      const ox = cx - dir[0] * dist;
      const oy = cy - dir[1] * dist;
      const oz = cz - dir[2] * dist;

      // Find closest hit along this ray
      let closestT = Infinity;
      let closestIdx = -1;

      for (let ti = 0; ti < triCount; ti++) {
        const t = rayTriIntersect(ox, oy, oz, dir[0], dir[1], dir[2], tris[ti]);
        if (t > 0 && t < closestT) {
          closestT = t;
          closestIdx = ti;
        }
      }

      // If this triangle is the first hit, it's visible from this direction
      if (closestIdx === fi) {
        isVisible = true;
        break;
      }
    }

    visible[fi] = isVisible ? 1 : 0;
  }

  // Build output indices with only visible faces
  const result = [];
  let removedCount = 0;
  for (let i = 0; i < triCount; i++) {
    if (visible[i]) {
      result.push(indices[i * 3], indices[i * 3 + 1], indices[i * 3 + 2]);
    } else {
      removedCount++;
    }
  }

  console.log(`Hidden face removal: ${removedCount} hidden faces removed out of ${triCount}`);
  return result;
}

// ==============================
// meshoptimizer Decimation
// ==============================

async function runMeshoptDecimation(inputFilePath, params) {
  const startTime = Date.now();

  // Step 1: Read and parse the OBJ
  mainWindow.webContents.send('retopo-progress', 'decimate|Reading mesh...');

  const ext = path.extname(inputFilePath).toLowerCase();

  // If not OBJ, convert via Blender first
  let objPath = inputFilePath;
  if (ext !== '.obj') {
    const blenderPath = findBlenderPath();
    if (!blenderPath) {
      return { error: `Input is ${ext}. Blender is needed to convert to OBJ first. Please install Blender or use an OBJ file.` };
    }

    mainWindow.webContents.send('retopo-progress', 'decimate|Converting to OBJ...');
    const tempOBJ = path.join(app.getPath('temp'), `convert_${Date.now()}.obj`);
    const convertScript = path.join(__dirname, 'blender_scripts', 'convert.py');

    const convResult = await spawnAsync(blenderPath, [
      '--background', '--python', convertScript, '--',
      '--input', inputFilePath,
      '--output', tempOBJ
    ]);

    if (convResult.code !== 0 || !fs.existsSync(tempOBJ)) {
      return { error: 'Failed to convert to OBJ', details: convResult.stderr.slice(-500) };
    }
    objPath = tempOBJ;
  }

  const objText = fs.readFileSync(objPath, 'utf-8');
  const mesh = parseOBJ(objText);

  mainWindow.webContents.send('retopo-progress', 'decimate|Loaded: ' + mesh.vertexCount + ' verts, ' + mesh.triangleCount + ' tris');

  // Step 2: Load meshoptimizer WASM (ESM module — must use dynamic import)
  mainWindow.webContents.send('retopo-progress', 'decimate|Initializing meshoptimizer...');

  const meshoptModule = await import('meshoptimizer');
  const MeshoptSimplifier = meshoptModule.MeshoptSimplifier;
  await MeshoptSimplifier.ready;

  // Step 3: Simplify
  const targetIndexCount = params.targetFaces * 3; // faces → triangle indices
  const targetError = params.targetError || 0.01;
  const flags = [];
  if (params.lockBorder) flags.push('LockBorder');

  mainWindow.webContents.send('retopo-progress', 'simplify|Simplifying ' + mesh.triangleCount + ' → ~' + params.targetFaces + ' faces...');

  const [simplifiedIndices, error] = MeshoptSimplifier.simplify(
    mesh.indices,
    mesh.positions,
    3, // stride (3 floats per vertex)
    targetIndexCount,
    targetError,
    flags
  );

  // Remove degenerate triangles
  let cleanIndices = [];
  for (let i = 0; i < simplifiedIndices.length; i += 3) {
    const a = simplifiedIndices[i], b = simplifiedIndices[i + 1], c = simplifiedIndices[i + 2];
    if (a !== b && b !== c && a !== c) {
      cleanIndices.push(a, b, c);
    }
  }

  // Hidden face removal — raycast occlusion culling
  if (params.removeHidden && cleanIndices.length > 0) {
    mainWindow.webContents.send('retopo-progress', 'occlusion|Removing hidden faces...');
    cleanIndices = removeHiddenFaces(mesh.positions, cleanIndices, params.rayDensity || 128);
    mainWindow.webContents.send('retopo-progress', 'occlusion|Hidden removal done: ' + (cleanIndices.length / 3) + ' faces remaining');
  }

  // Build old→new vertex remap from used vertices
  const usedVertsSorted = [...new Set(cleanIndices)].sort((a, b) => a - b);
  const remap = new Map();
  const newPositions = new Float32Array(usedVertsSorted.length * 3);

  for (let i = 0; i < usedVertsSorted.length; i++) {
    const oldIdx = usedVertsSorted[i];
    remap.set(oldIdx, i);
    newPositions[i * 3]     = mesh.positions[oldIdx * 3];
    newPositions[i * 3 + 1] = mesh.positions[oldIdx * 3 + 1];
    newPositions[i * 3 + 2] = mesh.positions[oldIdx * 3 + 2];
  }

  const finalIndices = new Uint32Array(cleanIndices.length);
  for (let i = 0; i < cleanIndices.length; i++) {
    finalIndices[i] = remap.get(cleanIndices[i]);
  }
  const finalPositions = newPositions;

  const newTriCount = finalIndices.length / 3;
  const newVertCount = finalPositions.length / 3;

  mainWindow.webContents.send('retopo-progress', 'done|Done: ' + newTriCount + ' triangles, ' + newVertCount + ' vertices');

  // Step 4: Write output
  const outputPath = path.join(app.getPath('temp'), `decimated_${Date.now()}.obj`);
  writeOBJ(finalPositions, finalIndices, outputPath);

  const elapsed = (Date.now() - startTime) / 1000;

  return {
    outputPath,
    processingTime: elapsed,
    stats: {
      vertices: newVertCount,
      edges: Math.round(newTriCount * 1.5),
      triangles: newTriCount,
      quads: 0,
      ngons: 0,
      totalFaces: newTriCount,
      quadPercentage: 0,
      nonManifoldEdges: 0,
      areaVariance: 0,
      error: error
    },
    inputStats: {
      vertices: mesh.vertexCount,
      triangles: mesh.triangleCount
    }
  };
}

// ==============================
// Instant Meshes Quad Retopo
// ==============================

function findInstantMeshesPath() {
  // Platform-specific bundled binaries
  const platform = process.platform; // 'win32', 'darwin', 'linux'
  const platformDir = platform === 'linux' ? 'linux-bin' : platform;
  const exeName = platform === 'win32' ? 'Instant Meshes.exe' : 'Instant Meshes';

  const bundled = path.join(__dirname, 'bin', platformDir, exeName);
  if (fs.existsSync(bundled)) return bundled;

  // Fallback: check system PATH
  const names = platform === 'win32'
    ? ['Instant Meshes.exe', 'InstantMeshes.exe']
    : ['Instant Meshes', 'InstantMeshes', 'instant-meshes'];

  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function findBlenderPath() {
  const custom = store.get('blenderPath');
  if (custom && fs.existsSync(custom)) return custom;

  const candidates = [];
  if (process.platform === 'win32') {
    const programFiles = [
      process.env['PROGRAMFILES'] || 'C:\\Program Files',
      process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
    ];
    for (const pf of programFiles) {
      if (!fs.existsSync(pf)) continue;
      try {
        for (const entry of fs.readdirSync(pf).filter(e => e.toLowerCase().startsWith('blender'))) {
          candidates.push(path.join(pf, entry, 'blender.exe'));
        }
      } catch (_) { /* skip */ }
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Blender.app/Contents/MacOS/Blender');
  } else {
    candidates.push('/usr/bin/blender', '/usr/local/bin/blender', '/snap/bin/blender');
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function spawnAsync(cmd, args) {
  return new Promise((resolve, reject) => {
    let stdoutData = '';
    let stderrData = '';
    const proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    activeProcess = proc;
    proc.stdout.on('data', (data) => { stdoutData += data.toString(); });
    proc.stderr.on('data', (data) => { stderrData += data.toString(); });
    proc.on('close', (code) => { activeProcess = null; resolve({ code, stdout: stdoutData, stderr: stderrData }); });
    proc.on('error', (err) => { activeProcess = null; reject(err); });
  });
}

async function runInstantMeshes(inputFilePath, params) {
  const imPath = findInstantMeshesPath();
  if (!imPath) return { error: 'Instant Meshes not found in bin/ folder.' };

  const startTime = Date.now();
  const tempDir = app.getPath('temp');
  const ext = path.extname(inputFilePath).toLowerCase();
  let imInput = inputFilePath;

  // Convert if needed
  if (ext !== '.obj' && ext !== '.ply') {
    const blenderPath = findBlenderPath();
    if (!blenderPath) return { error: `Need Blender to convert ${ext} to OBJ first.` };

    mainWindow.webContents.send('retopo-progress', 'convert|Converting to OBJ...');
    const convertOutput = path.join(tempDir, `im_convert_${Date.now()}.obj`);
    const convertScript = path.join(__dirname, 'blender_scripts', 'convert.py');
    const convResult = await spawnAsync(blenderPath, [
      '--background', '--python', convertScript, '--',
      '--input', inputFilePath, '--output', convertOutput
    ]);
    if (convResult.code !== 0 || !fs.existsSync(convertOutput)) {
      return { error: 'OBJ conversion failed' };
    }
    imInput = convertOutput;
  }

  const outputPath = path.join(tempDir, `im_output_${Date.now()}.obj`);
  const imArgs = [
    '-o', outputPath,
    '-f', String(params.imTargetFaces),
    '-c', String(params.creaseAngle),
    '-S', String(params.imSmooth)
  ];
  if (params.deterministic) imArgs.push('-d');
  if (params.quadDominant) imArgs.push('-D');
  imArgs.push(imInput);

  mainWindow.webContents.send('retopo-progress', 'quadremesh|Running Instant Meshes...');
  const result = await spawnAsync(imPath, imArgs);

  if (!fs.existsSync(outputPath)) {
    return { error: 'Instant Meshes produced no output', details: result.stdout.slice(-500) };
  }

  return {
    outputPath,
    processingTime: (Date.now() - startTime) / 1000,
    stats: null
  };
}

// ==============================
// IPC Handlers
// ==============================

ipcMain.handle('get-blender-path', () => findBlenderPath());
ipcMain.handle('get-instant-meshes-path', () => findInstantMeshesPath());

ipcMain.handle('set-blender-path', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Blender Executable',
    filters: process.platform === 'win32'
      ? [{ name: 'Executable', extensions: ['exe'] }]
      : [{ name: 'All Files', extensions: ['*'] }],
    properties: ['openFile']
  });
  if (!result.canceled && result.filePaths.length > 0) {
    store.set('blenderPath', result.filePaths[0]);
    return result.filePaths[0];
  }
  return null;
});

ipcMain.handle('import-model', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import 3D Model',
    filters: [{ name: '3D Models', extensions: ['obj', 'fbx', 'glb', 'gltf', 'stl'] }],
    properties: ['openFile']
  });
  if (!result.canceled && result.filePaths.length > 0) return result.filePaths[0];
  return null;
});

ipcMain.handle('read-file', async (_event, filePath) => fs.readFileSync(filePath));
ipcMain.handle('get-settings', () => store.get('lastParams'));
ipcMain.handle('save-settings', (_event, params) => store.set('lastParams', params));

ipcMain.handle('save-preset', (_event, name, params) => {
  const presets = store.get('presets') || {};
  presets[name] = params;
  store.set('presets', presets);
  return true;
});

ipcMain.handle('load-presets', () => store.get('presets') || {});

ipcMain.handle('delete-preset', (_event, name) => {
  const presets = store.get('presets') || {};
  delete presets[name];
  store.set('presets', presets);
  return true;
});

ipcMain.handle('export-model', async (_event, sourceFilePath) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Model',
    filters: [
      { name: 'Wavefront OBJ', extensions: ['obj'] },
      { name: 'glTF Binary', extensions: ['glb'] },
      { name: 'FBX', extensions: ['fbx'] },
      { name: 'STL', extensions: ['stl'] }
    ]
  });
  if (result.canceled || !result.filePath) return null;

  const srcExt = path.extname(sourceFilePath).toLowerCase();
  const dstExt = path.extname(result.filePath).toLowerCase();

  // Same format — just copy
  if (srcExt === dstExt) {
    fs.copyFileSync(sourceFilePath, result.filePath);
    return result.filePath;
  }

  // Different format — convert via Blender
  const blenderPath = findBlenderPath();
  if (!blenderPath) {
    // Fallback: just copy OBJ if Blender not available and target is OBJ
    if (dstExt === '.obj') {
      fs.copyFileSync(sourceFilePath, result.filePath);
      return result.filePath;
    }
    return { error: 'Blender is required to export as ' + dstExt.toUpperCase() };
  }

  const exportScript = path.join(__dirname, 'blender_scripts', 'export_convert.py');
  const convResult = await spawnAsync(blenderPath, [
    '--background', '--python', exportScript, '--',
    '--input', sourceFilePath,
    '--output', result.filePath
  ]);

  if (convResult.code === 0 && fs.existsSync(result.filePath)) {
    return result.filePath;
  }
  return { error: 'Export conversion failed', details: convResult.stderr.slice(-500) };
});

ipcMain.handle('export-preset', async (_event, presetData) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Preset',
    filters: [{ name: 'JSON', extensions: ['json'] }]
  });
  if (!result.canceled && result.filePath) {
    fs.writeFileSync(result.filePath, JSON.stringify(presetData, null, 2));
    return result.filePath;
  }
  return null;
});

ipcMain.handle('import-preset', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Preset',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile']
  });
  if (!result.canceled && result.filePaths.length > 0) {
    return JSON.parse(fs.readFileSync(result.filePaths[0], 'utf-8'));
  }
  return null;
});

// ==============================
// Main Pipeline Dispatcher
// ==============================

ipcMain.handle('run-retopo', async (_event, inputFilePath, params) => {
  cancelled = false;
  try {
    if (params.mode === 'decimate') {
      return await runMeshoptDecimation(inputFilePath, params);
    } else {
      return await runInstantMeshes(inputFilePath, params);
    }
  } catch (err) {
    return { error: `Pipeline error: ${err.message}` };
  }
});

ipcMain.handle('cancel-retopo', () => {
  cancelled = true;
  if (activeProcess) {
    activeProcess.kill();
    activeProcess = null;
    return true;
  }
  return false;
});

ipcMain.handle('get-temp-dir', () => app.getPath('temp'));
