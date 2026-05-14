#!/usr/bin/env node

import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { draco, meshopt, prune } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = 'E:/glTF-Sample-Assets/Models';
const RESULTS_FILE = path.join(PROJECT_ROOT, 'results', 'benchmark.json');
const COMPRESSED_DIR = path.join(PROJECT_ROOT, 'compressed');

// CLI args
const args = process.argv.slice(2);
const modelFilter = args.find(a => a.startsWith('--model='))?.split('=')[1];
const resume = args.includes('--resume');

function discoverModels() {
  const models = [];
  const entries = fs.readdirSync(ASSETS_DIR, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (modelFilter && entry.name !== modelFilter) continue;

    const modelDir = path.join(ASSETS_DIR, entry.name);
    let sourcePath = null;
    let format = null;

    // Prefer glTF-Binary (.glb), fall back to glTF (separated)
    const binaryDir = path.join(modelDir, 'glTF-Binary');
    if (fs.existsSync(binaryDir)) {
      const glbFiles = fs.readdirSync(binaryDir).filter(f => f.endsWith('.glb'));
      if (glbFiles.length > 0) {
        sourcePath = path.join(binaryDir, glbFiles[0]);
        format = 'glb';
      }
    }

    if (!sourcePath) {
      const gltfDir = path.join(modelDir, 'glTF');
      if (fs.existsSync(gltfDir)) {
        const gltfFiles = fs.readdirSync(gltfDir).filter(f => f.endsWith('.gltf'));
        if (gltfFiles.length > 0) {
          sourcePath = path.join(gltfDir, gltfFiles[0]);
          format = 'gltf';
        }
      }
    }

    if (sourcePath) {
      models.push({ name: entry.name, path: sourcePath, format });
    }
  }

  return models.sort((a, b) => a.name.localeCompare(b.name));
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function savingsPct(original, compressed) {
  return ((1 - compressed / original) * 100).toFixed(1) + '%';
}

/** Strip textures, images, and animations — keep only geometry + materials. */
async function stripToGeometryOnly(doc) {
  for (const tex of doc.getRoot().listTextures()) {
    tex.dispose();
  }
  for (const anim of doc.getRoot().listAnimations()) {
    anim.dispose();
  }
  await doc.transform(prune());
  return doc;
}

async function main() {
  console.log('=== glTF Compression Benchmark ===\n');
  console.log('Initializing encoders...');

  await MeshoptEncoder.ready;

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'draco3d.encoder': await draco3d.createEncoderModule(),
      'draco3d.decoder': await draco3d.createDecoderModule(),
      'meshopt.encoder': MeshoptEncoder,
      'meshopt.decoder': MeshoptDecoder,
    });

  const models = discoverModels();
  console.log(`Found ${models.length} models\n`);

  // Resume support
  let results = [];
  const processed = new Set();
  if (resume && fs.existsSync(RESULTS_FILE)) {
    results = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf-8'));
    results.forEach(r => processed.add(r.name));
    console.log(`Resuming: ${processed.size} already processed\n`);
  }

  fs.mkdirSync(path.dirname(RESULTS_FILE), { recursive: true });
  fs.mkdirSync(COMPRESSED_DIR, { recursive: true });

  let successCount = 0;
  let failCount = 0;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];

    if (processed.has(model.name)) {
      console.log(`[${i + 1}/${models.length}] ${model.name} — skipped (done)`);
      continue;
    }

    console.log(`[${i + 1}/${models.length}] ${model.name} (${model.format})`);

    const result = {
      name: model.name,
      sourceFormat: model.format,
      originalSize: null,
      draco: null,
      meshoptTransform: null,
      meshoptGltfpack: null,
      geometry: {
        originalSize: null,
        draco: null,
        meshoptTransform: null,
        meshoptGltfpack: null,
      },
    };

    try {
      // ───── TOTAL PASS ─────
      const baseDoc = await io.read(model.path);
      const baselineGlb = await io.writeBinary(baseDoc);
      result.originalSize = baselineGlb.byteLength;
      console.log(`  Total baseline: ${formatSize(result.originalSize)}`);

      // Draco
      try {
        const doc = await io.read(model.path);
        await doc.transform(draco({ method: 'edgebreaker' }));
        const glb = await io.writeBinary(doc);
        result.draco = { size: glb.byteLength };
        console.log(`  Draco: ${formatSize(glb.byteLength)} (${savingsPct(result.originalSize, glb.byteLength)} savings)`);
      } catch (e) {
        result.draco = { error: e.message };
        console.log(`  Draco: FAILED — ${e.message.split('\n')[0]}`);
      }

      // Meshopt (gltf-transform)
      try {
        const doc = await io.read(model.path);
        await doc.transform(meshopt({ encoder: MeshoptEncoder, decoder: MeshoptDecoder }));
        const glb = await io.writeBinary(doc);
        result.meshoptTransform = { size: glb.byteLength };
        console.log(`  Meshopt (gltf-transform): ${formatSize(glb.byteLength)} (${savingsPct(result.originalSize, glb.byteLength)} savings)`);
      } catch (e) {
        result.meshoptTransform = { error: e.message };
        console.log(`  Meshopt (gltf-transform): FAILED — ${e.message.split('\n')[0]}`);
      }

      // Meshopt (gltfpack)
      try {
        const outputDir = path.join(COMPRESSED_DIR, model.name);
        const outputPath = path.join(outputDir, 'gltfpack.glb');
        fs.mkdirSync(outputDir, { recursive: true });
        const inputPath = model.path.replace(/\\/g, '/');
        const outPath = outputPath.replace(/\\/g, '/');
        execSync(`npx gltfpack -i "${inputPath}" -o "${outPath}" -cc`, {
          timeout: 120000, stdio: 'pipe', cwd: PROJECT_ROOT,
        });
        const size = fs.statSync(outputPath).size;
        result.meshoptGltfpack = { size };
        console.log(`  Meshopt (gltfpack): ${formatSize(size)} (${savingsPct(result.originalSize, size)} savings)`);
      } catch (e) {
        const msg = e.stderr?.toString().trim() || e.message;
        result.meshoptGltfpack = { error: msg.split('\n')[0] };
        console.log(`  Meshopt (gltfpack): FAILED — ${msg.split('\n')[0]}`);
      }

      // ───── GEOMETRY-ONLY PASS ─────
      console.log('  --- Geometry Only ---');

      // Geometry baseline (stripped of textures + animations)
      try {
        const doc = await io.read(model.path);
        await stripToGeometryOnly(doc);
        const glb = await io.writeBinary(doc);
        result.geometry.originalSize = glb.byteLength;
        console.log(`  Geo baseline: ${formatSize(glb.byteLength)}`);

        // Geometry + Draco
        try {
          const doc2 = await io.read(model.path);
          await stripToGeometryOnly(doc2);
          await doc2.transform(draco({ method: 'edgebreaker' }));
          const glb2 = await io.writeBinary(doc2);
          result.geometry.draco = { size: glb2.byteLength };
          console.log(`  Geo Draco: ${formatSize(glb2.byteLength)} (${savingsPct(result.geometry.originalSize, glb2.byteLength)} savings)`);
        } catch (e) {
          result.geometry.draco = { error: e.message };
          console.log(`  Geo Draco: FAILED — ${e.message.split('\n')[0]}`);
        }

        // Geometry + Meshopt (gltf-transform)
        try {
          const doc2 = await io.read(model.path);
          await stripToGeometryOnly(doc2);
          await doc2.transform(meshopt({ encoder: MeshoptEncoder, decoder: MeshoptDecoder }));
          const glb2 = await io.writeBinary(doc2);
          result.geometry.meshoptTransform = { size: glb2.byteLength };
          console.log(`  Geo Meshopt (gltf-transform): ${formatSize(glb2.byteLength)} (${savingsPct(result.geometry.originalSize, glb2.byteLength)} savings)`);
        } catch (e) {
          result.geometry.meshoptTransform = { error: e.message };
          console.log(`  Geo Meshopt (gltf-transform): FAILED — ${e.message.split('\n')[0]}`);
        }

        // Geometry + Meshopt (gltfpack) — write stripped to temp file first
        try {
          const outputDir = path.join(COMPRESSED_DIR, model.name);
          const strippedPath = path.join(outputDir, 'stripped.glb');
          const outputPath = path.join(outputDir, 'gltfpack-geo.glb');
          fs.mkdirSync(outputDir, { recursive: true });

          // Write stripped model to temp file for gltfpack
          const doc2 = await io.read(model.path);
          await stripToGeometryOnly(doc2);
          const strippedGlb = await io.writeBinary(doc2);
          fs.writeFileSync(strippedPath, Buffer.from(strippedGlb));

          const inPath = strippedPath.replace(/\\/g, '/');
          const outPath = outputPath.replace(/\\/g, '/');
          execSync(`npx gltfpack -i "${inPath}" -o "${outPath}" -cc`, {
            timeout: 120000, stdio: 'pipe', cwd: PROJECT_ROOT,
          });
          const size = fs.statSync(outputPath).size;
          result.geometry.meshoptGltfpack = { size };
          console.log(`  Geo Meshopt (gltfpack): ${formatSize(size)} (${savingsPct(result.geometry.originalSize, size)} savings)`);

          // Clean up temp stripped file
          fs.unlinkSync(strippedPath);
        } catch (e) {
          const msg = e.stderr?.toString().trim() || e.message;
          result.geometry.meshoptGltfpack = { error: msg.split('\n')[0] };
          console.log(`  Geo Meshopt (gltfpack): FAILED — ${msg.split('\n')[0]}`);
        }
      } catch (e) {
        console.log(`  Geo strip FAILED: ${e.message.split('\n')[0]}`);
      }

      successCount++;
    } catch (e) {
      result.error = e.message;
      console.log(`  FAILED to read: ${e.message.split('\n')[0]}`);
      failCount++;
    }

    results.push(result);

    // Save after each model for resume support
    fs.writeFileSync(RESULTS_FILE, JSON.stringify(results, null, 2));
  }

  console.log(`\n=== Done ===`);
  console.log(`Processed: ${successCount} success, ${failCount} failed`);
  console.log(`Results: ${RESULTS_FILE}`);
  console.log(`\nRun "npm run report" to generate the HTML report.`);
}

main().catch(err => {
  console.error('\nFatal error:', err);
  process.exit(1);
});
