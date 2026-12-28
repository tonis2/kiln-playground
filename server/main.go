package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	serverName    = "kiln-playground-mcp"
	serverVersion = "1.2.0"
	legacyToken   = "default"
)

const serverInstructions = `Connected to a live Kiln Playground browser tab (native Y-up, meters, front +Z, ground y=0, angles in degrees; raw yaw/pitch on set_view are RADIANS).

Quickstart workflow & best practices:
1. Call get_docs(topic="core") first (or get_docs(topic="topics") for all 17 spec topics, get_docs(std="organic") for std/*.kiln macros, and get_examples() — e.g. id="patrol_cruiser" for hard-surface/vehicles).
2. Iterate geometry fast with set_code(code=..., bake=false, screenshot=true, view="quad") — sub-second rebuilds + 2x2 iso/front/left/back sheet in one PNG.
3. Run inspect_scene(lint=true) to check per-part bounds and floating/intersecting/multi-cluster z_fighting/emissive_saturation issues.
4. Shared procedural materials: pass tileable=true on pbr(..., tileable=true) / preset(..., tileable=true) so Kiln bakes once per scene. Repeated parts: use _proto + instance()/instances() so geometry & textures are shared.
5. Curved surfaces: use surface_hit(target, origin, dir=), against(), or decal_proj() instead of hand-interpolating loft stations. 2D->3D planes: axis=y->(x,z), axis=z->(x,y), axis=x->(z,y).
6. Keep HDR emissive_strength in 1.5..3.5 to avoid ACES hue shift. Punctual point_light/spot_light accents layer onto the default studio lighting rig.
7. Make targeted tweaks with patch_code(old_text=..., new_text=..., rebuild=true, screenshot=true, view="quad") instead of resending the full script.
8. Run final PBR baking with rebuild(bake=true, bake_res=512, fast_bake=true) (optional tex_format="ktx2" for smaller GLBs).
9. Built-in KTX2 samples auto-load when referenced: samples/wood_trim.ktx2, samples/iron_trim.ktx2, samples/cobble_pbr.ktx2, samples/terracotta_tile.ktx2.`

type toolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

type resourceDef struct {
	URI         string `json:"uri"`
	Name        string `json:"name"`
	Description string `json:"description"`
	MimeType    string `json:"mimeType"`
}

