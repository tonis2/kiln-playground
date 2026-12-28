// Showcase presets for Kiln Playground (native Y-up, meters).
// Default landing preset: treasure_chest.

export const PRESETS = [
	{
		id: 'treasure_chest',
		name: 'Treasure Chest (Hero PBR + Ruby)',
		source: `# Fantasy Treasure Chest — oak planks, wrought-iron straps, gold lock & ruby
import "std/hardware.kiln"
import "std/masks.kiln"
import "std/materials.kiln"

W = 0.90          # chest width (X)
D = 0.56          # chest depth (Z)
H = 0.44          # body height (Y)
R = D * 0.5       # barrel-lid radius
T = 0.012         # iron strap thickness
band_x = [-0.30, 0.30]
LID_SEGS = 24

material chest_oak {
  p  = planks(scale=8, ratio=9, stagger=0.4, gap=0.012, bevel=0.03, vary=0.25, grain=0)
  wg = wood_grain(ring_scale=14, pore_scale=110, warp=0.5, splits=0.3)
    | cell_uv(p, rot=90, jitter_rot=2.0, jitter_offset=1, jitter_scale=0.15)
  h  = clamp(p.height * 0.75 + wg.height * 0.25 * p.mask, 0, 1)
  col = wg.tone
    | gradient([(0.0, "#2e1d11"), (0.5, "#5e3f24"), (1.0, "#8d6740")])
    | hsl(light=(p.cell_id - 0.5) * 0.10)
  pbr(color=col, rough=0.62 + wg.pores * 0.22, metal=0.0,
      height=h * 0.10, detail=-wg.pores * 0.03,
      ao=height_ao(h, radius=4, strength=1.1),
      tileable=true, uv_scale=(1.4, 1.4))
}

material wrought_iron {
  pits = micro_pitting(scale=70, density=0.4)
  burnish = smoothstep(0.35, 0.8, clamp(curvature, 0, 1)) * smoothstep(0.45, 0.75, ridged(18, 3))
  pbr(color="#262524", rough=0.62 + 0.18 * fbm(22, 3), metal=0.75,
      detail=-pits * 0.02 + hammered(scale=20, depth=0.6) * 0.012)
    | layer(color=metal_f0("iron"), rough=0.32, metal=1.0, mask=burnish * 0.45)
    | smart_rust(amount=0.26, drips_amt=0.3)
}

material old_gold {
  sc = scratches(scale=30, layers=4, length=0.5, width=0.03)
  pbr(color=metal_f0("gold"), rough=0.20 + sc * 0.12 + 0.06 * fbm(18, 3), metal=1.0,
      detail=-sc * 0.01 + hammered(scale=26, depth=0.5) * 0.01)
    | coat(color="#3a2a10", rough=0.85, metal=0.0, mask=clamp(cavity * 0.8 + (1 - ao) * 0.4, 0, 0.8))
}

material ruby = pbr(color="#e64058", rough=0.04, metal=0.0)
  | transmission(factor=0.88, ior=1.77, thickness=0.04, attenuation_color="#9a041a", attenuation_dist=0.022, dispersion=0.28)

body = box(W, H, D, anchor=bottom)
  | bevel(vertical, 0.014, segs=2)
  | mat(chest_oak)
  | collider("box")

lid = cyl(R, W, segs=LID_SEGS, axis=x)
  | bisect(normal=(0, -1, 0), offset=0, cap=true)
  | move(y=H)
  | mat(chest_oak)

_body_straps = [
  box(0.07, H, T, anchor=bottom) | bevel(all, 0.003) | move(x, 0, R + T * 0.5) | sym(z)
  for x in band_x
]
_lid_straps = [
  cyl(R + T, 0.07, segs=LID_SEGS, axis=x)
    | cut(cyl(R, 0.10, segs=LID_SEGS, axis=x))
    | bisect(normal=(0, -1, 0), offset=0, cap=true)
    | move(x=x, y=H)
  for x in band_x
]
_g = 0.075
_corner_guards = box(_g, H, _g, anchor=bottom)
  | move(x=W * 0.5 - _g * 0.5 + T, z=R - _g * 0.5 + T)
  | cut(box(W, H + 0.1, D, anchor=bottom))
  | sym(x)
  | sym(z)
_rivets = [
  rivet(r=0.011, h=0.007, segs=6, rings=2) | rx(90) | move(x, 0.05 + row * 0.12, R + T) | sym(z)
  for x in band_x
  for row in range(4)
]
_guard_rivets = [
  rivet(r=0.010, h=0.006, segs=6, rings=2) | rx(90) | move(W * 0.5 - _g * 0.5 + T * 1.5, y, R + T)
  for y in [0.07, 0.37]
] | merge() | sym(x) | sym(z)
_handles = handle_bar(span=0.22, stand_h=0.055, bar_r=0.013, segs=8, bend_segs=4)
  | rz(-90)
  | rx(90)
  | move(W * 0.5, H * 0.62, 0)
  | sym(x)

ironwork = with smooth(70) | mat(wrought_iron) {
  _body_straps | merge()
  _lid_straps | merge()
  _corner_guards
  _rivets | merge()
  _guard_rivets
  _handles
}

_keyhole = cyl(0.012, 0.1, segs=16, axis=z)
  | add(box(0.010, 0.026, 0.1) | move(y=-0.014))
_lock_plate = box(0.15, 0.17, 0.022)
  | bevel(all, 0.006, segs=2)
  | cut(_keyhole, at=(0, -0.025, 0))
  | move(0, H - 0.02, R + 0.011)
_gem_setting = cyl(0.032, 0.012, segs=16, axis=z)
  | bevel(sharp, 0.003)
  | move(0, H + 0.035, R + 0.028)
_coins = [
  cyl(0.028, 0.007, segs=12, anchor=bottom)
    | ry(i * 37)
    | move(0.62 + (i % 2) * 0.003, i * 0.007, 0.12 - (i % 3) * 0.002)
  for i in range(6)
] | merge()
_gold_loose = merge([
  cyl(0.028, 0.007, segs=12, anchor=bottom) | move(0.66, 0, 0.20),
  cyl(0.028, 0.007, segs=12, anchor=bottom) | move(0.57, 0, 0.21),
])
gold_trim = merge([_lock_plate + _gem_setting, _coins, _gold_loose]) | mat(old_gold)

gem = icosphere(0.026, subdiv=1)
  | scale(1, 1, 0.62)
  | flat()
  | move(0, H + 0.035, R + 0.048)
  | mat(ruby)

sun  = dir_light(color="#fff4e0", intensity=3.2, dir=(-0.5, -0.9, -0.6))
fill = point_light(color="#a6c8ff", intensity=6.5, range=6.5, pos=(-1.2, 1.1, 1.4))
`,
	},
	{
		id: 'physics_contraption',
		name: 'Physics: Ramp, Dominoes & Crates',
		source: `# Interactive Physics Contraption (press "Physics: Play" or "Drop Test"!)
# Static stone ramp & floor stay anchored; the brass ball triggers the domino chain.
import "std/materials.kiln"

material arena_stone {
  b = uneven_bricks(scale=2.2, ratio=2.0, gap=0.05, bevel=0.07, vary=0.25, seed=4)
  g = fbm(6.0, 3, seed=11)
  col = clamp(b.height * 0.65 + g * 0.35, 0, 1)
    | gradient([(0.0, "#2f2c26"), (0.4, "#5f5b52"), (0.8, "#8e887b"), (1.0, "#b4aea0")])
  pbr(color=col, rough=clamp(0.70 + (1.0 - b.height) * 0.22, 0.62, 0.94),
      metal=0.0, height=b.height * 0.09, ao=height_ao(b.height, radius=3, strength=1.0),
      tileable=true, uv_scale=(2.0, 1.0))
}

material crate_oak {
  p  = planks(scale=5.0, ratio=4.0, stagger=0.35, gap=0.02, bevel=0.05, vary=0.22, grain=0, seed=7)
  wg = wood_grain(ring_scale=10, pore_scale=72, warp=0.4, splits=0.12, seed=12)
    | cell_uv(p, rot=90, jitter_rot=2.0, jitter_offset=1, jitter_scale=0.12)
  h  = clamp(p.height * 0.78 + wg.height * 0.22 * p.mask, 0, 1)
  col = wg.tone
    | gradient([(0.0, "#3b2514"), (0.5, "#744d2a"), (1.0, "#a67546")])
    | hsl(light=(p.cell_id - 0.5) * 0.10)
  pbr(color=col, rough=clamp(0.56 + wg.pores * 0.22, 0.48, 0.88), metal=0.0,
      height=h * 0.08, tileable=true, uv_scale=(1.2, 1.2))
}

material brass_ball {
  g = grunge(8.0, seed=11)
  col = g | gradient([(0.0, "#c5a660"), (0.55, "#e0c580"), (1.0, "#f5e0a2")])
  pbr(color=col, rough=clamp(0.16 + g * 0.18, 0.14, 0.38), metal=1.0,
      tileable=true, uv_scale=(1.5, 1.5))
}

material domino_wood {
  g = fbm(12.0, 3, seed=21)
  col = g | gradient([(0.0, "#9b7245"), (0.6, "#c79e6b"), (1.0, "#dfbc8e")])
  pbr(color=col, rough=0.44 + g * 0.14, metal=0.0, tileable=true)
}

material teal_glaze = pbr(color="#1f6c74", rough=0.16, metal=0.04)
  | clearcoat(factor=0.92, rough=0.06)
material ember_orb = pbr(color="#ffcf80", rough=0.12, metal=0.0)
  | emissive("#ff9b42", strength=5.0)

# Static arena slab, launch ramp & backstop
floor_slab = box(6.8, 0.24, 3.0, anchor=bottom)
  | bevel(top_rim, 0.025, segs=1)
  | mat(arena_stone)
  | collider("box")
  | extras(physics="static")

ramp = box(2.3, 0.14, 1.05)
  | bevel(all, 0.015, segs=1)
  | rz(-24)
  | move(-2.05, 0.72, 0.0)
  | mat(arena_stone)
  | collider("box")
  | extras(physics="static")

backstop = box(0.22, 0.85, 2.8, anchor=bottom)
  | bevel(top_rim, 0.02, segs=1)
  | move(3.25, 0.24, 0.0)
  | mat(arena_stone)
  | collider("box")
  | extras(physics="static")

# Heavy brass striker sphere poised at top of the launch ramp
striker = sphere(0.28, segs=24, rings=16)
  | move(-2.65, 1.38, 0.0)
  | mat(brass_ball)
  | collider("sphere")
  | extras(mass=6.0, vx=2.6, restitution=0.35, friction=0.25)

# Domino chain
domino_1 = box(0.09, 0.78, 0.42, anchor=bottom) | bevel(all, 0.01) | move(-0.60, 0.24, 0.0)  | mat(domino_wood) | collider("box") | extras(mass=0.8, restitution=0.22)
domino_2 = box(0.09, 0.78, 0.42, anchor=bottom) | bevel(all, 0.01) | move(-0.14, 0.24, 0.02) | mat(domino_wood) | collider("box") | extras(mass=0.8, restitution=0.22)
domino_3 = box(0.09, 0.78, 0.42, anchor=bottom) | bevel(all, 0.01) | move( 0.32, 0.24, 0.04) | mat(domino_wood) | collider("box") | extras(mass=0.8, restitution=0.22)
domino_4 = box(0.09, 0.78, 0.42, anchor=bottom) | bevel(all, 0.01) | move( 0.78, 0.24, 0.02) | mat(domino_wood) | collider("box") | extras(mass=0.8, restitution=0.22)
domino_5 = box(0.09, 0.78, 0.42, anchor=bottom) | bevel(all, 0.01) | move( 1.24, 0.24, 0.0)  | mat(domino_wood) | collider("box") | extras(mass=0.8, restitution=0.22)

# Stacked oak crates & glazed teal ceramic target spheres
crate_a = box(0.46, 0.46, 0.46, anchor=bottom) | bevel(all, 0.018) | move(1.98, 0.24, -0.26) | mat(crate_oak) | collider("box") | extras(mass=0.9, restitution=0.25)
crate_b = box(0.46, 0.46, 0.46, anchor=bottom) | bevel(all, 0.018) | move(1.98, 0.24,  0.26) | mat(crate_oak) | collider("box") | extras(mass=0.9, restitution=0.25)
crate_c = box(0.44, 0.44, 0.44, anchor=bottom) | bevel(all, 0.018) | move(1.98, 0.70,  0.00) | mat(crate_oak) | collider("box") | extras(mass=0.75, restitution=0.25)

ceramic_1 = sphere(0.22, segs=22, rings=14) | move(1.98, 1.36, 0.0)   | mat(teal_glaze) | collider("sphere") | extras(mass=0.65, restitution=0.52)
ceramic_2 = sphere(0.20, segs=22, rings=14) | move(2.58, 0.44, -0.34) | mat(teal_glaze) | collider("sphere") | extras(mass=0.60, restitution=0.55)
ceramic_3 = sphere(0.20, segs=22, rings=14) | move(2.58, 0.44,  0.34) | mat(teal_glaze) | collider("sphere") | extras(mass=0.60, restitution=0.55)

# Warm glowing beacon post
post = cyl(0.06, 1.15, segs=12, anchor=bottom) | move(-2.85, 0.24, -0.95) | mat(brass_ball)
orb  = sphere(0.11, segs=16, rings=10) | move(-2.85, 1.48, -0.95) | mat(ember_orb)

sun  = dir_light(color="#dce8ff", intensity=3.0, dir=(-0.45, -1.0, -0.5))
lamp = point_light(color="#ffaa55", intensity=15.0, range=9.0, pos=(-2.4, 1.8, -0.7))
`,
	},
	{
		id: 'gear_anim',
		name: 'Animated Clockwork Gears',
		source: `# Animated Brass & Steel Clockwork Gear Mechanism
import "std/anim.kiln"
import "std/materials.kiln"

material steel {
  sc = scratches(scale=26, layers=3, length=0.4, width=0.02)
  pbr(color=metal_f0("iron"), rough=0.26 + sc * 0.16, metal=0.96, detail=-sc * 0.008)
}
material brass = smart_aged_bronze(patina=0.20, wear=0.74, seed=9)
material housing = pbr(color="#2c333d", rough=0.48, metal=0.65)
material jewel = pbr(color="#e64058", rough=0.05, metal=0.0)
  | transmission(factor=0.85, ior=1.77, thickness=0.03, attenuation_color="#9a041a", attenuation_dist=0.02)

def gear(r=0.42, thick=0.10, teeth=12) {
  body = cyl(r, thick, segs=24, axis=z)
  hub  = cyl(r * 0.34, thick * 1.35, segs=16, axis=z)
  tooth_list = [
    box(r * 0.22, r * 0.24, thick * 0.92)
      | move(0, r + r * 0.09, 0)
      | rz(i * (360.0 / teeth))
    for i in range(teeth)
  ] | merge()
  (body + hub + tooth_list) | bevel(sharp, 0.006, segs=1)
}

stand = box(2.2, 0.22, 0.72, anchor=bottom)
  | bevel(top_rim, 0.02, segs=2)
  | mat(housing)
  | collider("box")
  | extras(physics="static")

frame_l = box(0.22, 1.3, 0.36, anchor=bottom) | move(-0.62, 0.22, -0.10) | mat(housing)
frame_r = box(0.22, 1.0, 0.36, anchor=bottom) | move( 0.62, 0.22, -0.10) | mat(housing)

gear_main = gear(r=0.48, thick=0.12, teeth=14)
  | move(-0.28, 0.96, 0.16)
  | mat(brass)
  | anim(spin(axis="z", rpm=10), pivot=center)

gear_drive = gear(r=0.30, thick=0.12, teeth=9)
  | move(0.56, 0.96, 0.16)
  | mat(steel)
  | anim(spin(axis="z", rpm=-20), pivot=center)

bearing_gem = sphere(0.08, segs=16, rings=10)
  | move(-0.28, 0.96, 0.26)
  | mat(jewel)

crown = cyl(0.14, 0.14, segs=12, anchor=bottom)
  | move(-0.28, 1.56, 0.16)
  | mat(brass)
  | anim(anim_pickup_bob(amp=0.06, duration=2.0, spin_duration=6.0), pivot=center)

sun = dir_light(color="#fff4e6", intensity=3.4, dir=(-0.45, -0.85, -0.65))
rim = point_light(color="#7ab8ff", intensity=8.5, range=8.0, pos=(1.8, 1.8, 1.6))
`,
	},
	{
		id: 'diving_helmet',
		name: 'Mark V Diving Helmet (Copper)',
		source: `# Vintage Mark V Brass & Hammered Copper Deep-Sea Diving Helmet
import "std/masks.kiln"
import "std/materials.kiln"

material hammered_copper {
  dimples = hammered(scale=20.0, depth=0.95, seed=11)
  oxide = grunge(scale=7.5, seed=14)
  tone = clamp(dimples * 0.40 + oxide * 0.25 + fbm(10, 3, seed=16) * 0.35, 0, 1)
  col = tone | gradient([(0.0, "#b86442"), (0.45, "#db855d"), (0.82, "#f0a27a"), (1.0, "#fad0b8")])
  crev = clamp((1.0 - contact_ao) * 1.1 + cavity * 0.8, 0, 1) | hist_scan(pos=0.45, contrast=0.8)
  pbr(color=col, rough=clamp(0.17 + (1.0 - dimples) * 0.16 + oxide * 0.20, 0.14, 0.50),
      metal=1.0, height=dimples * 0.08, normal_strength=1.0)
    | layer(color="#306b5d", rough=0.90, metal=0.0, mask=crev * 0.72)
}

material aged_brass = smart_aged_bronze(patina=0.26, wear=0.68, seed=31)
material weathered_oak {
  p  = planks(scale=5.0, ratio=5.0, stagger=0.0, gap=0.015, bevel=0.03, vary=0.18, grain=0, seed=50)
  wg = wood_grain(ring_scale=12, pore_scale=80, warp=0.45, splits=0.15, seed=51)
    | cell_uv(p, rot=90, jitter_rot=2.0, jitter_offset=1, jitter_scale=0.12)
  h  = clamp(p.height * 0.74 + wg.height * 0.26 * p.mask, 0, 1)
  col = wg.tone
    | gradient([(0.0, "#332216"), (0.45, "#674a32"), (1.0, "#9a7a5a")])
    | hsl(light=(p.cell_id - 0.5) * 0.08)
  pbr(color=col, rough=clamp(0.60 + wg.pores * 0.22, 0.54, 0.90), metal=0.0,
      height=h * 0.08, tileable=true, uv_scale=(1.6, 1.6))
}
material ocean_glass = pbr(color="#a9e2ea", rough=0.05, metal=0.0)
  | transmission(factor=0.86, ior=1.52, thickness=0.06, attenuation_color="#0b5566", attenuation_dist=0.14)

def circle_2d(r, n=8) = [(cos(rad(i * 360.0 / n)) * r, sin(rad(i * 360.0 / n)) * r) for i in range(n)]
def saddle_c2(deg) = cos(rad(deg)) * cos(rad(deg))
def corselet_ring(rx, rz, y_bib, arch_h, segs=32) = [
  (cos(rad(i * 360.0 / segs)) * rx, y_bib + arch_h * saddle_c2(i * 360.0 / segs), sin(rad(i * 360.0 / segs)) * rz)
  for i in range(segs)
]
def porthole_bezel_z(r_out, r_in, depth) = lathe([
  (r_in, 0.0), (r_out, 0.0), (r_out, depth * 0.38), (r_out * 0.88, depth * 0.45),
  (r_out * 0.84, depth * 0.92), (r_out * 0.76, depth), (r_in + 0.005, depth),
  (r_in, depth * 0.88), (r_in, 0.0)
], segs=24, axis=z) | smooth(45)
def grille_bar_z(span, bow, r=0.0036, y_off=0.0, segs=8) = sweep(
  circle_2d(r, 6),
  [(-span + 2.0 * span * (i / segs), y_off, bow * (1.0 - pow(-1.0 + 2.0 * (i / segs), 2.0))) for i in range(segs + 1)]
)

PLINTH_H = 0.064
oak_base = box(0.56, PLINTH_H, 0.54, anchor=bottom)
  | bevel(top_rim, 0.024, segs=2)
  | mat(weathered_oak)
  | collider("box")
  | extras(physics="static")

_corselet = loft([
  corselet_ring(0.112, 0.112, 0.210, 0.000, 32),
  corselet_ring(0.138, 0.144, 0.158, 0.022, 32),
  corselet_ring(0.172, 0.180, 0.112, 0.046, 32),
  corselet_ring(0.205, 0.216, 0.064, 0.068, 32),
  corselet_ring(0.174, 0.182, 0.098, 0.048, 32),
  corselet_ring(0.106, 0.108, 0.180, 0.000, 32),
], closed_caps=true) | smooth(55)
_dome = lathe([
  (0.000, 0.208), (0.120, 0.208), (0.126, 0.232), (0.146, 0.285),
  (0.154, 0.340), (0.148, 0.405), (0.122, 0.458), (0.078, 0.490), (0.000, 0.504)
], segs=32, axis=y) | smooth(60)
copper_hull = merge([_corselet, _dome]) | mat(hammered_copper)

_brail = loft([
  corselet_ring(0.176, 0.184, 0.114, 0.046, 32),
  corselet_ring(0.209, 0.220, 0.078, 0.068, 32),
  corselet_ring(0.209, 0.220, 0.068, 0.068, 32),
  corselet_ring(0.176, 0.184, 0.104, 0.046, 32),
], closed_caps=true) | smooth(40)
_bolts = [
  cyl(0.013, 0.016, segs=6) | move(cos(rad(i * 30.0)) * 0.193, 0.093 + 0.058 * saddle_c2(i * 30.0), sin(rad(i * 30.0)) * 0.203)
  for i in range(12)
] | merge()
_collar = lathe([
  (0.110, 0.192), (0.130, 0.192), (0.132, 0.204), (0.125, 0.208),
  (0.131, 0.214), (0.128, 0.224), (0.110, 0.224)
], segs=28, axis=y) | smooth(40)
_bail = sweep(circle_2d(0.009, 8), bezier([(-0.022, 0.500, 0), (-0.028, 0.588, 0), (0.028, 0.588, 0), (0.022, 0.500, 0)], segs=14)) | smooth(45)

_front_metal = merge([
  porthole_bezel_z(0.090, 0.060, 0.050),
  merge([grille_bar_z(0.058, 0.022, 0.0038, off) | rz(deg) for deg in [45, -45] for off in [0.022, -0.022]]) | move(0, 0, 0.044),
]) | move(0.0, 0.342, 0.126)

_side_metal = merge([
  porthole_bezel_z(0.062, 0.043, 0.040),
  merge([grille_bar_z(0.043, 0.016, 0.0032, s * 0.015) | rz(deg) for deg in [0, 90] for s in [1, -1]]) | move(0, 0, 0.036),
])
_brow_metal = porthole_bezel_z(0.056, 0.038, 0.042) | scale(1.16, 0.88, 1.0) | rx(-52) | move(0.0, 0.444, 0.084)

brass_fittings = merge([
  _brail, _bolts, _collar, _bail, _front_metal,
  _side_metal | ry(90) | move(0.132, 0.342, 0.006),
  _side_metal | ry(-90) | move(-0.132, 0.342, 0.006),
  _brow_metal,
]) | mat(aged_brass)

_fg = sphere(0.062, segs=20, rings=14) | scale(1, 1, 0.42) | move(0.0, 0.342, 0.158) | smooth(60)
_sg = sphere(0.044, segs=16, rings=10) | scale(1, 1, 0.40) | move(0, 0, 0.026) | smooth(60)
_bg = sphere(0.040, segs=16, rings=10) | scale(1, 1, 0.38) | move(0, 0, 0.030) | scale(1.16, 0.88, 1.0) | rx(-52) | move(0.0, 0.444, 0.084) | smooth(60)
viewport_glass = merge([
  _fg,
  _sg | ry(90) | move(0.132, 0.342, 0.006),
  _sg | ry(-90) | move(-0.132, 0.342, 0.006),
  _bg,
]) | mat(ocean_glass)

sun  = dir_light(color="#fff0d8", intensity=3.2, dir=(-0.5, -0.85, -0.55))
fill = point_light(color="#7ec7ff", intensity=6.0, range=5.0, pos=(-0.9, 0.7, 0.9))
`,
	},
	{
		id: 'rune_golem',
		name: 'Mossy Rune Golem (SDF Sculpt)',
		source: `# Ancient Mossy Rune Golem — Analytic SDF Sculpting + Glowing Runes
import "std/organic.kiln"
import "std/masks.kiln"
import "std/materials.kiln"

material mossy_stone {
  cr = cracks(scale=2.2, width=0.028, depth=0.65, warp=0.45, oct=2, seed=4)
  rock = fbm(7.0, 3, seed=11)
  col = clamp(rock * 0.55 + cr.height * 0.45, 0, 1)
    | gradient([(0.0, "#2d3330"), (0.4, "#4b544e"), (0.8, "#6a726a"), (1.0, "#838a82")])
  pbr(color=col, rough=clamp(0.68 + (1.0 - rock) * 0.22, 0.62, 0.95), metal=0.0, height=cr.height * 0.45 + rock * 0.15)
    | smart_moss(amount=0.46, scale=7.0, contrast=0.76, seed=11)
}
material plinth_stone {
  b = uneven_bricks(scale=2.4, ratio=2.0, gap=0.05, bevel=0.07, vary=0.25, seed=9)
  g = fbm(6.0, 3, seed=15)
  col = clamp(b.height * 0.65 + g * 0.35, 0, 1)
    | gradient([(0.0, "#2f2c26"), (0.4, "#5f5b52"), (0.8, "#8e887b"), (1.0, "#b4aea0")])
  pbr(color=col, rough=0.76 + (1.0 - b.height) * 0.18, metal=0.0, height=b.height * 0.08, tileable=true)
}
material ancient_bronze = smart_aged_bronze(patina=0.36, wear=0.55, seed=17)
material rune_glow = pbr(color="#155e72", rough=0.14, metal=0.12)
  | emissive("#30f5ff", strength=5.0)

pedestal = cyl(1.16, 0.16, segs=8) | ry(22.5) | bevel(top_rim, 0.03, segs=1) | move(0, 0.08, 0) | mat(plinth_stone)
  | add(cyl(0.92, 0.18, segs=8) | ry(22.5) | bevel(top_rim, 0.03, segs=1) | move(0, 0.21, 0) | mat(plinth_stone))
  | add(cyl(0.76, 0.055, segs=8) | ry(22.5) | bevel(top_rim, 0.01, segs=1) | move(0, 0.3075, 0) | mat(ancient_bronze))
  | ground()
  | collider("convex")
  | extras(physics="static")

_limbs_half = sdf_round_box(0.34, 0.18, 0.48, r=0.05) | move(0.33, 0.09, 0.05)
  | smin(sdf_capsule((0.33, 0.14, -0.01), (0.35, 0.60, -0.02), 0.175), k=0.08)
  | smin(sdf_round_box(0.26, 0.22, 0.24, r=0.06) | move(0.35, 0.60, 0.11), k=0.06)
  | smin(sdf_capsule((0.35, 0.60, -0.02), (0.25, 1.02, -0.02), 0.19), k=0.08)
  | smin(sdf_ellipsoid(0.35, 0.33, 0.33) | move(0.67, 1.78, 0.02), k=0.10)
  | smin(sdf_capsule((0.55, 1.96, -0.02), (0.79, 2.09, -0.06), 0.125), k=0.08)
  | smin(sdf_capsule((0.69, 1.66, 0.02), (0.83, 1.18, -0.02), 0.175), k=0.09)
  | smin(sdf_capsule((0.83, 1.18, -0.02), (0.77, 0.66, 0.22), 0.22), k=0.09)
  | smin(sdf_round_box(0.35, 0.32, 0.38, r=0.08) | move(0.75, 0.54, 0.28), k=0.07)
  | smin(sdf_capsule((0.18, 2.22, 0.10), (0.31, 2.41, -0.02), 0.082), k=0.06)
  | mirror(x)

_golem_sdf = sdf_round_box(0.68, 0.34, 0.46, r=0.10) | move(0, 1.04, -0.02)
  | smin(sdf_ellipsoid(0.56, 0.48, 0.40) | move(0, 1.54, 0.02), k=0.16)
  | smin(sdf_round_box(0.92, 0.56, 0.46, r=0.12) | move(0, 1.58, 0.16), k=0.14)
  | smin(sdf_ellipsoid(0.52, 0.35, 0.38) | move(0, 1.84, -0.10), k=0.14)
  | smin(sdf_round_box(0.46, 0.46, 0.46, r=0.11) | move(0, 2.02, 0.16), k=0.10)
  | smin(sdf_round_box(0.54, 0.14, 0.34, r=0.04) | move(0, 2.16, 0.30), k=0.04)
  | smin(_limbs_half, k=0.11)
  | sdf_displace(amp=0.024, freq=3.4, octaves=2, seed=42, ridged=true)
  | ssub(sdf_box(0.34, 0.34, 0.28) | rot(0, 0, 45) | move(0, 1.54, 0.45), k=0.015)
  | ssub(sdf_box(0.32, 0.11, 0.24) | move(0, 2.03, 0.40), k=0.012)
  | ssub(sdf_plane((0, 1, 0), 0.0), k=0.015)

golem_body = _golem_sdf
  | sdf_mesh(res=42)
  | decimate(target_tris=2400)
  | on(pedestal)
  | mat(mossy_stone)

_by = pedestal.max.y
_chest = box(0.22, 0.22, 0.036) | bevel(all, 0.008) | rz(45) | mat(ancient_bronze)
  | add(box(0.13, 0.13, 0.052) | bevel(all, 0.012) | rz(45) | move(0, 0, 0.018) | mat(rune_glow))
  | move(0, _by + 1.54, 0.33)
_eyes = box(0.082, 0.046, 0.048) | bevel(all, 0.010) | move(0.084, _by + 2.03, 0.30) | mirror(x) | mat(rune_glow)
_crystals = crystal_cluster(scale_s=0.56) | ry(-25) | move(1.25, 0, 0.58) | mat(rune_glow)
rune_core = merge([_chest, _eyes, _crystals])

sun  = dir_light(color="#dceaff", intensity=2.4, dir=(-0.5, -0.85, -0.55))
glow = point_light(color="#30f5ff", intensity=12.0, range=6.5, pos=(0.0, 1.9, 0.8))
`,
	},
	{
		id: 'ktx2_shaderball',
		name: 'External KTX2 Material Shaderball',
		requiresSamples: true,
		source: `# External KTX2 Texture Loader Showcase (Browser VFS -> Pure-C3 Zstd + ETC1S)
# Samples loaded automatically into window.kilnVfs:
#   samples/cobble_pbr.ktx2      (3-layer UASTC+Zstd with three.layers KVD)
#   samples/terracotta_tile.ktx2 (ETC1S / BasisLZ single-layer albedo)
import "std/materials.kiln"

material cobble = load_mat("samples/cobble_pbr.ktx2", tileable=true, uv_scale=(2.0, 2.0))
  | smart_moss(amount=0.22, scale=6.0)
material terracotta = load_mat("samples/terracotta_tile.ktx2", tileable=true, uv_scale=(2.0, 2.0))
material brass = pbr(color="#dec486", rough=0.26, metal=0.96, tileable=true)

# Left: Mossy cobblestone UASTC+Zstd shaderball on bronze plinth
plinth_l = cyl(0.70, 0.16, segs=32, anchor=bottom)
  | bevel(top_rim, 0.024, segs=2)
  | move(-0.88, 0, 0)
  | mat(brass)
  | collider("convex")
  | extras(physics="static")

ball_l = sphere(0.56, segs=36, rings=22)
  | move(-0.88, 0.72, 0)
  | smooth(65)
  | mat(cobble)

# Right: Glazed terracotta ETC1S / BasisLZ shaderball on bronze plinth
plinth_r = cyl(0.70, 0.16, segs=32, anchor=bottom)
  | bevel(top_rim, 0.024, segs=2)
  | move(0.88, 0, 0)
  | mat(brass)
  | collider("convex")
  | extras(physics="static")

ball_r = sphere(0.56, segs=36, rings=22)
  | move(0.88, 0.72, 0)
  | smooth(65)
  | mat(terracotta)

sun  = dir_light(color="#fff4e6", intensity=3.2, dir=(-0.55, -0.82, -0.45))
fill = point_light(color="#8cbaff", intensity=9.5, range=8.0, pos=(1.8, 1.8, 1.6))
`,
	},
];
