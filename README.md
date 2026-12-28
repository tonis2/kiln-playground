# Kiln Playground

Split-screen browser playground for [kiln](https://github.com/tonis2/kiln) and [wgpu.c3l](https://github.com/tonis2/wgpu.c3l): edit `.kiln` code on the left and inspect the baked `.glb` live in a C3 `wasm32` WebGPU viewer on the right (PBR materials, clearcoat, transmission/volume, punctual lights, animations, skinning, collider wireframes, and live rigid-body physics).

## Features

- **512px default PBR bake** (`128` / `256` / `512` / `1024`) with interactive `Fast` bake mode, optional **Single Atlas** packing (`SINGLE_ATLAS` flag to wrap multi-material scenes into one compact shared texture atlas), and persistent UV-space bake caching inside `kiln_wasm.wasm`.
- **Showcase Presets**: Trim-Sheet Treasure Chest (beveled oak planks/staves, riveted iron bands & dispersive crimson ruby), Trim Sheet Crates & Coopered Barrel (`plaza_game`-style `wooden_crate` & 12-stave barrel sharing 2 KTX2 sheets), Physics Contraption (static ramp, pine dominoes, trim-sheet crates & glossy clearcoat spheres), Animated Clockwork Gears, Mark V Diving Helmet (with planked trim-sheet oak plinth), Mossy Rune Golem (SDF sculpt), and External KTX2 Material Shaderball.
- **Material Viewer** (`Materials` tab): Parses every built `.glb` directly in JS to show swatches, metallic/roughness values, extension badges (`Clearcoat`, `Trans`, `Volume`, `Sheen`, `Emissive`), clickable texture thumbnails with zoom lightbox, and one-click **Shaderball** preview in the live WebGPU viewport.
- **Browser VFS & KTX2 Loader** (`Assets` tab + `window.kilnVfs`): Drag/drop or fetch external `.png`, `.jpg`, `.ktx2` (including multi-layer `three.layers` UASTC+Zstd via pure-C3 RFC 8878 decompression and ETC1S/BasisLZ), and `.kiln` modules into raw-byte storage persisted in IndexedDB.
  - Programmatic API: `await window.kilnVfs.put('textures/wall.ktx2', uint8Array)`.
  - Bundle includes `web/samples/cobble_pbr.ktx2` (3-layer UASTC+Zstd), `web/samples/terracotta_tile.ktx2` (ETC1S/BasisLZ), `web/samples/wood_trim.ktx2` (512×512 2-layer wood trim sheet), and `web/samples/iron_trim.ktx2` (512×512 3-layer metal+ORM trim sheet).
- **MCP Relay Server (`server/`)**: Zero-dependency Go binary that serves `./web` and relays multiple isolated browser tabs over `/ws/<token>` and `/mcp/<token>` (plus an optional local single-session `-allow-legacy` mode) so AI agents can edit code, upload assets, inspect materials/scene info, drive the camera & physics, and capture WebGPU PNG screenshots directly from your browser tab.
- **On-Demand WebGPU Rendering**: Renders frames only when the scene, camera, overlays, physics, or animations update, pauses when the tab is hidden, and caps DPR to `1` on software WebGPU adapters.

## Local Build & Serve

Requires `c3c` 0.8.7+ and recursive submodules:

```sh
git clone --recursive https://github.com/tonis2/kiln-playground.git
cd kiln-playground
./build.sh
./serve.sh
```

Or build and serve via the Go MCP relay so every tab auto-connects with a copyable per-tab MCP URL:

```sh
cd server && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ../build/kiln-mcp-server .
../build/kiln-mcp-server -addr 127.0.0.1:8080 -web ../web
# Open http://127.0.0.1:8080/ and copy your private URL from the topbar MCP menu
```

## Connecting an AI Agent (MCP)

### Hosted / Full Relay Mode

When served by `kiln-mcp-server`, the frontend automatically detects `/health` (`relay: true`), opens a per-tab WebSocket session, and displays a copyable `http(s)://<host>/mcp/<token>` URL in the topbar **MCP** menu (for example, `https://www.3d-mcp.com`). Point your MCP client at that URL, or send a `GET` request to it for a plain-text `curl`/JSON-RPC cheat sheet.

### Local Single-Session Bridge Mode

If you're using GitHub Pages or `./serve.sh`, run the Go server in legacy single-session mode locally:

```sh
go run ./server -addr 127.0.0.1:8080 -allow-legacy
```

Click **MCP: Off** in the playground topbar and connect to `ws://127.0.0.1:8080/ws`, then point your MCP client at:

```json
{ "url": "http://127.0.0.1:8080/mcp" }
```

Available MCP tools: `get_code`, `set_code`, `rebuild`, `get_scene_info`, `put_asset`, `remove_asset`, `set_view`, and `capture_screenshot`.

## Deployment

GitHub Actions (`.github/workflows/deploy.yml`) builds `kiln_wasm.wasm` and `viewer.wasm` and publishes `./web` to GitHub Pages.
