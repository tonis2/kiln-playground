# Kiln Playground

Split-screen browser playground for [kiln](https://github.com/tonis2/kiln) and [wgpu.c3l](https://github.com/tonis2/wgpu.c3l): edit `.kiln` code on the left and inspect the baked `.glb` live in a C3 `wasm32` WebGPU viewer on the right (PBR materials, clearcoat, transmission/volume, punctual lights, animations, skinning, collider wireframes, and live rigid-body physics).

## Features

- **512px default PBR bake** (`128` / `256` / `512` / `1024`) with interactive `Fast` bake mode and persistent UV-space bake caching inside `kiln_wasm.wasm`.
- **Showcase Presets**: Treasure Chest (Hero PBR + dispersive crimson ruby), Physics Contraption (static ramp, rolling brass striker, dominoes, crates & glossy clearcoat spheres), Animated Clockwork Gears, Mark V Diving Helmet, Mossy Rune Golem (SDF sculpt), and External KTX2 Material Shaderball.
- **Material Viewer** (`Materials` tab): Parses every built `.glb` directly in JS to show swatches, metallic/roughness values, extension badges (`Clearcoat`, `Trans`, `Volume`, `Sheen`, `Emissive`), clickable texture thumbnails with zoom lightbox, and one-click **Shaderball** preview in the live WebGPU viewport.
- **Browser VFS & KTX2 Loader** (`Assets` tab + `window.kilnVfs`): Drag/drop or fetch external `.png`, `.jpg`, `.ktx2` (including multi-layer `three.layers` UASTC+Zstd via pure-C3 RFC 8878 decompression and ETC1S/BasisLZ), and `.kiln` modules into raw-byte storage persisted in IndexedDB.
  - Programmatic API: `await window.kilnVfs.put('textures/wall.ktx2', uint8Array)`.
  - Bundle includes `web/samples/cobble_pbr.ktx2` (3-layer UASTC+Zstd) and `web/samples/terracotta_tile.ktx2` (ETC1S/BasisLZ).
- **Local MCP Bridge** (`tools/mcp-bridge.mjs`): Zero-dependency Node.js bridge so a local AI agent can edit code, upload assets, inspect materials/scene info, drive the camera & physics, and capture WebGPU PNG screenshots directly from your open browser tab.

## Local Build & Serve

Requires `c3c` 0.8.7+ and recursive submodules:

```sh
git clone --recursive https://github.com/tonis2/kiln-playground.git
cd kiln-playground
./build.sh
./serve.sh
```

Or serve via the MCP bridge so an agent can connect right away:

```sh
node tools/mcp-bridge.mjs --port 8080 --serve
# Open http://127.0.0.1:8080/?mcp=ws://127.0.0.1:8080/ws
```

## Connecting a Local AI Agent (MCP)

Start the bridge (works with both local dev and the live GitHub Pages site):

```sh
node tools/mcp-bridge.mjs --port 8080
```

Click **MCP: Off** in the playground topbar and connect to `ws://127.0.0.1:8080/ws`, then point your MCP client at:

```json
{ "url": "http://127.0.0.1:8080/mcp" }
```

Available MCP tools: `get_code`, `set_code`, `rebuild`, `get_scene_info`, `put_asset`, `remove_asset`, `set_view`, and `capture_screenshot`.

Pass `--stdio` instead of HTTP MCP if your client spawns stdio servers (`--ws` stays listening on `127.0.0.1:<port>`).

## Deployment

GitHub Actions (`.github/workflows/deploy.yml`) builds `kiln_wasm.wasm` and `viewer.wasm` and publishes `./web` to GitHub Pages.
