// Showcase presets for Kiln Playground (native Y-up, meters).
// Default landing preset: treasure_chest (built with Kiln trim sheets).

export const PRESETS = [
	{
		id: 'treasure_chest',
		name: 'Treasure Chest (Trim Sheet + Ruby)',
		requiresSamples: true,
		source: `# Fantasy Treasure Chest — trim-sheet oak planks, riveted iron bands, gold lock & ruby
# Shared KTX2 trim sheets (512x512, loaded automatically into window.kilnVfs):
#   samples/wood_trim.ktx2 (oak_plank, chestnut_plank, dark_beam, pale_pine)
#   samples/iron_trim.ktx2 (iron_hoop, wrought_iron, rusted_iron, aged_brass)
import "std/hardware.kiln"
import "std/masks.kiln"
import "std/materials.kiln"

wood_trim = trim_sheet(
  load_mat("samples/wood_trim.ktx2", mode="uv", normal_strength=1.0, tileable=true),
  size=(512, 512), meters=1.6, pad_px=2,
  regions={
    oak_plank:      strip(v=(0.00, 0.25), meters=1.6),
    chestnut_plank: strip(v=(0.25, 0.50), meters=1.6),
    dark_beam:      strip(v=(0.50, 0.75), meters=1.8),
    pale_pine:      strip(v=(0.75, 1.00), meters=1.6),
  }
)

iron_trim = trim_sheet(
  load_mat("samples/iron_trim.ktx2", mode="uv", normal_strength=1.0, tileable=true),
  size=(512, 512), meters=1.2, pad_px=2,
  regions={
    iron_hoop:    strip(v=(0.00, 0.25), meters=1.2),
    wrought_iron: strip(v=(0.25, 0.50), meters=1.2),
    rusted_iron:  strip(v=(0.50, 0.75), meters=1.2),
    aged_brass:   strip(v=(0.75, 1.00), meters=1.2),
  }
)

W = 0.90          # chest width (X)
D = 0.56          # chest depth (Z)
H = 0.44          # body height (Y)
R = D * 0.5       # barrel-lid radius
T = 0.014         # iron strap thickness
PLANK_T = 0.026
band_x = [-0.30, 0.30]
LID_SEGS = 24

material old_gold {
  sc = scratches(scale=30, layers=4, length=0.5, width=0.03)
  pbr(color=metal_f0("gold"), rough=0.16 + sc * 0.12 + 0.05 * fbm(18, 3), metal=1.0,
      detail=-sc * 0.01 + hammered(scale=26, depth=0.5) * 0.01)
    | coat(color="#3a2a10", rough=0.85, metal=0.0, mask=clamp(cavity * 0.65 + (1 - ao) * 0.25, 0, 0.65))
}

material ruby = pbr(color="#e64058", rough=0.04, metal=0.0)
  | transmission(factor=0.88, ior=1.77, thickness=0.04, attenuation_color="#9a041a", attenuation_dist=0.022, dispersion=0.28)

# 1. Planked oak chest body (recessed dark core + real beveled planks + skids + corner posts)
_body_core = box(W - 0.04, H - 0.03, D - 0.04, anchor=bottom)
  | move(y=0.015)
  | trim(wood_trim, "dark_beam", proj="face", fit="meter", apply_mat=true)
  | uv_weight(0.25)

_body_skids = merge([
  box(0.065, 0.028, D + 0.01) | bevel(all, 0.005, segs=1) | move(sx * (W * 0.5 - 0.075), 0.014, 0)
  for sx in [-1, 1]
]) | trim(wood_trim, "dark_beam", proj="face", fit="meter", apply_mat=true)

_body_posts = merge([
  box(0.056, H, 0.056, anchor=bottom)
    | bevel(all, 0.007, segs=1)
    | move(sx * (W * 0.5 - 0.024), 0, sz * (R - 0.024))
  for sx in [-1, 1]
  for sz in [-1, 1]
]) | trim(wood_trim, "dark_beam", proj="face", fit="meter", apply_mat=true)

_n_fb = 4
_ph = (H - 0.022) / _n_fb
_fb_planks = merge([
  box(W - 0.046, _ph * 0.94, PLANK_T)
    | bevel(all, 0.004, segs=1)
    | move(0, 0.022 + (i + 0.5) * _ph, sz * (R - 0.012))
  for sz in [-1, 1]
  for i in range(_n_fb)
])
  | trim(wood_trim, "oak_plank", proj="face", fit="meter", apply_mat=true)
  | uv_jitter(offset=(1.0, 0.0), seed=11)
  | vcolor_jitter(val=0.14, hue=0.025, sat=0.08, seed=17, by="island")

_lr_planks = merge([
  box(PLANK_T, _ph * 0.94, D - 0.056)
    | bevel(all, 0.004, segs=1)
    | move(sx * (W * 0.5 - 0.012), 0.022 + (i + 0.5) * _ph, 0)
  for sx in [-1, 1]
  for i in range(_n_fb)
])
  | trim(wood_trim, "oak_plank", proj="face", fit="meter", apply_mat=true)
  | uv_jitter(offset=(1.0, 0.0), seed=23)
  | vcolor_jitter(val=0.14, hue=0.025, sat=0.08, seed=29, by="island")

body = merge([_body_core, _body_skids, _body_posts, _fb_planks, _lr_planks])
  | vcolor_ao(strength=0.40, radius=0.18, blur=1)
  | collider("box")

# 2. Coopered barrel lid built from 9 beveled oak staves + recessed core + planked end-caps
_lid_core = cyl(R - 0.016, W - 0.036, segs=LID_SEGS, axis=x)
  | bisect(normal=(0, -1, 0), offset=0, cap=true)
  | move(y=H)
  | trim(wood_trim, "dark_beam", proj="face", fit="meter", apply_mat=true)
  | uv_weight(0.25)

_n_staves = 9
_arc_step = 180.0 / _n_staves
_stave_w = (R * 3.14159 / _n_staves) * 0.96
_lid_staves = merge([
  box(W - 0.026, 0.028, _stave_w)
    | bevel(all, 0.004, segs=1)
    | move(0, R - 0.008, 0)
    | rx(-80.0 + i * _arc_step)
    | move(y=H)
  for i in range(_n_staves)
])
  | trim(wood_trim, "oak_plank", proj="face", fit="meter", apply_mat=true)
  | uv_jitter(offset=(1.0, 0.0), seed=41)
  | vcolor_jitter(val=0.15, hue=0.025, sat=0.08, seed=47, by="island")

_lid_caps = merge([
  cyl(R - 0.004, 0.024, segs=LID_SEGS, axis=x)
    | bisect(normal=(0, -1, 0), offset=0, cap=true)
    | move(x=sx * (W * 0.5 - 0.014), y=H)
  for sx in [-1, 1]
])
  | trim(wood_trim, "chestnut_plank", proj="planar", axis=x, fit="meter", apply_mat=true)
  | vcolor_jitter(val=0.10, hue=0.02, seed=53, by="island")

lid = merge([_lid_core, _lid_staves, _lid_caps])
  | vcolor_ao(strength=0.38, radius=0.16, blur=1)

# 3. Forged iron straps (riveted iron_hoop strip with fit="square" for circular rivets)
_body_straps = merge([
  box(0.068, H, T, anchor=bottom) | bevel(all, 0.003, segs=1) | move(x, 0, R + T * 0.42) | sym(z)
  for x in band_x
]) | trim(iron_trim, "iron_hoop", proj="face", fit="square", apply_mat=true)

_lid_straps = merge([
  cyl(R + T + 0.004, 0.068, segs=LID_SEGS, axis=x)
    | cut(cyl(R - 0.002, 0.092, segs=LID_SEGS, axis=x))
    | bisect(normal=(0, -1, 0), offset=0, cap=true)
    | flat()
    | trim(iron_trim, "iron_hoop", proj="cylindrical", axis=x, fit="square", apply_mat=true)
    | trim(iron_trim, "wrought_iron", faces=left + right + bottom, proj="box", fit="meter", apply_mat=true)
    | move(x=x, y=H)
  for x in band_x
])

_g = 0.072
_corner_guards = box(_g, H, _g, anchor=bottom)
  | move(x=W * 0.5 - _g * 0.5 + T, z=R - _g * 0.5 + T)
  | cut(box(W - 0.012, H + 0.1, D - 0.012, anchor=bottom))
  | sym(x)
  | sym(z)
  | trim(iron_trim, "wrought_iron", proj="face", fit="meter", apply_mat=true)

_handles = handle_bar(span=0.22, stand_h=0.055, bar_r=0.013, segs=8, bend_segs=4)
  | rz(-90)
  | rx(90)
  | move(W * 0.5, H * 0.62, 0)
  | sym(x)
  | smooth(70)
  | trim(iron_trim, "wrought_iron", proj="box", fit="meter", apply_mat=true)

ironwork = merge([_body_straps, _lid_straps, _corner_guards, _handles])

# 4. Gold lock plate, coin stack & dispersive crimson ruby
_keyhole = cyl(0.012, 0.1, segs=16, axis=z)
  | add(box(0.010, 0.026, 0.1) | move(y=-0.014))
_lock_plate = box(0.15, 0.17, 0.024)
  | bevel(all, 0.006, segs=2)
  | cut(_keyhole, at=(0, -0.025, 0))
  | move(0, H - 0.02, R + 0.014)
_gem_setting = cyl(0.032, 0.012, segs=16, axis=z)
  | bevel(sharp, 0.003)
  | move(0, H + 0.035, R + 0.031)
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
gold_trim = merge([_lock_plate + _gem_setting, _coins, _gold_loose]) | mat(old_gold) | uv_weight(2.2)

gem = icosphere(0.026, subdiv=1)
  | scale(1, 1, 0.62)
  | flat()
  | move(0, H + 0.035, R + 0.047)
  | mat(ruby)

sun  = dir_light(color="#fff4e0", intensity=3.2, dir=(-0.5, -0.9, -0.6))
fill = point_light(color="#a6c8ff", intensity=6.5, range=6.5, pos=(-1.2, 1.1, 1.4))
`,
	},
	{
		id: 'trim_sheet_props',
		name: 'Trim Sheet: Crates & Coopered Barrel',
		requiresSamples: true,
		source: `# Plaza-style Trim Sheet Props — slatted crates & coopered barrel sharing ONLY 2 KTX2 sheets!
# Try toggling "Single Atlas" in the toolbar to pack both trim sheets into 1 texture.
import "std/materials.kiln"

wood_trim = trim_sheet(
  load_mat("samples/wood_trim.ktx2", mode="uv", normal_strength=1.0, tileable=true),
  size=(512, 512), meters=1.6, pad_px=2,
  regions={
    oak_plank:      strip(v=(0.00, 0.25), meters=1.6),
    chestnut_plank: strip(v=(0.25, 0.50), meters=1.6),
    dark_beam:      strip(v=(0.50, 0.75), meters=1.8),
    pale_pine:      strip(v=(0.75, 1.00), meters=1.6),
  }
)

iron_trim = trim_sheet(
  load_mat("samples/iron_trim.ktx2", mode="uv", normal_strength=1.0, tileable=true),
  size=(512, 512), meters=1.2, pad_px=2,
  regions={
    iron_hoop:    strip(v=(0.00, 0.25), meters=1.2),
    wrought_iron: strip(v=(0.25, 0.50), meters=1.2),
    rusted_iron:  strip(v=(0.50, 0.75), meters=1.2),
    aged_brass:   strip(v=(0.75, 1.00), meters=1.2),
  }
)

material soil_flat  = pbr(color="#3d2f22", rough=0.95, metal=0.0)
material apple_red  = pbr(color="#b83428", rough=0.38, metal=0.0)
material apple_grn  = pbr(color="#5d8c32", rough=0.42, metal=0.0)
material citrus_gld = pbr(color="#d49328", rough=0.40, metal=0.0)

def wooden_crate(w=0.88, h=0.66, d=0.68, open=false, style=0) {
  board_reg = (style == 1) ? "chestnut_plank" : "oak_plank"
  frame_reg = "dark_beam"
  iron_reg = (style == 1) ? "rusted_iron" : "iron_hoop"

  core = (open
    ? merge([
        box(w - 0.142, 0.05, d - 0.142) | move(0, 0.08, 0),
        box(w - 0.08, h - 0.14, 0.03) | move(0, h * 0.50, -(d * 0.5 - 0.055)),
        box(w - 0.08, h - 0.14, 0.03) | move(0, h * 0.50,  (d * 0.5 - 0.055)),
        box(0.03, h - 0.14, d - 0.142) | move(-(w * 0.5 - 0.055), h * 0.50, 0),
        box(0.03, h - 0.14, d - 0.142) | move( (w * 0.5 - 0.055), h * 0.50, 0)
      ])
    : (box(w - 0.06, h - 0.04, d - 0.06) | move(0, h * 0.5, 0)))
    | trim(wood_trim, frame_reg, proj="face", fit="meter", apply_mat=true)
    | uv_weight(0.25)

  posts = merge([
    box(0.082, h - 0.012, 0.082) | bevel(all, 0.011, segs=1) | move(sx * (w * 0.5 - 0.042), (h + 0.012) * 0.5, sz * (d * 0.5 - 0.042))
    for sx in [-1, 1]
    for sz in [-1, 1]
  ])
    | trim(wood_trim, board_reg, proj="face", fit="meter", apply_mat=true)
    | uv_jitter(offset=(1.0, 0.0), seed=style * 13 + 3)

  skids = merge([
    box(0.075, 0.036, d + 0.01) | bevel(all, 0.006, segs=1) | move(sx * (w * 0.5 - 0.05), 0.018, 0)
    for sx in [-1, 1]
  ])
    | trim(wood_trim, frame_reg, proj="face", fit="meter", apply_mat=true)

  n_slats = (style == 1) ? 4 : 3
  slat_h = (h * 0.80) / n_slats
  slat_t = 0.034
  slats_fb = merge([
    box(w + slat_t, slat_h * 0.88, slat_t)
      | bevel(all, 0.006, segs=1)
      | move(0, 0.07 + (i + 0.5) * ((h - 0.10) / n_slats), sz * (d * 0.5))
    for sz in [-1, 1]
    for i in range(n_slats)
  ])
    | trim(wood_trim, board_reg, proj="face", fit="meter", apply_mat=true)
    | uv_jitter(offset=(1.0, 0.0), seed=style * 19 + 7)
    | vcolor_jitter(val=0.14, hue=0.025, sat=0.08, seed=style * 23 + round(w * 100), by="island")

  slats_lr = merge([
    box(slat_t, slat_h * 0.88, d - slat_t - 0.002)
      | bevel(all, 0.006, segs=1)
      | move(sx * (w * 0.5), 0.07 + (i + 0.5) * ((h - 0.10) / n_slats), 0)
    for sx in [-1, 1]
    for i in range(n_slats)
  ])
    | trim(wood_trim, board_reg, proj="face", fit="meter", apply_mat=true)
    | uv_jitter(offset=(1.0, 0.0), seed=style * 29 + 11)
    | vcolor_jitter(val=0.14, hue=0.025, sat=0.08, seed=style * 31 + round(d * 100), by="island")

  braces_fb = merge([
    beam_between(
      (-w * 0.42, 0.088, sz * (d * 0.5 + 0.020)),
      ( w * 0.42, h - 0.072, sz * (d * 0.5 + 0.020)),
      0.018, 0.062
    )
    for sz in [-1, 1]
  ]) | trim(wood_trim, frame_reg, proj="face", fit="meter", apply_mat=true)

  braces_lr = if style == 1 {
    merge([
      beam_between(
        (sx * (w * 0.5 + 0.020), 0.088, -d * 0.39),
        (sx * (w * 0.5 + 0.020), h - 0.072,  d * 0.39),
        0.018, 0.062
      )
      for sx in [-1, 1]
    ]) | trim(wood_trim, frame_reg, proj="face", fit="meter", apply_mat=true)
  } else {
    empty()
  }

  lid_or_fill = open
    ? merge([
        box(w - 0.12, 0.05, d - 0.12) | move(0, h - 0.22, 0) | mat(soil_flat),
        box(w * 0.28, w * 0.22, w * 0.26) | bevel(all, 0.065, segs=1) | rot(10, 18, 8) | move(-w * 0.20, h - 0.11, -d * 0.10) | mat(apple_grn),
        box(w * 0.25, w * 0.20, w * 0.24) | bevel(all, 0.060, segs=1) | rot(-8, 42, -6) | move( w * 0.18, h - 0.10,  d * 0.10) | mat(apple_red),
        box(w * 0.24, w * 0.19, w * 0.22) | bevel(all, 0.058, segs=1) | rot(6, 70, 10) | move( w * 0.04, h - 0.08, -d * 0.14) | mat(citrus_gld),
        box(w * 0.22, w * 0.18, w * 0.22) | bevel(all, 0.055, segs=1) | rot(-12, 24, 6) | move(-w * 0.14, h - 0.09,  d * 0.16) | mat(apple_grn),
      ])
    : (merge([
        box(w + 0.02, 0.036, d * 0.31)
          | bevel(all, 0.006, segs=1)
          | move(0, h + 0.012, -d * 0.33 + i * (d * 0.33))
        for i in range(3)
      ] + [
        box(0.062, 0.028, d - 0.06) | bevel(all, 0.005, segs=1) | move(sx * (w * 0.34), h + 0.034, 0)
        for sx in [-1, 1]
      ])
        | trim(wood_trim, board_reg, proj="face", fit="meter", apply_mat=true)
        | uv_jitter(offset=(1.0, 0.0), seed=style * 37 + 5)
        | vcolor_jitter(val=0.14, hue=0.025, sat=0.08, seed=style * 41, by="island"))

  iron_t = 0.032
  iron_off = 0.018
  iron_hw = merge([
    box(w + (iron_off + iron_t * 0.5) * 2.0, 0.048, iron_t)
      | move(0, hy, sz * (d * 0.5 + iron_off))
    for sz in [-1, 1]
    for hy in [0.068, h - 0.052]
  ] + [
    box(iron_t, 0.048, d + (iron_off - iron_t * 0.5) * 2.0 - 0.002)
      | move(sx * (w * 0.5 + iron_off), hy, 0)
    for sx in [-1, 1]
    for hy in [0.068, h - 0.052]
  ]) | trim(iron_trim, iron_reg, proj="face", fit="square", apply_mat=true)

  wood_main = merge([core, posts, skids, slats_fb, slats_lr, braces_fb, braces_lr])
    | vcolor_ao(strength=0.45, radius=0.22, blur=1)
  merge([wood_main, lid_or_fill, iron_hw]) | ground()
}

def wooden_barrel(r=0.31, h=0.84, wood="chestnut_plank", rusted=false) {
  n_staves = 12
  half_a = 180.0 / n_staves
  r0 = r * 0.80
  bulge_amt = 0.25
  st_t = max(0.036, r * 0.14)
  z_out = r0 * cos(rad(half_a))
  z_in = z_out - st_t
  hw_out = r0 * sin(rad(half_a)) + 0.0025
  hw_in = max(0.01, (r0 - st_t) * tan(rad(half_a)))

  stave_sec = [(-hw_in, z_in), (hw_in, z_in), (hw_out, z_out), (-hw_out, z_out)]
  stave_base = loft(
    [(0.0, stave_sec), (h * 0.30, stave_sec), (h * 0.70, stave_sec), (h, stave_sec)],
    closed_caps=true, axis=y, align=false
  )
    | flat()
    | trim(wood_trim, wood, proj="planar", axis=z, rot=90, fit="meter", apply_mat=true)
    | trim(wood_trim, wood, faces=top + bottom, proj="planar", axis=y, fit="meter", apply_mat=true)

  staves = merge([
    stave_base
      | uv_transform(offset=(i * 0.29 + h * 0.37, 0.0))
      | vcolor_jitter(val=0.14, hue=0.03, sat=0.10, seed=i * 17 + round(r * 100), by="part")
      | rot(0, i * (360.0 / n_staves), 0)
    for i in range(n_staves)
  ])
    | deform("bulge", axis=y, amount=bulge_amt, subdivs=0)
    | vcolor_ao(strength=0.30, radius=r * 0.50, blur=1)

  lid = cyl(r0 * 0.96, 0.042, segs=n_staves)
    | flat()
    | rot(0, half_a, 0)
    | move(0, h - 0.065, 0)
    | trim(wood_trim, wood, proj="planar", axis=y, fit="meter", apply_mat=true)

  hoop_reg = rusted ? "rusted_iron" : "iron_hoop"
  hoop_h = max(0.068, h * 0.092)
  hoops = merge([
    (
      cone(
        r0 * (1.0 + bulge_amt * sin(rad(max(0.02, ht - hoop_h * 0.5 / h) * 180.0))) + 0.013,
        r0 * (1.0 + bulge_amt * sin(rad(min(0.98, ht + hoop_h * 0.5 / h) * 180.0))) + 0.013,
        hoop_h, segs=n_staves
      )
        | cut(cone(
            r0 * (1.0 + bulge_amt * sin(rad(max(0.02, ht - hoop_h * 0.5 / h) * 180.0))) - 0.022,
            r0 * (1.0 + bulge_amt * sin(rad(min(0.98, ht + hoop_h * 0.5 / h) * 180.0))) - 0.022,
            hoop_h + 0.06, segs=n_staves
          ))
        | flat()
        | trim(iron_trim, hoop_reg, proj="cylindrical", fit="square", apply_mat=true)
        | trim(iron_trim, "wrought_iron", faces=top + bottom, proj="box", fit="meter", apply_mat=true)
        | rot(0, half_a, 0)
        | move(0, h * ht, 0)
    )
    for ht in [0.22, 0.78]
  ])

  merge([staves, lid, hoops]) | ground()
}

crate_big = wooden_crate(w=0.88, h=0.66, d=0.68, open=false, style=0)
  | ry(18) | move(-0.48, 0, 0.08) | collider("box")
crate_top = wooden_crate(w=0.54, h=0.42, d=0.44, open=false, style=1)
  | ry(-12) | move(-0.48, 0.66, 0.08) | collider("box")
crate_open = wooden_crate(w=0.72, h=0.54, d=0.56, open=true, style=1)
  | ry(-24) | move(0.48, 0, 0.36) | collider("box")
barrel_1 = wooden_barrel(r=0.30, h=0.82, wood="chestnut_plank", rusted=false)
  | move(0.58, 0, -0.44) | collider("convex")

sun  = dir_light(color="#fff4e0", intensity=3.2, dir=(-0.5, -0.85, -0.55))
fill = point_light(color="#9ec2ff", intensity=7.5, range=7.0, pos=(-1.6, 1.4, 1.5))
`,
	},
	{
		id: 'physics_contraption',
		name: 'Physics: Ramp, Dominoes & Crates',
		requiresSamples: true,
		source: `# Interactive Physics Contraption (press "Physics: Play" or "Drop Test"!)
# Static stone ramp & floor stay anchored; the brass ball triggers the dominoes & trim-sheet crates.
import "std/materials.kiln"

wood_trim = trim_sheet(
  load_mat("samples/wood_trim.ktx2", mode="uv", normal_strength=1.0, tileable=true),
  size=(512, 512), meters=1.6, pad_px=2,
  regions={
    oak_plank:      strip(v=(0.00, 0.25), meters=1.6),
    chestnut_plank: strip(v=(0.25, 0.50), meters=1.6),
    dark_beam:      strip(v=(0.50, 0.75), meters=1.8),
    pale_pine:      strip(v=(0.75, 1.00), meters=1.6),
  }
)

iron_trim = trim_sheet(
  load_mat("samples/iron_trim.ktx2", mode="uv", normal_strength=1.0, tileable=true),
  size=(512, 512), meters=1.2, pad_px=2,
  regions={
    iron_hoop:    strip(v=(0.00, 0.25), meters=1.2),
    wrought_iron: strip(v=(0.25, 0.50), meters=1.2),
    rusted_iron:  strip(v=(0.50, 0.75), meters=1.2),
    aged_brass:   strip(v=(0.75, 1.00), meters=1.2),
  }
)

material arena_stone {
  b = uneven_bricks(scale=2.2, ratio=2.0, gap=0.05, bevel=0.07, vary=0.25, seed=4)
  g = fbm(6.0, 3, seed=11)
  col = clamp(b.height * 0.65 + g * 0.35, 0, 1)
    | gradient([(0.0, "#2f2c26"), (0.4, "#5f5b52"), (0.8, "#8e887b"), (1.0, "#b4aea0")])
  pbr(color=col, rough=clamp(0.70 + (1.0 - b.height) * 0.22, 0.62, 0.94),
      metal=0.0, height=b.height * 0.09, ao=height_ao(b.height, radius=3, strength=1.0),
      tileable=true, uv_scale=(2.0, 1.0))
}

material brass_ball {
  g = grunge(8.0, seed=11)
  col = g | gradient([(0.0, "#c5a660"), (0.55, "#e0c580"), (1.0, "#f5e0a2")])
  pbr(color=col, rough=clamp(0.16 + g * 0.18, 0.14, 0.38), metal=1.0,
      tileable=true, uv_scale=(1.5, 1.5))
}

material teal_glaze = pbr(color="#1f6c74", rough=0.16, metal=0.04)
  | clearcoat(factor=0.92, rough=0.06)
material ember_orb = pbr(color="#ffcf80", rough=0.12, metal=0.0)
  | emissive("#ff9b42", strength=5.0)

def mini_crate(w=0.48, h=0.48, d=0.48, style=0) {
  board_reg = (style == 1) ? "chestnut_plank" : "oak_plank"
  iron_reg = (style == 1) ? "rusted_iron" : "iron_hoop"
  core = box(w - 0.045, h - 0.036, d - 0.045)
    | move(0, h * 0.5, 0)
    | trim(wood_trim, "dark_beam", proj="face", fit="meter", apply_mat=true)
    | uv_weight(0.25)
  posts = merge([
    box(0.052, h, 0.052, anchor=bottom) | bevel(all, 0.007, segs=1) | move(sx * (w * 0.5 - 0.026), 0, sz * (d * 0.5 - 0.026))
    for sx in [-1, 1]
    for sz in [-1, 1]
  ]) | trim(wood_trim, board_reg, proj="face", fit="meter", apply_mat=true)
  n_slats = 3
  slat_h = (h * 0.80) / n_slats
  slat_t = 0.024
  slats_fb = merge([
    box(w + slat_t, slat_h * 0.88, slat_t)
      | bevel(all, 0.004, segs=1)
      | move(0, 0.04 + (i + 0.5) * ((h - 0.08) / n_slats), sz * (d * 0.5 - 0.008))
    for sz in [-1, 1]
    for i in range(n_slats)
  ])
    | trim(wood_trim, board_reg, proj="face", fit="meter", apply_mat=true)
    | uv_jitter(offset=(1.0, 0.0), seed=style * 19 + 5)
    | vcolor_jitter(val=0.14, hue=0.025, sat=0.08, seed=style * 13 + 7, by="island")
  slats_lr = merge([
    box(slat_t, slat_h * 0.88, d - slat_t - 0.002)
      | bevel(all, 0.004, segs=1)
      | move(sx * (w * 0.5 - 0.008), 0.04 + (i + 0.5) * ((h - 0.08) / n_slats), 0)
    for sx in [-1, 1]
    for i in range(n_slats)
  ])
    | trim(wood_trim, board_reg, proj="face", fit="meter", apply_mat=true)
    | uv_jitter(offset=(1.0, 0.0), seed=style * 23 + 9)
    | vcolor_jitter(val=0.14, hue=0.025, sat=0.08, seed=style * 17 + 11, by="island")
  lid = merge([
    box(w + 0.01, 0.024, d * 0.30) | bevel(all, 0.004, segs=1) | move(0, h - 0.012, -d * 0.32 + i * (d * 0.32))
    for i in range(3)
  ])
    | trim(wood_trim, board_reg, proj="face", fit="meter", apply_mat=true)
    | uv_jitter(offset=(1.0, 0.0), seed=style * 31 + 3)
    | vcolor_jitter(val=0.12, hue=0.02, seed=style * 37, by="island")
  iron_t = 0.022
  iron_off = 0.010
  straps = merge([
    box(w + (iron_off + iron_t * 0.5) * 2.0, 0.034, iron_t) | move(0, hy, sz * (d * 0.5 + iron_off))
    for sz in [-1, 1]
    for hy in [0.056, h - 0.056]
  ] + [
    box(iron_t, 0.034, d + (iron_off - iron_t * 0.5) * 2.0 - 0.002) | move(sx * (w * 0.5 + iron_off), hy, 0)
    for sx in [-1, 1]
    for hy in [0.056, h - 0.056]
  ]) | trim(iron_trim, iron_reg, proj="face", fit="square", apply_mat=true)
  wood = merge([core, posts, slats_fb, slats_lr, lid]) | vcolor_ao(strength=0.40, radius=0.18, blur=1)
  merge([wood, straps]) | ground()
}

def domino_tile(w=0.09, h=0.78, d=0.42, seed=1) = box(w, h, d, anchor=bottom)
  | bevel(all, 0.009, segs=1)
  | trim(wood_trim, "pale_pine", proj="face", fit="meter", apply_mat=true)
  | uv_jitter(offset=(1.0, 0.0), seed=seed)
  | tint("#e2c79d", strength=1.0, blend="mul")
  | vcolor_jitter(val=0.08, hue=0.02, seed=seed * 13, by="island")
  | collider("box")

# Static arena slab, solid stone wedge ramp & backstop
floor_slab = box(7.6, 0.24, 3.0, anchor=bottom)
  | bevel(top_rim, 0.025, segs=1)
  | mat(arena_stone)
  | collider("box")
  | extras(physics="static", friction=0.65, restitution=0.10)

_ramp_profile = [(-3.30, 0.24), (-1.00, 0.24), (-2.92, 1.34), (-3.30, 1.34)]
_ramp_proxy   = extrude2d(_ramp_profile, -0.54, 0.54, axis=z)
ramp = _ramp_proxy
  | bevel(sharp, 0.014, segs=1)
  | mat(arena_stone)
  | collider(_ramp_proxy, mode="convex")
  | extras(physics="static", friction=0.35, restitution=0.08)

backstop = box(0.22, 0.85, 2.8, anchor=bottom)
  | bevel(top_rim, 0.02, segs=1)
  | move(3.65, 0.24, 0.0)
  | mat(arena_stone)
  | collider("box")
  | extras(physics="static", friction=0.55, restitution=0.30)

# Heavy brass striker sphere rolling naturally down the wedge ramp under gravity
striker = sphere(0.26, segs=24, rings=16)
  | move(-2.76, 1.552, 0.0)
  | mat(brass_ball)
  | collider("sphere")
  | extras(mass=3.2, restitution=0.18, friction=0.35)

# Rising 5-domino amplification chain (trim-sheet pale pine tinted warm)
domino_1 = domino_tile(0.085, 0.58, 0.36, seed=1) | move(-0.58, 0.24, 0.0) | extras(mass=0.50, friction=0.85, restitution=0.12)
domino_2 = domino_tile(0.092, 0.68, 0.39, seed=2) | move(-0.22, 0.24, 0.0) | extras(mass=0.72, friction=0.85, restitution=0.12)
domino_3 = domino_tile(0.100, 0.78, 0.42, seed=3) | move( 0.19, 0.24, 0.0) | extras(mass=1.02, friction=0.85, restitution=0.12)
domino_4 = domino_tile(0.108, 0.88, 0.45, seed=4) | move( 0.66, 0.24, 0.0) | extras(mass=1.45, friction=0.85, restitution=0.12)
domino_5 = domino_tile(0.118, 1.00, 0.48, seed=5) | move( 1.19, 0.24, 0.0) | extras(mass=2.00, friction=0.85, restitution=0.12)

# Stacked plaza-style slatted crates & glazed teal ceramic target spheres
crate_a = mini_crate(0.44, 0.44, 0.44, style=0) | move(2.03, 0.24, -0.255) | collider("box") | extras(mass=0.25, friction=0.22, restitution=0.18)
crate_b = mini_crate(0.44, 0.44, 0.44, style=1) | move(2.03, 0.24,  0.255) | collider("box") | extras(mass=0.25, friction=0.22, restitution=0.18)
crate_c = mini_crate(0.40, 0.40, 0.40, style=0) | move(2.03, 0.68,  0.000) | collider("box") | extras(mass=0.18, friction=0.22, restitution=0.18)

ceramic_1 = sphere(0.20, segs=22, rings=14) | move(2.03, 1.28,  0.00) | mat(teal_glaze) | collider("sphere") | extras(mass=0.40, friction=0.30, restitution=0.48)
ceramic_2 = sphere(0.19, segs=22, rings=14) | move(2.85, 0.43, -0.26) | mat(teal_glaze) | collider("sphere") | extras(mass=0.35, friction=0.28, restitution=0.52)
ceramic_3 = sphere(0.19, segs=22, rings=14) | move(2.85, 0.43,  0.26) | mat(teal_glaze) | collider("sphere") | extras(mass=0.35, friction=0.28, restitution=0.52)

# Warm glowing beacon post
post = cyl(0.06, 1.15, segs=12, anchor=bottom) | move(-2.95, 0.24, -0.95) | mat(brass_ball)
orb  = sphere(0.11, segs=16, rings=10) | move(-2.95, 1.48, -0.95) | mat(ember_orb)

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
		requiresSamples: true,
		source: `# Vintage Mark V Brass & Hammered Copper Deep-Sea Diving Helmet (with trim-sheet oak plinth)
import "std/masks.kiln"
import "std/materials.kiln"

wood_trim = trim_sheet(
  load_mat("samples/wood_trim.ktx2", mode="uv", normal_strength=1.0, tileable=true),
  size=(512, 512), meters=1.6, pad_px=2,
  regions={
    oak_plank:      strip(v=(0.00, 0.25), meters=1.6),
    chestnut_plank: strip(v=(0.25, 0.50), meters=1.6),
    dark_beam:      strip(v=(0.50, 0.75), meters=1.8),
    pale_pine:      strip(v=(0.75, 1.00), meters=1.6),
  }
)

iron_trim = trim_sheet(
  load_mat("samples/iron_trim.ktx2", mode="uv", normal_strength=1.0, tileable=true),
  size=(512, 512), meters=1.2, pad_px=2,
  regions={
    iron_hoop:    strip(v=(0.00, 0.25), meters=1.2),
    wrought_iron: strip(v=(0.25, 0.50), meters=1.2),
    rusted_iron:  strip(v=(0.50, 0.75), meters=1.2),
    aged_brass:   strip(v=(0.75, 1.00), meters=1.2),
  }
)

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
_plinth_skirt = box(0.59, 0.026, 0.57, anchor=bottom)
  | bevel(top_rim, 0.006, segs=1)
  | trim(wood_trim, "dark_beam", proj="face", fit="meter", apply_mat=true)

_plinth_core = box(0.54, 0.032, 0.52, anchor=bottom)
  | move(y=0.026)
  | trim(wood_trim, "dark_beam", proj="face", fit="meter", apply_mat=true)

_plinth_boards = merge([
  box(0.556, 0.038, 0.128, anchor=bottom)
    | bevel(all, 0.005, segs=1)
    | move(0, 0.026, -0.201 + i * 0.134)
  for i in range(4)
])
  | trim(wood_trim, "oak_plank", proj="face", fit="meter", apply_mat=true)
  | uv_jitter(offset=(1.0, 0.0), seed=51)
  | vcolor_jitter(val=0.12, hue=0.02, sat=0.07, seed=53, by="island")

_plinth_corners = merge([
  box(0.060, 0.032, 0.060, anchor=bottom)
    | bevel(all, 0.004, segs=1)
    | move(sx * 0.258, 0.026, sz * 0.248)
  for sx in [-1, 1]
  for sz in [-1, 1]
]) | trim(iron_trim, "aged_brass", proj="face", fit="meter", apply_mat=true)

oak_base = merge([_plinth_skirt, _plinth_core, _plinth_boards, _plinth_corners])
  | vcolor_ao(strength=0.35, radius=0.14, blur=1)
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
	{
		id: 'patrol_cruiser',
		name: 'Patrol Cruiser (Vehicle Reference)',
		requiresSamples: false,
		source: `# Patrol Cruiser — Hard-Surface Vehicle Reference
# Demonstrates:
#   - Multi-station loft(..., axis=z) body + wheel-well CSG cutouts
#   - extrude2d(..., axis=x) fender flares using 2D (z, y) coordinates
#   - Reusable _wheel prototype + instances() sharing VBs & baked textures
#   - tileable=true on shared procedural materials (1 bake per material)
#   - surface_hit() to seat headlights/taillights/lightbar flush on curved body
#   - decal_proj() for crisp door livery stripes with zero z-fighting
#   - ACES-safe emissive_strength (2.6..3.2) + punctual siren lights on studio rig

_wheel_r = 0.34
_wheel_y = _wheel_r
_front_z = 1.28
_rear_z  = -1.24
_track_x = 0.86

# --- Shared Materials (tileable=true bakes once for the whole scene) ---
material paint_black  = pbr("#151920", rough=0.18, metal=0.22, clearcoat=1.0, clearcoat_rough=0.06, tileable=true)
material door_livery  = pbr("#e7edf3", rough=0.22, metal=0.05, clearcoat=1.0, clearcoat_rough=0.08)
  | decal_proj(sd_box(w=0.98, h=0.20), pos=(0.91, 0.56, -0.02), dir=(1, 0, 0), size=(1.55, 0.24), mirror_x=true, color="#1a4aa8", rough=0.20)
  | decal_proj(sd_box(w=0.98, h=0.05), pos=(0.91, 0.68, -0.02), dir=(1, 0, 0), size=(1.55, 0.08), mirror_x=true, color="#d9a426", rough=0.25, metal=0.6)
material glass_dark   = pbr("#182230", rough=0.06, metal=0.12, clearcoat=1.0, clearcoat_rough=0.02, tileable=true)
material rubber_tire  = preset("rubber_tire", scale=2.0, tileable=true)
material alloy_rim    = preset("anodized_aluminum", color="#c6cdd6", wear=0.22, tileable=true)
material dark_trim    = pbr("#1f2329", rough=0.72, metal=0.08, tileable=true)
material chrome       = pbr("#dde4ec", rough=0.14, metal=0.96, tileable=true)
material led_head     = pbr("#fff7e8", rough=0.10, emissive="#fff3d6", emissive_strength=2.8, tileable=true)
material led_tail     = pbr("#cc1010", rough=0.12, emissive="#ff1a1a", emissive_strength=2.6, tileable=true)
material led_red      = pbr("#d91414", rough=0.10, emissive="#ff1616", emissive_strength=3.0, tileable=true)
material led_blue     = pbr("#0033ff", rough=0.10, emissive="#0000ff", emissive_strength=2.2, tileable=true)

# --- 1. Sculpted Multi-Station Loft Body ---
def body_ring(x_bot, x_mid, x_sh, y_bot, y_mid, y_top) = [
  (-x_bot, y_bot), ( x_bot, y_bot),
  ( x_mid, y_mid), ( x_sh,  y_top),
  ( 0.0,   y_top + 0.03),
  (-x_sh,  y_top), (-x_mid, y_mid)
]

_lower_raw = loft([
  (-2.12, body_ring(0.76, 0.85, 0.82, 0.28, 0.56, 0.88)),
  (-1.82, body_ring(0.84, 0.92, 0.88, 0.24, 0.60, 0.96)),
  (-1.24, body_ring(0.86, 0.93, 0.89, 0.24, 0.62, 0.98)),
  ( 0.00, body_ring(0.86, 0.92, 0.88, 0.24, 0.61, 0.95)),
  ( 0.92, body_ring(0.86, 0.93, 0.89, 0.24, 0.60, 0.92)),
  ( 1.28, body_ring(0.86, 0.94, 0.89, 0.24, 0.58, 0.88)),
  ( 1.88, body_ring(0.80, 0.88, 0.82, 0.26, 0.54, 0.78)),
  ( 2.12, body_ring(0.70, 0.78, 0.72, 0.30, 0.50, 0.70))
], axis=z, align=false)

_well_cut = cyl(0.39, 0.54, segs=24, axis=x)
_lower_body = _lower_raw
  | cut(_well_cut, at=( _track_x, _wheel_y, _front_z))
  | cut(_well_cut, at=(-_track_x, _wheel_y, _front_z))
  | cut(_well_cut, at=( _track_x, _wheel_y, _rear_z))
  | cut(_well_cut, at=(-_track_x, _wheel_y, _rear_z))
  | smooth(angle=38)
  | mat(paint_black)
  | mat(
      door_livery,
      faces=by_box((-1.0, 0.28, -0.78), (1.0, 0.98, 0.78))
        & (by_normal((1, 0, 0), angle=45) + by_normal((-1, 0, 0), angle=45))
    )

# Side-profile fender flares extruded along X: 2D points are (z, y)!
def arch_flare(z_c, r_in, r_out, x0, x1) {
  outer = [(z_c + cosd(a) * r_out, max(0.24, _wheel_y + sind(a) * r_out)) for a in linspace(0, 180, 18)]
  inner = [(z_c + cosd(a) * r_in,  max(0.24, _wheel_y + sind(a) * r_in))  for a in linspace(180, 0, 18)]
  extrude2d(outer + inner, x0, x1, axis=x) | smooth(angle=40) | mat(dark_trim)
}
_flares = merge(
  arch_flare(_front_z, 0.394, 0.430, 0.820, 0.955) | mirror(axis=x, keep=true),
  arch_flare(_rear_z,  0.394, 0.430, 0.820, 0.955) | mirror(axis=x, keep=true)
)

# Cabin greenhouse
_cabin = loft([
  (-1.30, [(-0.78, 0.92), (0.78, 0.92), (0.68, 1.38), (0.0, 1.41), (-0.68, 1.38)]),
  (-0.55, [(-0.80, 0.92), (0.80, 0.92), (0.69, 1.43), (0.0, 1.46), (-0.69, 1.43)]),
  ( 0.25, [(-0.80, 0.91), (0.80, 0.91), (0.69, 1.43), (0.0, 1.46), (-0.69, 1.43)]),
  ( 0.90, [(-0.79, 0.89), (0.79, 0.89), (0.70, 1.00), (0.0, 1.03), (-0.70, 1.00)])
], axis=z, align=false)
  | smooth(angle=35)
  | mat(glass_dark)
  | mat(paint_black, faces=top)

# Underbody floorpan & axles bridging directly to wheel hubs
_axles = merge(
  box(1.10, 0.06, 3.20) | move(0, 0.23, 0.02),
  cyl(0.036, _track_x * 2.0 - 0.12, segs=12, axis=x) | move(0, _wheel_y, _front_z),
  cyl(0.036, _track_x * 2.0 - 0.12, segs=12, axis=x) | move(0, _wheel_y, _rear_z)
) | mat(dark_trim)

# --- 2. Surface-Conforming Fixtures via surface_hit() ---
_hl_hit = surface_hit(_lower_body, (0.58, 0.56, 3.0), dir=(0, 0, -1), offset=0.012)
_tl_hit = surface_hit(_lower_body, (0.58, 0.66, -3.0), dir=(0, 0, 1), offset=0.012)
_gr_hit = surface_hit(_lower_body, (0.0,  0.50, 3.0), dir=(0, 0, -1), offset=0.010)
_lb_hit = surface_hit(_cabin,      (0.0,  2.2, -0.15), dir=(0, -1, 0), offset=0.0)

_fixtures = merge(
  box(0.28, 0.10, 0.04) | bevel(all, 0.008) | move(_hl_hit.pos[0], _hl_hit.pos[1], _hl_hit.pos[2]) | mat(led_head) | mirror(axis=x, keep=true),
  box(0.32, 0.10, 0.04) | bevel(all, 0.008) | move(_tl_hit.pos[0], _tl_hit.pos[1], _tl_hit.pos[2]) | mat(led_tail) | mirror(axis=x, keep=true),
  box(0.68, 0.16, 0.05) | bevel(all, 0.010) | move(_gr_hit.pos[0], _gr_hit.pos[1], _gr_hit.pos[2]) | mat(dark_trim),
  box(0.14, 0.03, 0.03) | move(0.0, _gr_hit.pos[1] + 0.02, _gr_hit.pos[2] + 0.025) | mat(chrome)
)

# Roof lightbar seated cleanly via surface_hit() (no manual roof height guess)
lightbar = merge(
  box(1.16, 0.04, 0.22) | bevel(all, 0.008) | move(0, 0.02, 0) | mat(dark_trim),
  box(0.46, 0.075, 0.17) | bevel(all, 0.012) | move(-0.30, 0.075, 0) | mat(led_red),
  box(0.46, 0.075, 0.17) | bevel(all, 0.012) | move( 0.30, 0.075, 0) | mat(led_blue),
  box(0.14, 0.078, 0.18) | bevel(all, 0.010) | move( 0.00, 0.076, 0) | mat(chrome)
) | move(0, _lb_hit.pos[1] + 0.0005, _lb_hit.pos[2])

chassis = merge(_lower_body, _flares, _cabin, _axles, _fixtures)

# --- 3. Instanced Wheels (1 prototype mesh + 1 baked texture set) ---
_wheel = merge(
  cyl(_wheel_r, 0.22, segs=24, axis=x) | bevel(all, 0.024, segs=2) | mat(rubber_tire),
  cyl(0.21, 0.235, segs=18, axis=x) | mat(alloy_rim),
  cyl(0.07, 0.252, segs=12, axis=x) | mat(chrome)
) | ground(y=0)

wheels = _wheel | instances([
  { pos: ( _track_x, 0,  _front_z), rot: (0,   0, 0) },
  { pos: (-_track_x, 0,  _front_z), rot: (0, 180, 0) },
  { pos: ( _track_x, 0,  _rear_z),  rot: (0,   0, 0) },
  { pos: (-_track_x, 0,  _rear_z),  rot: (0, 180, 0) }
])

# Punctual siren accent lights layer directly onto default studio lighting (no dir_light needed)
siren_r = point_light(color="#ff2b2b", intensity=1.4, range=3.5, pos=(-0.40, _lb_hit.pos[1] + 0.16, _lb_hit.pos[2]))
siren_b = point_light(color="#2b84ff", intensity=1.4, range=3.5, pos=( 0.40, _lb_hit.pos[1] + 0.16, _lb_hit.pos[2]))
`,
	},
];