var mcpTools = []toolDef{
	{
		Name:        "get_docs",
		Description: "Read Kiln language/API reference docs (17 progressive topics), list/read bundled std/*.kiln macro libraries, or list all topics/samples/examples. Call with topic='core' first when connecting cold.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"topic": map[string]any{"type": "string", "description": "Spec topic: 'core' (default), 'topics' (overview of all topics, std modules, samples & examples), 'modeling', 'booleans', 'sculpt', 'selectors', 'curves', 'geo', 'rig', 'deform', 'materials', 'tex_nodes', 'presets', 'uv', 'trim', 'vfx', 'expressions', 'mcp'."},
				"std":   map[string]any{"type": "string", "description": "Bundled std module name/path (e.g. 'organic', 'materials', 'arch', 'hardware', 'anim', 'masks', 'anatomy', 'characters', 'vfx') or 'list'."},
			},
		},
	},
	{
		Name:        "get_examples",
		Description: "List built-in verified Kiln Playground example scripts or fetch one example's full source code.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"id": map[string]any{"type": "string", "description": "Optional example preset id (omit to list all available examples)."},
			},
		},
	},
	{
		Name:        "get_code",
		Description: "Read the active Kiln script, preset id, dirty state, and bake/export settings from the browser editor.",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
	},
	{
		Name:        "set_code",
		Description: "Write a complete .kiln script into the live browser editor and optionally rebuild/capture a screenshot. Tip: pass bake=false while iterating geometry, then rebuild with bake=true for final PBR textures.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"code":        map[string]any{"type": "string", "description": "Complete .kiln script source."},
				"rebuild":     map[string]any{"type": "boolean", "description": "Rebuild the GLB after updating the editor (default true)."},
				"screenshot":  map[string]any{"type": "boolean", "description": "When true and rebuild succeeds, attach a PNG viewport screenshot to the response."},
				"view":        map[string]any{"type": "string", "enum": []string{"quad", "iso", "front", "back", "left", "right", "top", "bottom"}, "description": "Optional view preset (use 'quad' for a 2x2 iso/front/left/back contact sheet) when screenshot=true."},
				"max_width":   map[string]any{"type": "integer", "description": "Optional max screenshot width in px (256..2048, or 0 for native; default 1024 single / 1280 quad)."},
				"bake":        map[string]any{"type": "boolean", "description": "Optional override for Bake PBR checkbox (false = fast unbaked geometry iteration)."},
				"bake_res":    map[string]any{"type": "integer", "description": "Optional override for bake resolution (128, 256, 512, 1024, 2048)."},
				"fast_bake":   map[string]any{"type": "boolean", "description": "Optional override for Fast bake (8 AO samples)."},
				"atlas":       map[string]any{"type": "boolean", "description": "Pack all materials and parts into one shared UV texture atlas (smaller .glb)."},
				"tex_format":  map[string]any{"type": "string", "enum": []string{"png", "ktx2", "uastc", "etc1s"}, "description": "Embedded GLB texture format (png, ktx2 smart hybrid, uastc, or etc1s)."},
				"ktx_quality": map[string]any{"type": "integer", "description": "KTX2 ETC1S encoding quality in 1..100 (default 75)."},
				"quantize":    map[string]any{"type": "boolean", "description": "Enable KHR_mesh_quantization."},
				"cull_hidden": map[string]any{"type": "boolean", "description": "Cull fully covered internal faces before baking."},
				"merge_all":   map[string]any{"type": "boolean", "description": "Merge non-instanced parts into one mesh."},
				"batch_flat":  map[string]any{"type": "boolean", "description": "Merge matte opaque flat primitives via COLOR_0."},
				"lods":        map[string]any{"type": "integer", "description": "LOD level count (1=LOD0 only, 2..4)."},
				"lod_ratio":   map[string]any{"type": "number", "description": "Per-step LOD triangle retention ratio (0.25..0.85)."},
			},
			"required": []string{"code"},
		},
	},
	{
		Name:        "patch_code",
		Description: "Apply targeted find-and-replace edit(s) to the live browser editor script without resending the whole file, optionally rebuilding and capturing a screenshot. Atomic: if any edit fails to match uniquely, the editor is left unchanged.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"old_text":    map[string]any{"type": "string", "description": "Exact existing text to replace (for a single edit)."},
				"new_text":    map[string]any{"type": "string", "description": "Replacement text (for a single edit)."},
				"replace_all": map[string]any{"type": "boolean", "description": "Replace all occurrences instead of requiring a unique match (default false)."},
				"edits": map[string]any{
					"type":        "array",
					"description": "Optional list of sequential {old_text, new_text, replace_all?} edits.",
					"items": map[string]any{
						"type": "object",
						"properties": map[string]any{
							"old_text":    map[string]any{"type": "string"},
							"new_text":    map[string]any{"type": "string"},
							"replace_all": map[string]any{"type": "boolean"},
						},
						"required": []string{"old_text", "new_text"},
					},
				},
				"rebuild":     map[string]any{"type": "boolean", "description": "Rebuild the GLB after patching (default true)."},
				"screenshot":  map[string]any{"type": "boolean", "description": "When true and rebuild succeeds, attach a PNG viewport screenshot to the response."},
				"view":        map[string]any{"type": "string", "enum": []string{"quad", "iso", "front", "back", "left", "right", "top", "bottom"}, "description": "Optional view preset (use 'quad' for a 2x2 sheet) when screenshot=true."},
				"max_width":   map[string]any{"type": "integer", "description": "Optional max screenshot width in px (256..2048, or 0 for native; default 1024 single / 1280 quad)."},
				"bake":        map[string]any{"type": "boolean"},
				"bake_res":    map[string]any{"type": "integer"},
				"fast_bake":   map[string]any{"type": "boolean"},
				"atlas":       map[string]any{"type": "boolean"},
				"tex_format":  map[string]any{"type": "string", "enum": []string{"png", "ktx2", "uastc", "etc1s"}},
				"ktx_quality": map[string]any{"type": "integer"},
				"quantize":    map[string]any{"type": "boolean"},
				"cull_hidden": map[string]any{"type": "boolean"},
				"merge_all":   map[string]any{"type": "boolean"},
				"batch_flat":  map[string]any{"type": "boolean"},
				"lods":        map[string]any{"type": "integer"},
				"lod_ratio":   map[string]any{"type": "number"},
			},
		},
	},
	{
		Name:        "rebuild",
		Description: "Trigger a GLB rebuild of the current browser editor code, optionally overriding bake/export settings and attaching a screenshot.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"screenshot":  map[string]any{"type": "boolean", "description": "When true and rebuild succeeds, attach a PNG viewport screenshot to the response."},
				"view":        map[string]any{"type": "string", "enum": []string{"quad", "iso", "front", "back", "left", "right", "top", "bottom"}, "description": "Optional view preset (use 'quad' for a 2x2 sheet) when screenshot=true."},
				"max_width":   map[string]any{"type": "integer", "description": "Optional max screenshot width in px (256..2048, or 0 for native; default 1024 single / 1280 quad)."},
				"bake":        map[string]any{"type": "boolean"},
				"bake_res":    map[string]any{"type": "integer"},
				"fast_bake":   map[string]any{"type": "boolean"},
				"atlas":       map[string]any{"type": "boolean", "description": "Pack all materials and parts into one shared UV texture atlas (smaller .glb)."},
				"tex_format":  map[string]any{"type": "string", "enum": []string{"png", "ktx2", "uastc", "etc1s"}, "description": "Embedded GLB texture format (png, ktx2 smart hybrid, uastc, or etc1s)."},
				"ktx_quality": map[string]any{"type": "integer", "description": "KTX2 ETC1S encoding quality in 1..100 (default 75)."},
				"quantize":    map[string]any{"type": "boolean", "description": "Enable KHR_mesh_quantization."},
				"cull_hidden": map[string]any{"type": "boolean", "description": "Cull fully covered internal faces before baking."},
				"merge_all":   map[string]any{"type": "boolean", "description": "Merge non-instanced parts into one mesh."},
				"batch_flat":  map[string]any{"type": "boolean", "description": "Merge matte opaque flat primitives via COLOR_0."},
				"lods":        map[string]any{"type": "integer", "description": "LOD level count (1=LOD0 only, 2..4)."},
				"lod_ratio":   map[string]any{"type": "number", "description": "Per-step LOD triangle retention ratio (0.25..0.85)."},
			},
		},
	},
	{
		Name:        "get_scene_info",
		Description: "Return build stats, world bounds (min/max/size/center), glTF materials, VFS assets, built-in KTX2 sample assets, camera pose, viewport flags, and shading mode.",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
	},
	{
		Name:        "inspect_scene",
		Description: "Evaluate the current editor script (or optional code override) without baking textures to return scene/per-part world bounds (min/max/size/center/pivot), triangle counts, watertightness, UV coverage, grounding, pairwise contacts, and assembly lint diagnostics (floating, intersecting, z_fighting, non_watertight, etc.).",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"code":     map[string]any{"type": "string", "description": "Optional .kiln script override (defaults to active editor contents)."},
				"part":     map[string]any{"type": "string", "description": "Optional part name or group prefix filter."},
				"lint":     map[string]any{"type": "boolean", "description": "Include contacts and lint issues (default true)."},
				"contacts": map[string]any{"type": "string", "enum": []string{"all", "cross-group", "none"}, "description": "Pairwise contact filtering mode (default 'all')."},
			},
		},
	},
	{
		Name:        "put_asset",
		Description: "Upload raw bytes (PNG, JPEG, KTX2, or .kiln module) into the browser VFS and sync to kiln_wasm.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"path":   map[string]any{"type": "string", "description": "Normalized virtual path, e.g. textures/brick.ktx2."},
				"base64": map[string]any{"type": "string", "description": "Base64-encoded raw file bytes."},
			},
			"required": []string{"path", "base64"},
		},
	},
	{
		Name:        "remove_asset",
		Description: "Remove an uploaded file from the browser VFS.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"path": map[string]any{"type": "string"},
			},
			"required": []string{"path"},
		},
	},
	{
		Name:        "set_view",
		Description: "Control the live WebGPU camera (named view presets or explicit radians/target), shading mode, overlay toggles, animation/physics playback, and optionally capture a screenshot.",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"view":         map[string]any{"type": "string", "enum": []string{"quad", "iso", "front", "back", "left", "right", "top", "bottom"}, "description": "Named camera angle auto-framed from the scene bounding box (use 'quad' with screenshot=true for a 2x2 sheet)."},
				"zoom":         map[string]any{"type": "number", "description": "Distance multiplier in 0.2..5.0 (smaller = closer; default 1.0)."},
				"max_width":    map[string]any{"type": "integer", "description": "Optional max screenshot width in px (256..2048, or 0 for native; default 1024 single / 1280 quad)."},
				"yaw":          map[string]any{"type": "number", "description": "Orbit azimuth angle in RADIANS (0 = +Z front, pi/2 = +X right)."},
				"pitch":        map[string]any{"type": "number", "description": "Orbit elevation angle in RADIANS (clamped to -1.45..1.45)."},
				"distance":     map[string]any{"type": "number", "description": "Camera distance from target in meters (0.25..60)."},
				"target":       map[string]any{"type": "array", "items": map[string]any{"type": "number"}, "minItems": 3, "maxItems": 3, "description": "World-space look-at target [x, y, z] in meters."},
				"reset_camera": map[string]any{"type": "boolean", "description": "Reset camera to default auto-fitted pose before applying overrides."},
				"shading_mode": map[string]any{"type": "integer", "description": "0=PBR, 1=Albedo, 2=Normal, 3=Roughness, 4=Metallic, 5=AO."},
				"grid":         map[string]any{"type": "boolean", "description": "Show/hide ground grid."},
				"colliders":    map[string]any{"type": "boolean", "description": "Show/hide physics collider wireframes."},
				"lights":       map[string]any{"type": "boolean", "description": "Show/hide light icons."},
				"wireframe":    map[string]any{"type": "boolean", "description": "Show/hide triangle wireframe overlay."},
				"studio":       map[string]any{"type": "boolean", "description": "Enable/disable studio fill lighting."},
				"anim_play":    map[string]any{"type": "boolean", "description": "Play/pause declarative glTF animations."},
				"physics":      map[string]any{"type": "string", "enum": []string{"play", "pause", "drop_test", "reset"}, "description": "Control rigid-body physics simulation."},
				"screenshot":   map[string]any{"type": "boolean", "description": "When true, capture and attach a PNG viewport frame after applying view changes."},
			},
		},
	},
	{
		Name:        "capture_screenshot",
		Description: "Capture a PNG screenshot of the live WebGPU viewport canvas immediately after rendering a frame (use view='quad' for a single 2x2 iso/front/left/back contact sheet).",
		InputSchema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"view":      map[string]any{"type": "string", "enum": []string{"quad", "iso", "front", "back", "left", "right", "top", "bottom"}, "description": "Optional named camera preset ('quad' renders 2x2 iso/front/left/back) auto-framed from scene bounds before capture."},
				"zoom":      map[string]any{"type": "number", "description": "Optional distance multiplier in 0.2..5.0 when view is set."},
				"max_width": map[string]any{"type": "integer", "description": "Optional max output width in px (256..2048, or 0 for native canvas resolution; default 1024 single / 1280 quad)."},
			},
		},
	},
}

