# glTF Compression Benchmark

Comparison of **Draco** and **Meshopt** mesh compression for glTF 2.0 assets, tested against the full [Khronos glTF Sample Assets](https://github.com/KhronosGroup/glTF-Sample-Assets) collection.

## Compression Methods

| Method | Extension | Tool | Description |
|--------|-----------|------|-------------|
| Draco | `KHR_draco_mesh_compression` | [gltf-transform](https://gltf-transform.dev) | Google's geometry compression, edgebreaker method |
| Meshopt (gltf-transform) | `EXT_meshopt_compression` | [gltf-transform](https://gltf-transform.dev) | Meshopt compression with quantization |
| Meshopt (gltfpack) | `EXT_meshopt_compression` | [gltfpack](https://meshoptimizer.org/gltf/) | Native meshoptimizer pipeline with mesh optimization + quantization + compression |

## Quick Start

```bash
npm install
npm run benchmark        # Run compression on all models
npm run report           # Generate HTML comparison report
```

Then open `report/index.html` in a browser.

### Options

```bash
# Resume an interrupted benchmark
npm run benchmark:resume

# Benchmark a single model
node scripts/benchmark.js --model=DamagedHelmet
```

## Methodology

1. **Baseline**: Each model is loaded and re-packed as an uncompressed `.glb`. This normalized file size is the baseline.
2. **Compression**: Each method is applied independently to the original source, producing a compressed `.glb`.
3. **Comparison**: File sizes and savings percentages are recorded and compared.

### Notes

- Savings = `(1 - compressed / original) × 100%`
- Texture data is included in file sizes but not recompressed by these mesh compression methods
- gltfpack applies additional mesh optimizations (vertex cache, overdraw) beyond just compression
- Some models have minimal or no mesh geometry, resulting in little/no compression benefit

## Project Structure

```
├── scripts/
│   ├── benchmark.js          # Runs all compressions, saves results
│   └── generate-report.js    # Generates HTML report from results
├── results/
│   └── benchmark.json        # Raw benchmark data
├── compressed/               # Temporary compressed files (gitignored)
├── report/
│   └── index.html            # Interactive comparison dashboard
└── package.json
```

## Requirements

- Node.js >= 18

## License

MIT
