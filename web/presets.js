export const PRESETS = [
	{
		id: 'physics_lights',
		name: 'Physics & Lights Showcase',
		source: `# Physics & Lights Showcase (native Y-up, meters)
# Click "Drop Test" in the viewport to drop every collider onto the floor.
import "std/materials.kiln"

material plinth_stone = smart_stone_wall(scale=3.2, moss=0.28, seed=4)
material crate_oak    = smart_oak_planks(base_color="#8e623a", scale=5.0, ratio=4.0, seed=7)
material brass_orb    = smart_aged_bronze(patina=0.18, wear=0.65, seed=11)
material teal_ceramic = pbr(color="#286e73", rough=0.18, metal=0.05)
  | coat(color="#d8f2f5", rough=0.08, metal=0.0, mask=0.65)
material ember_core   = pbr(color="#ffcf80", rough=0.15, metal=0.0)
  | emissive("#ff9b42", strength=4.5)
material lamp_glass   = pbr(color="#ffe4c4", rough=0.05, metal=0.0)
  | transmission(factor=0.82, ior=1.48)

# Static stone pedestal
plinth = box(2.8, 0.36, 2.2, anchor=bottom)
  | bevel(top_rim, 0.03, segs=2)
  | mat(plinth_stone)
  | collider("box")

# Dynamic props with implicit colliders
crate = box(0.62, 0.62, 0.62, anchor=bottom)
  | bevel(all, 0.02, segs=2)
  | move(-0.68, 0.36, 0.15)
  | mat(crate_oak)
  | collider("box")

orb = sphere(0.30)
  | move(0.05, 0.66, -0.22)
  | mat(brass_orb)
  | collider("sphere")

totem = capsule(0.20, 0.52)
  | move(0.76, 0.82, 0.12)
  | mat(teal_ceramic)
  | collider("capsule")

# Glowing crystal lantern + warm point light
lantern_stand = cyl(0.14, 0.18, segs=16, anchor=bottom)
  | move(-0.02, 0.36, 0.58)
  | mat(brass_orb)

lantern_core = sphere(0.09)
  | move(-0.02, 0.62, 0.58)
  | mat(ember_core)

lantern_globe = sphere(0.15)
  | move(-0.02, 0.62, 0.58)
  | mat(lamp_glass)

# Key directional light + warm lantern point light
sun  = dir_light(color="#dce8ff", intensity=3.0, dir=(-0.6, -1.0, -0.45))
lamp = point_light(color="#ff9f50", intensity=12.0, range=8.0, pos=(-0.02, 0.82, 0.58))
`,
	},
	{
		id: 'treasure_chest',
		name: 'Treasure Chest (PBR + Ruby)',
		source: `# Fantasy Treasure Chest — oak planks, iron straps, gold lock & ruby
import "std/hardware.kiln"
import "std/masks.kiln"
import "std/materials.kiln"

W = 0.90
D = 0.56
H = 0.44
R = D * 0.5
T = 0.012
band_x = [-0.30, 0.30]
LID_SEGS = 24

material chest_oak = smart_oak_planks(base_color="#734c2a", scale=6.0, ratio=5.0, wear=0.38, seed=2)
material wrought_iron {
  pbr(color="#282725", rough=0.56 + 0.18 * fbm(20, 3), metal=0.82,
      detail=hammered(scale=22, depth=0.55) * 0.012)
    | smart_rust(amount=0.25, drips_amt=0.25)
}
material old_gold {
  sc = scratches(scale=28, layers=3, length=0.5, width=0.03)
  pbr(color=metal_f0("gold"), rough=0.20 + sc * 0.14, metal=1.0,
      detail=-sc * 0.01)
}
material ruby = pbr(color="#f0b8c0", rough=0.04, metal=0.0)
  | transmission(factor=0.88, ior=1.77, thickness=0.035, attenuation_color="#b50820", attenuation_dist=0.025, dispersion=0.28)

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
_rivets = [
  rivet(r=0.011, h=0.007, segs=6, rings=2) | rx(90) | move(x, 0.06 + row * 0.11, R + T) | sym(z)
  for x in band_x
  for row in range(4)
]

ironwork = with smooth(70) | mat(wrought_iron) {
  _body_straps | merge()
  _lid_straps | merge()
  _rivets | merge()
}

_lock_plate = box(0.15, 0.17, 0.022)
  | bevel(all, 0.006, segs=2)
  | move(0, H - 0.02, R + 0.011)
_gem_setting = cyl(0.032, 0.012, segs=16, axis=z)
  | move(0, H + 0.035, R + 0.028)
lock = (_lock_plate + _gem_setting) | mat(old_gold)

gem = icosphere(0.024, subdiv=1)
  | scale(1, 1, 0.6)
  | flat()
  | move(0, H + 0.035, R + 0.048)
  | mat(ruby)

coins = with mat(old_gold) {
  [cyl(0.028, 0.007, segs=12, anchor=bottom) | move(0.60, i * 0.007, 0.12) for i in range(6)] | merge()
  cyl(0.028, 0.007, segs=12, anchor=bottom) | move(0.65, 0, 0.21)
}

sun  = dir_light(color="#fff4e0", intensity=3.2, dir=(-0.5, -0.9, -0.6))
fill = point_light(color="#a6c8ff", intensity=6.0, range=6.0, pos=(-1.2, 1.1, 1.4))
`,
	},
	{
		id: 'storm_lantern',
		name: 'Storm Lantern (Glass + Light)',
		source: `# Expedition Brass & Enamel Storm Lantern
import "std/materials.kiln"

material enamel {
  mottle = fbm(9.0, 3, seed=101)
  pbr(color="#184a3d", rough=0.22 + mottle * 0.12, metal=0.1)
    | smart_edge_chip(under_color="#cfd4d9", under_rough=0.2, under_metal=1.0, level=0.58)
}
material brass = smart_aged_bronze(patina=0.24, wear=0.62, seed=14)
material flame = pbr(color="#ffdf9a", rough=0.1, metal=0.0)
  | emissive("#ff9c38", strength=6.5)
material glass = pbr(color="#f6efe2", rough=0.06, metal=0.0)
  | transmission(factor=0.86, ior=1.50)

base = cyl(0.18, 0.09, segs=24, anchor=bottom)
  | bevel(top_rim, 0.015, segs=2)
  | mat(enamel)
  | collider("capsule")

collar = cyl(0.135, 0.05, segs=24, anchor=bottom)
  | move(y=0.09)
  | mat(brass)

globe = cyl(0.115, 0.28, segs=24, anchor=bottom)
  | move(y=0.14)
  | smooth(50)
  | mat(glass)

wick = capsule(0.032, 0.075)
  | move(y=0.27)
  | mat(flame)

cap_ring = cyl(0.15, 0.04, segs=24, anchor=bottom)
  | move(y=0.42)
  | mat(brass)

hood = cyl(0.17, 0.09, segs=24, anchor=bottom)
  | bevel(top_rim, 0.03, segs=3)
  | move(y=0.46)
  | mat(enamel)

pillars = [
  cyl(0.012, 0.34, segs=10, anchor=bottom)
    | move(cosd(a) * 0.145, 0.09, sind(a) * 0.145)
  for a in [0, 90, 180, 270]
] | merge() | mat(brass)

sun  = dir_light(color="#9eb4e0", intensity=1.2, dir=(0.6, -1.0, -0.5))
glow = point_light(color="#ffaa55", intensity=14.0, range=7.0, pos=(0.0, 0.28, 0.0))
`,
	},
	{
		id: 'gear_anim',
		name: 'Animated Gear Mechanism',
		source: `# Animated Brass & Steel Gear Mechanism
import "std/anim.kiln"
import "std/materials.kiln"

material steel {
  sc = scratches(scale=26, layers=3, length=0.4, width=0.02)
  pbr(color=metal_f0("iron"), rough=0.28 + sc * 0.16, metal=0.96, detail=-sc * 0.008)
}
material brass = smart_aged_bronze(patina=0.20, wear=0.72, seed=9)
material housing = pbr(color="#2c333d", rough=0.48, metal=0.65)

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

crown = cyl(0.14, 0.14, segs=12, anchor=bottom)
  | move(-0.28, 1.56, 0.16)
  | mat(brass)
  | anim(anim_pickup_bob(amp=0.06, duration=2.0, spin_duration=6.0), pivot=center)

sun = dir_light(color="#fff4e6", intensity=3.4, dir=(-0.45, -0.85, -0.65))
rim = point_light(color="#7ab8ff", intensity=8.0, range=8.0, pos=(1.8, 1.8, 1.6))
`,
	},
	{
		id: 'arched_pavilion',
		name: 'Arched Stone Pavilion',
		source: `# Classical Arched Stone Pavilion
import "std/materials.kiln"

material travertine = smart_stone_wall(scale=2.4, moss=0.30, seed=5)
material marble     = pbr(color="#e2dac8", rough=0.42 + 0.12 * fbm(9.0, 3, seed=3), metal=0.0)
material terracotta = pbr(color="#b6603e", rough=0.72 + 0.12 * fbm(11.0, 3, seed=7), metal=0.0)
material bronze     = smart_aged_bronze(patina=0.35, wear=0.55, seed=11)
material lantern    = pbr(color="#ffd99a", rough=0.12, metal=0.0) | emissive("#ff9d3b", strength=4.2)

def column(h=2.2) {
  with mat(marble) {
    box(0.46, 0.14, 0.46, anchor=bottom) | bevel(top_rim, 0.02, segs=1)
    cyl(0.16, h - 0.30, segs=16, anchor=bottom) | move(y=0.14) | smooth(45)
    cyl(0.22, 0.08, segs=16, anchor=bottom) | move(y=h - 0.16) | smooth(45)
    box(0.48, 0.08, 0.48, anchor=bottom) | move(y=h - 0.08)
  }
}

# Stepped podium
steps = with mat(travertine) {
  box(4.2, 0.18, 4.2, anchor=bottom) | bevel(top_rim, 0.02) | collider("box")
  box(3.5, 0.18, 3.5, anchor=bottom) | move(y=0.18) | bevel(top_rim, 0.02)
}

# Four corner columns
cols = [
  column(2.2) | move(sx * 1.25, 0.36, sz * 1.25)
  for sx in [-1, 1]
  for sz in [-1, 1]
] | merge()

# Entablature & stepped roof
lintel = box(3.15, 0.28, 3.15, anchor=bottom)
  | move(y=2.56)
  | bevel(all, 0.02, segs=1)
  | mat(marble)

roof = box(3.55, 0.20, 3.55, anchor=bottom)
  | move(y=2.84)
  | bevel(top_rim, 0.04, segs=2)
  | mat(terracotta)

dome = sphere(1.22)
  | bisect(normal=(0, -1, 0), offset=0, cap=true)
  | scale(1.0, 0.65, 1.0)
  | move(y=3.02)
  | smooth(55)
  | mat(terracotta)

finial = cyl(0.06, 0.34, segs=12, anchor=bottom)
  | move(y=3.80)
  | mat(bronze)

# Central brazier / hanging glow
brazier = cyl(0.28, 0.55, segs=16, anchor=bottom) | move(y=0.36) | mat(bronze)
flame   = sphere(0.14) | move(y=0.98) | mat(lantern)

sun  = dir_light(color="#ffe8c4", intensity=3.1, dir=(-0.6, -0.85, -0.45))
warm = point_light(color="#ff9944", intensity=15.0, range=9.0, pos=(0.0, 1.25, 0.0))
`,
	},
];