var mcpResources = []resourceDef{
	// 17 progressive Kiln spec topics
	{URI: "kiln://spec/core", Name: "Kiln Spec: core", Description: "Quickstart syntax, coordinates (Y-up, meters), transforms, pipes, parts/groups, imports, lighting", MimeType: "text/plain"},
	{URI: "kiln://spec/modeling", Name: "Kiln Spec: modeling", Description: "Primitives, bevels, lathe, sweep, loft, extrude2d, heightfield, arrays", MimeType: "text/plain"},
	{URI: "kiln://spec/booleans", Name: "Kiln Spec: booleans", Description: "CSG ops (add/+, cut/-, intersect, bisect) and arch/hardware macros", MimeType: "text/plain"},
	{URI: "kiln://spec/sculpt", Name: "Kiln Spec: sculpt", Description: "Analytic SDF primitives, smin/ssub, displace, sdf_mesh, remesh, decimate", MimeType: "text/plain"},
	{URI: "kiln://spec/selectors", Name: "Kiln Spec: selectors", Description: "Face/edge/vertex selectors (all, sharp, top, bottom, top_rim, by_tag, normal filters)", MimeType: "text/plain"},
	{URI: "kiln://spec/curves", Name: "Kiln Spec: curves", Description: "2D/3D splines, bezier, arc2d, offset2d, curve sampling, tubes", MimeType: "text/plain"},
	{URI: "kiln://spec/geo", Name: "Kiln Spec: geo", Description: "Geometry pipes: scatter_surface, sample_curve, filter_points, jitter, place instancing", MimeType: "text/plain"},
	{URI: "kiln://spec/rig", Name: "Kiln Spec: rig", Description: "Skeleton bones, joints, IK/skinning, weights, character rigging", MimeType: "text/plain"},
	{URI: "kiln://spec/deform", Name: "Kiln Spec: deform", Description: "Bend, twist, taper, bulge, noise, lattice/FFD deformations", MimeType: "text/plain"},
	{URI: "kiln://spec/materials", Name: "Kiln Spec: materials", Description: "Procedural PBR materials, layers/coats, clearcoat, sheen, transmission, emissive, load_mat", MimeType: "text/plain"},
	{URI: "kiln://spec/tex_nodes", Name: "Kiln Spec: tex_nodes", Description: "Texture node graphs: noises, wood_grain, uneven_bricks, cell_uv, filters, height_ao", MimeType: "text/plain"},
	{URI: "kiln://spec/presets", Name: "Kiln Spec: presets", Description: "Built-in material presets via preset()", MimeType: "text/plain"},
	{URI: "kiln://spec/uv", Name: "Kiln Spec: uv", Description: "UV projection modes, unwrapping, weighting, transforms, jitter", MimeType: "text/plain"},
	{URI: "kiln://spec/trim", Name: "Kiln Spec: trim", Description: "Trim sheets (trim_sheet, strip, trim) and vertex colors", MimeType: "text/plain"},
	{URI: "kiln://spec/vfx", Name: "Kiln Spec: vfx", Description: "Declarative animations (anim, spin, clip), VFX helpers, flipbooks", MimeType: "text/plain"},
	{URI: "kiln://spec/expressions", Name: "Kiln Spec: expressions", Description: "Expressions, math, lists, comprehensions, def macros, conditionals", MimeType: "text/plain"},
	{URI: "kiln://spec/mcp", Name: "Kiln Spec: mcp", Description: "CLI/MCP concepts, lint codes, colliders, glTF export options", MimeType: "text/plain"},
	// 9 embedded std/*.kiln libraries
	{URI: "kiln://std/anatomy.kiln", Name: "std/anatomy.kiln", Description: "Organic humanoid/creature base anatomy builders", MimeType: "text/plain"},
	{URI: "kiln://std/anim.kiln", Name: "std/anim.kiln", Description: "Animation presets (spin, bob, pendulum, windmill, door_swing, breathe, beacon_glow, water_scroll)", MimeType: "text/plain"},
	{URI: "kiln://std/arch.kiln", Name: "std/arch.kiln", Description: "Architectural helpers (arc_wall, arc_roof, place_on_arc, cobble_path, fence_along, beams)", MimeType: "text/plain"},
	{URI: "kiln://std/characters.kiln", Name: "std/characters.kiln", Description: "Character builders and painted skin/cloth/leather/hair/eye materials", MimeType: "text/plain"},
	{URI: "kiln://std/hardware.kiln", Name: "std/hardware.kiln", Description: "Mechanical/prop hardware (bolts, handle_bar, flanges, brackets, rivets)", MimeType: "text/plain"},
	{URI: "kiln://std/masks.kiln", Name: "std/masks.kiln", Description: "Weathering mask helpers (mask_edge_wear, mask_dirt, mask_dust, mask_rust, mask_ground, mask_drips)", MimeType: "text/plain"},
	{URI: "kiln://std/materials.kiln", Name: "std/materials.kiln", Description: "Smart PBR materials (smart_moss, smart_rust, smart_edge_chip, smart_grime, smart_stone_wall, smart_aged_bronze, smart_oak_planks, smart_woven_cloth)", MimeType: "text/plain"},
	{URI: "kiln://std/organic.kiln", Name: "std/organic.kiln", Description: "Organic assets (rock_boulder, rock_crag, mushroom, tree_trunk, canopy_cluster, crystal_cluster, ivy_vine, moss_scatter)", MimeType: "text/plain"},
	{URI: "kiln://std/vfx.kiln", Name: "std/vfx.kiln", Description: "VFX geometry and emissive/particle material helpers", MimeType: "text/plain"},
	// 8 playground preset examples
	{URI: "kiln://examples/treasure_chest", Name: "Example: Treasure Chest", Description: "Trim-sheet oak planks, riveted iron bands, gold lock & ruby", MimeType: "text/plain"},
	{URI: "kiln://examples/trim_sheet_props", Name: "Example: Trim Sheet Props", Description: "Slatted crates & coopered barrel sharing 2 KTX2 trim sheets", MimeType: "text/plain"},
	{URI: "kiln://examples/physics_contraption", Name: "Example: Physics Contraption", Description: "Ramp, dominoes & trim-sheet crates with colliders and rigid-body extras", MimeType: "text/plain"},
	{URI: "kiln://examples/gear_anim", Name: "Example: Clockwork Gears", Description: "Animated brass & steel clockwork gear mechanism", MimeType: "text/plain"},
	{URI: "kiln://examples/diving_helmet", Name: "Example: Mark V Diving Helmet", Description: "Hammered copper & aged brass helmet with refractive glass on oak plinth", MimeType: "text/plain"},
	{URI: "kiln://examples/rune_golem", Name: "Example: Mossy Rune Golem", Description: "Analytic SDF sculpt with mossy stone, bronze trim & glowing runes", MimeType: "text/plain"},
	{URI: "kiln://examples/ktx2_shaderball", Name: "Example: KTX2 Material Shaderball", Description: "External KTX2 UASTC+Zstd and ETC1S shaderballs via load_mat", MimeType: "text/plain"},
	{URI: "kiln://examples/patrol_cruiser", Name: "Example: Police Interceptor Cruiser", Description: "Black & white police interceptor sedan using loft, extrude2d, tube, surface_hit, tileable materials & instanced wheels", MimeType: "text/plain"},
}

