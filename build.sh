#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

mkdir -p web

echo "Building kiln_wasm.wasm..."
(cd kiln && c3c build kiln_wasm)
cp kiln/build/kiln_wasm.wasm web/kiln_wasm.wasm

echo "Copying WebGPU JS bridge..."
cp wgpu.c3l/lib/webgpu.js web/webgpu.js

echo "Building viewer.wasm..."
c3c build viewer

echo ""
echo "Built artifacts:"
ls -lh web/kiln_wasm.wasm web/viewer.wasm web/webgpu.js
