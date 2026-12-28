# Kiln Playground

Split-screen browser playground for [Kiln](https://github.com/tonis2/kiln) procedural 3D modeling, powered by a C3 `wasm32` [WebGPU](https://github.com/tonis2/wgpu.c3l) renderer with PBR materials, punctual lighting, animations, skinning, and rigid-body physics (`collision.c3l`).

## Prerequisites

- [c3c](https://github.com/c3lang/c3c) 0.8.7+
- Python 3 (for local static serving)
- A WebGPU-capable browser (Chrome 113+, Edge 113+, Safari 26+, or Firefox with WebGPU). Browsers without WebGPU automatically fall back to Kiln's CPU software preview and still support editing and `.glb` download.

## Quick Start

```sh
git clone --recursive https://github.com/tonis2/kiln-playground.git
cd kiln-playground
./build.sh
./serve.sh
```

Then open <http://localhost:8080>.

## Controls

| Input | Action |
| --- | --- |
| `Cmd+Enter` / `Ctrl+Enter` | Rebuild GLB from the current Kiln code |
| `Tab` / `Shift+Tab` | Indent / outdent selection in editor |
| Left-drag (viewport) | Orbit camera |
| Right-drag or Shift+drag | Pan camera |
| Mouse wheel | Zoom |
| Double-click or `R` | Reset camera |

## Architecture

- **`kiln/`** (submodule): compiled to freestanding `web/kiln_wasm.wasm` and executed inside a Web Worker so modeling and PBR baking never block the UI.
- **`wgpu.c3l/`** (submodule): C3 WebGPU bindings and JS bridge (`web/webgpu.js`).
- **`src/`**: C3 `wasm32` WebGPU viewer (`web/viewer.wasm`) reading in-memory `.glb` scenes via `gltf.c3l`, decoding embedded PNG/JPEG textures via `image.c3l`, running Y-up rigid-body physics via `collision.c3l`, and rendering PBR materials, lights, animations, and debug overlays.
- **`web/`**: Static split-screen UI deployed to GitHub Pages via `.github/workflows/deploy.yml`.