var knownTools = func() map[string]bool {
	m := make(map[string]bool, len(mcpTools))
	for _, t := range mcpTools {
		m[t.Name] = true
	}
	return m
}()

var knownResources = func() map[string]bool {
	m := make(map[string]bool, len(mcpResources))
	for _, r := range mcpResources {
		m[r.URI] = true
	}
	return m
}()

var mimeTypes = map[string]string{
	".html": "text/html; charset=utf-8",
	".js":   "application/javascript; charset=utf-8",
	".mjs":  "application/javascript; charset=utf-8",
	".css":  "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".wasm": "application/wasm",
	".ktx2": "application/octet-stream",
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".svg":  "image/svg+xml",
	".kiln": "text/plain; charset=utf-8",
}

var errTooManySessions = errors.New("maximum active sessions reached")

func validToken(tok string) bool {
	if len(tok) < 12 || len(tok) > 64 {
		return false
	}
	for i := 0; i < len(tok); i++ {
		c := tok[i]
		ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_'
		if !ok {
			return false
		}
	}
	return true
}

type browserResult struct {
	ok     bool
	result json.RawMessage
	errMsg string
}

type browserInbound struct {
	Type   string          `json:"type"`
	ID     *int64          `json:"id"`
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  string          `json:"error"`
}

type browserOutbound struct {
	Type   string          `json:"type"`
	ID     int64           `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

type session struct {
	token     string
	ws        *wsConn
	callSeq   atomic.Int64
	pendingMu sync.Mutex
	pending   map[int64]chan browserResult
	lastSeen  atomic.Int64
}

func newSession(token string, ws *wsConn) *session {
	s := &session{
		token:   token,
		ws:      ws,
		pending: make(map[int64]chan browserResult),
	}
	s.lastSeen.Store(time.Now().UnixNano())
	return s
}

func (s *session) touch() {
	s.lastSeen.Store(time.Now().UnixNano())
}

func (s *session) failAll(reason string) {
	s.pendingMu.Lock()
	defer s.pendingMu.Unlock()
	for id, ch := range s.pending {
		select {
		case ch <- browserResult{ok: false, errMsg: reason}:
		default:
		}
		delete(s.pending, id)
	}
}

func (s *session) handleMessage(data []byte) {
	s.touch()
	var msg browserInbound
	if err := json.Unmarshal(data, &msg); err != nil {
		return
	}
	if msg.Type != "result" || msg.ID == nil {
		return
	}
	s.pendingMu.Lock()
	ch, ok := s.pending[*msg.ID]
	if ok {
		delete(s.pending, *msg.ID)
	}
	s.pendingMu.Unlock()
	if !ok {
		return
	}
	res := browserResult{ok: msg.OK, result: msg.Result, errMsg: msg.Error}
	if !res.ok && res.errMsg == "" {
		res.errMsg = "Browser call failed"
	}
	select {
	case ch <- res:
	default:
	}
}

func (s *session) call(ctx context.Context, method string, params json.RawMessage, timeout time.Duration) (json.RawMessage, error) {
	id := s.callSeq.Add(1)
	if len(params) == 0 {
		params = json.RawMessage(`{}`)
	}
	payload, err := json.Marshal(browserOutbound{
		Type:   "call",
		ID:     id,
		Method: method,
		Params: params,
	})
	if err != nil {
		return nil, err
	}

	respCh := make(chan browserResult, 1)
	s.pendingMu.Lock()
	s.pending[id] = respCh
	s.pendingMu.Unlock()

	cleanup := func() {
		s.pendingMu.Lock()
		delete(s.pending, id)
		s.pendingMu.Unlock()
	}

	if err := s.ws.WriteText(payload); err != nil {
		cleanup()
		return nil, fmt.Errorf("browser write failed: %w", err)
	}
	s.touch()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case res := <-respCh:
		if !res.ok {
			return nil, errors.New(res.errMsg)
		}
		return res.result, nil
	case <-timer.C:
		cleanup()
		return nil, fmt.Errorf("timed out waiting for browser response to '%s'", method)
	case <-ctx.Done():
		cleanup()
		return nil, ctx.Err()
	}
}

type hub struct {
	mu          sync.Mutex
	maxSessions int
	sessions    map[string]*session
}

func newHub(maxSessions int) *hub {
	if maxSessions <= 0 {
		maxSessions = 512
	}
	return &hub{
		maxSessions: maxSessions,
		sessions:    make(map[string]*session),
	}
}

func (h *hub) Register(token string, ws *wsConn) (*session, error) {
	sess := newSession(token, ws)
	h.mu.Lock()
	old, exists := h.sessions[token]
	if !exists && len(h.sessions) >= h.maxSessions {
		h.mu.Unlock()
		return nil, errTooManySessions
	}
	h.sessions[token] = sess
	h.mu.Unlock()

	if old != nil {
		old.failAll("Browser connection replaced")
		_ = old.ws.Close()
	}
	return sess, nil
}

func (h *hub) Unregister(token string, sess *session) {
	h.mu.Lock()
	if h.sessions[token] == sess {
		delete(h.sessions, token)
	}
	h.mu.Unlock()
	sess.failAll("Browser tab disconnected")
}

func (h *hub) HasSession(token string) bool {
	h.mu.Lock()
	_, ok := h.sessions[token]
	h.mu.Unlock()
	return ok
}

func (h *hub) Count() int {
	h.mu.Lock()
	n := len(h.sessions)
	h.mu.Unlock()
	return n
}

func (h *hub) CloseAll() {
	h.mu.Lock()
	all := make([]*session, 0, len(h.sessions))
	for tok, sess := range h.sessions {
		all = append(all, sess)
		delete(h.sessions, tok)
	}
	h.mu.Unlock()
	for _, sess := range all {
		sess.failAll("Server shutting down")
		_ = sess.ws.Close()
	}
}

func (h *hub) Call(ctx context.Context, token, method string, params json.RawMessage, timeout time.Duration) (json.RawMessage, error) {
	h.mu.Lock()
	sess := h.sessions[token]
	h.mu.Unlock()
	if sess == nil {
		return nil, errors.New("No browser tab connected for this session. Keep the Kiln Playground tab open with MCP Live.")
	}
	return sess.call(ctx, method, params, timeout)
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type relayServer struct {
	hub         *hub
	webDir      string
	allowLegacy bool
}

func setCORS(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
	h.Set("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version")
	h.Set("Access-Control-Expose-Headers", "Mcp-Session-Id")
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func isNullOrEmptyID(id json.RawMessage) bool {
	trimmed := bytes.TrimSpace(id)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null"))
}

func (s *relayServer) handleRPCMessage(ctx context.Context, token string, req rpcRequest) *rpcResponse {
	if isNullOrEmptyID(req.ID) || strings.HasPrefix(req.Method, "notifications/") {
		return nil
	}

	switch req.Method {
	case "initialize":
		var initParams struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &initParams)
		proto := "2025-03-26"
		if initParams.ProtocolVersion == "2025-06-18" {
			proto = "2025-06-18"
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"protocolVersion": proto,
				"capabilities": map[string]any{
					"tools":     map[string]any{},
					"resources": map[string]any{},
				},
				"serverInfo": map[string]string{
					"name":    serverName,
					"version": serverVersion,
				},
				"instructions": serverInstructions,
			},
		}

	case "ping":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{},
		}

	case "resources/list":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"resources": mcpResources},
		}

	case "resources/read":
		var readParams struct {
			URI string `json:"uri"`
		}
		if err := json.Unmarshal(req.Params, &readParams); err != nil || readParams.URI == "" {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: "Invalid params: uri is required"},
			}
		}
		if !knownResources[readParams.URI] {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: "Unknown resource URI: " + readParams.URI},
			}
		}
		var method string
		var argsBytes []byte
		var field string
		switch {
		case strings.HasPrefix(readParams.URI, "kiln://spec/"):
			topic := strings.TrimPrefix(readParams.URI, "kiln://spec/")
			method = "get_docs"
			argsBytes, _ = json.Marshal(map[string]string{"topic": topic})
			field = "text"
		case strings.HasPrefix(readParams.URI, "kiln://std/"):
			modPath := "std/" + strings.TrimPrefix(readParams.URI, "kiln://std/")
			method = "get_docs"
			argsBytes, _ = json.Marshal(map[string]string{"std": modPath})
			field = "source"
		case strings.HasPrefix(readParams.URI, "kiln://examples/"):
			id := strings.TrimPrefix(readParams.URI, "kiln://examples/")
			method = "get_examples"
			argsBytes, _ = json.Marshal(map[string]string{"id": id})
			field = "code"
		default:
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: "Unknown resource URI: " + readParams.URI},
			}
		}
		rawRes, err := s.hub.Call(ctx, token, method, argsBytes, 30*time.Second)
		if err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32000, Message: err.Error()},
			}
		}
		var obj map[string]any
		if err := json.Unmarshal(rawRes, &obj); err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32000, Message: "Invalid browser response for resource"},
			}
		}
		if okVal, hasOK := obj["ok"].(bool); hasOK && !okVal {
			msg, _ := obj["error"].(string)
			if msg == "" {
				msg = "Failed to load resource"
			}
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32000, Message: msg},
			}
		}
		text, _ := obj[field].(string)
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result: map[string]any{
				"contents": []map[string]any{
					{
						"uri":      readParams.URI,
						"mimeType": "text/plain",
						"text":     text,
					},
				},
			},
		}

	case "tools/list":
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  map[string]any{"tools": mcpTools},
		}

	case "tools/call":
		var callParams struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &callParams); err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Error:   &rpcError{Code: -32602, Message: "Invalid params"},
			}
		}
		if !knownTools[callParams.Name] {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"isError": true,
					"content": []map[string]any{
						{"type": "text", "text": fmt.Sprintf("Unknown tool: %s", callParams.Name)},
					},
				},
			}
		}
		timeout := 30 * time.Second
		switch callParams.Name {
		case "set_code", "patch_code", "rebuild":
			timeout = 90 * time.Second
		case "inspect_scene":
			timeout = 45 * time.Second
		}
		rawRes, err := s.hub.Call(ctx, token, callParams.Name, callParams.Arguments, timeout)
		if err != nil {
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"isError": true,
					"content": []map[string]any{
						{"type": "text", "text": err.Error()},
					},
				},
			}
		}

		if callParams.Name == "capture_screenshot" {
			var shot struct {
				PNGBase64 string `json:"pngBase64"`
				Width     any    `json:"width"`
				Height    any    `json:"height"`
				Mode      string `json:"mode"`
			}
			if err := json.Unmarshal(rawRes, &shot); err != nil || shot.PNGBase64 == "" {
				return &rpcResponse{
					JSONRPC: "2.0",
					ID:      req.ID,
					Result: map[string]any{
						"isError": true,
						"content": []map[string]any{
							{"type": "text", "text": "Browser did not return PNG image data"},
						},
					},
				}
			}
			wVal := any("?")
			if shot.Width != nil {
				wVal = shot.Width
			}
			hVal := any("?")
			if shot.Height != nil {
				hVal = shot.Height
			}
			mode := shot.Mode
			if mode == "" {
				mode = "webgpu"
			}
			return &rpcResponse{
				JSONRPC: "2.0",
				ID:      req.ID,
				Result: map[string]any{
					"content": []map[string]any{
						{
							"type":     "image",
							"mimeType": "image/png",
							"data":     shot.PNGBase64,
						},
						{
							"type": "text",
							"text": fmt.Sprintf("Captured %vx%v (%s) viewport frame.", wVal, hVal, mode),
						},
					},
				},
			}
		}

		isErr := false
		var content []map[string]any
		var obj map[string]any
		if err := json.Unmarshal(rawRes, &obj); err == nil && obj != nil {
			if okVal, hasOK := obj["ok"].(bool); hasOK && !okVal {
				isErr = true
			}
			if callParams.Name == "get_docs" && !isErr {
				if docText, ok := obj["text"].(string); ok {
					content = []map[string]any{{"type": "text", "text": docText}}
				} else if srcText, ok := obj["source"].(string); ok {
					content = []map[string]any{{"type": "text", "text": srcText}}
				}
			} else if callParams.Name == "get_examples" && !isErr {
				if codeText, ok := obj["code"].(string); ok {
					exName, _ := obj["name"].(string)
					exID, _ := obj["id"].(string)
					header := fmt.Sprintf("# Example: %s (%s)\n", exName, exID)
					content = []map[string]any{{"type": "text", "text": header + codeText}}
				}
			}
			if content == nil {
				if shotObj, ok := obj["screenshot"].(map[string]any); ok {
					if b64, ok := shotObj["pngBase64"].(string); ok && b64 != "" {
						content = append(content, map[string]any{
							"type":     "image",
							"mimeType": "image/png",
							"data":     b64,
						})
						delete(obj, "screenshot")
					}
				}
				encoded, err := json.MarshalIndent(obj, "", "  ")
				text := string(rawRes)
				if err == nil {
					text = string(encoded)
				}
				content = append(content, map[string]any{"type": "text", "text": text})
			}
		} else {
			var pretty bytes.Buffer
			text := string(rawRes)
			if len(bytes.TrimSpace(rawRes)) == 0 {
				text = "null"
			} else if err := json.Indent(&pretty, rawRes, "", "  "); err == nil {
				text = pretty.String()
			}
			content = []map[string]any{{"type": "text", "text": text}}
		}

		res := map[string]any{"content": content}
		if isErr {
			res["isError"] = true
		}
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  res,
		}

	default:
		return &rpcResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &rpcError{Code: -32601, Message: "Method not found: " + req.Method},
		}
	}
}

func (s *relayServer) handleWS(w http.ResponseWriter, r *http.Request, token string) {
	ws, err := upgradeWebSocket(w, r)
	if err != nil {
		return
	}
	sess, err := s.hub.Register(token, ws)
	if err != nil {
		_ = ws.Close()
		log.Printf("ws rejected: %v", err)
		return
	}
	defer s.hub.Unregister(token, sess)

	ws.StartPingLoop(wsPingInterval)
	_ = ws.ReadLoop(sess.handleMessage)
}

func (s *relayServer) handleMCPPost(w http.ResponseWriter, r *http.Request, token string) {
	w.Header().Set("Mcp-Session-Id", token)

	r.Body = http.MaxBytesReader(w, r.Body, maxWSMessageBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			http.Error(w, "Request body too large", http.StatusRequestEntityTooLarge)
			return
		}
		writeJSON(w, http.StatusBadRequest, rpcResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &rpcError{Code: -32700, Message: "Failed to read request body"},
		})
		return
	}

	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		writeJSON(w, http.StatusBadRequest, rpcResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &rpcError{Code: -32700, Message: "Parse error"},
		})
		return
	}

	if trimmed[0] == '[' {
		var batch []rpcRequest
		if err := json.Unmarshal(trimmed, &batch); err != nil {
			writeJSON(w, http.StatusBadRequest, rpcResponse{
				JSONRPC: "2.0",
				ID:      json.RawMessage("null"),
				Error:   &rpcError{Code: -32700, Message: "Parse error"},
			})
			return
		}
		responses := make([]*rpcResponse, 0, len(batch))
		for _, req := range batch {
			if resp := s.handleRPCMessage(r.Context(), token, req); resp != nil {
				responses = append(responses, resp)
			}
		}
		if len(responses) == 0 {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		writeJSON(w, http.StatusOK, responses)
		return
	}

	var req rpcRequest
	if err := json.Unmarshal(trimmed, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, rpcResponse{
			JSONRPC: "2.0",
			ID:      json.RawMessage("null"),
			Error:   &rpcError{Code: -32700, Message: "Parse error"},
		})
		return
	}
	resp := s.handleRPCMessage(r.Context(), token, req)
	if resp == nil {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func requestScheme(r *http.Request) string {
	if proto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")); proto != "" {
		if i := strings.IndexByte(proto, ','); i >= 0 {
			proto = strings.TrimSpace(proto[:i])
		}
		if proto == "https" || proto == "http" {
			return proto
		}
	}
	if r.TLS != nil {
		return "https"
	}
	return "http"
}

func (s *relayServer) handleMCPGet(w http.ResponseWriter, r *http.Request, token string) {
	accept := strings.ToLower(r.Header.Get("Accept"))
	if strings.Contains(accept, "text/event-stream") {
		w.Header().Set("Allow", "POST, DELETE, OPTIONS")
		http.Error(w, "SSE stream not supported; use POST for MCP Streamable HTTP", http.StatusMethodNotAllowed)
		return
	}

	status := "waiting for browser tab"
	if s.hub.HasSession(token) {
		status = "connected"
	}
	postURL := fmt.Sprintf("%s://%s%s", requestScheme(r), r.Host, r.URL.Path)

	var b strings.Builder
	fmt.Fprintf(&b, "Kiln Playground MCP Endpoint\n")
	fmt.Fprintf(&b, "Status: %s\n", status)
	fmt.Fprintf(&b, "POST URL: %s\n", postURL)
	fmt.Fprintf(&b, "Protocol: MCP Streamable HTTP (JSON-RPC 2.0 over POST)\n\n")
	fmt.Fprintf(&b, "Available tools:\n")
	for _, t := range mcpTools {
		fmt.Fprintf(&b, "- %s: %s\n", t.Name, t.Description)
	}
	fmt.Fprintf(&b, "\nQuick curl example (list tools):\n")
	fmt.Fprintf(&b, "curl -sS -X POST %q \\\n", postURL)
	fmt.Fprintf(&b, "  -H 'Content-Type: application/json' \\\n")
	fmt.Fprintf(&b, "  -d '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\",\"params\":{}}'\n")
	fmt.Fprintf(&b, "\nQuick curl example (read Kiln quickstart docs):\n")
	fmt.Fprintf(&b, "curl -sS -X POST %q \\\n", postURL)
	fmt.Fprintf(&b, "  -H 'Content-Type: application/json' \\\n")
	fmt.Fprintf(&b, "  -d '{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"get_docs\",\"arguments\":{\"topic\":\"core\"}}}'\n")
	fmt.Fprintf(&b, "\nQuick curl example (read current code):\n")
	fmt.Fprintf(&b, "curl -sS -X POST %q \\\n", postURL)
	fmt.Fprintf(&b, "  -H 'Content-Type: application/json' \\\n")
	fmt.Fprintf(&b, "  -d '{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"get_code\",\"arguments\":{}}}'\n")

	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, b.String())
}

func (s *relayServer) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	rawPath := r.URL.Path
	for _, seg := range strings.Split(rawPath, "/") {
		if seg == ".." {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
	}
	if strings.Contains(r.URL.RawPath, "..") || strings.Contains(strings.ToLower(r.URL.RawPath), "%2e%2e") {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	cleaned := path.Clean("/" + rawPath)
	if cleaned == "/" {
		cleaned = "/index.html"
	}
	rel := strings.TrimPrefix(cleaned, "/")
	target := filepath.Join(s.webDir, filepath.FromSlash(rel))
	if target != s.webDir && !strings.HasPrefix(target, s.webDir+string(filepath.Separator)) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	info, err := os.Stat(target)
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(target)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()

	ext := strings.ToLower(filepath.Ext(target))
	ct := mimeTypes[ext]
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func (s *relayServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	setCORS(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	p := r.URL.Path

	if p == "/health" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"relay":    true,
			"sessions": s.hub.Count(),
		})
		return
	}

	if s.allowLegacy && p == "/ws" {
		s.handleWS(w, r, legacyToken)
		return
	}
	if strings.HasPrefix(p, "/ws/") {
		tok := strings.TrimPrefix(p, "/ws/")
		if !validToken(tok) {
			http.Error(w, "Invalid session token", http.StatusBadRequest)
			return
		}
		s.handleWS(w, r, tok)
		return
	}

	if s.allowLegacy && p == "/mcp" {
		switch r.Method {
		case http.MethodPost:
			s.handleMCPPost(w, r, legacyToken)
		case http.MethodGet:
			s.handleMCPGet(w, r, legacyToken)
		case http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			w.Header().Set("Allow", "GET, POST, DELETE, OPTIONS")
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		}
		return
	}
	if strings.HasPrefix(p, "/mcp/") {
		tok := strings.TrimPrefix(p, "/mcp/")
		if !validToken(tok) {
			http.Error(w, "Invalid session token", http.StatusBadRequest)
			return
		}
		switch r.Method {
		case http.MethodPost:
			s.handleMCPPost(w, r, tok)
		case http.MethodGet:
			s.handleMCPGet(w, r, tok)
		case http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			w.Header().Set("Allow", "GET, POST, DELETE, OPTIONS")
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		}
		return
	}

	if s.webDir != "" {
		s.handleStatic(w, r)
		return
	}

	http.NotFound(w, r)
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func main() {
	addr := flag.String("addr", envOrDefault("KILN_MCP_ADDR", "127.0.0.1:8080"), "listen address")
	webDir := flag.String("web", envOrDefault("KILN_MCP_WEB", ""), "optional directory of static web files to serve")
	allowLegacy := flag.Bool("allow-legacy", false, "allow unauthenticated /ws and /mcp mapped to the default session")
	maxSessions := flag.Int("max-sessions", 512, "maximum concurrent WebSocket browser sessions")
	flag.Parse()

	var absWeb string
	if *webDir != "" {
		var err error
		absWeb, err = filepath.Abs(*webDir)
		if err != nil {
			log.Fatalf("invalid -web directory: %v", err)
		}
	}

	h := newHub(*maxSessions)
	relay := &relayServer{
		hub:         h,
		webDir:      absWeb,
		allowLegacy: *allowLegacy,
	}

	srv := &http.Server{
		Addr:              *addr,
		Handler:           relay,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigCh
		log.Printf("shutting down...")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		h.CloseAll()
		_ = srv.Shutdown(ctx)
	}()

	log.Printf("kiln-mcp-server listening on http://%s (web=%q, allow-legacy=%v, max-sessions=%d)",
		*addr, absWeb, *allowLegacy, *maxSessions)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("server error: %v", err)
	}
}
