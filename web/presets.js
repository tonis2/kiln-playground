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
		name: 'Police Interceptor Cruiser',
		requiresSamples: false,
		source: `# Police Interceptor Sedan — Black & White Patrol Cruiser
# Right-handed Y-up (+Y up, +Z forward, +X driver/left), 1.0 = 1m, grounded on y = 0
# Uses sculpted multi-station lofts, continuous bent-tube push bar, surface_hit(),
# zero-duplicate tileable shared materials, and GPU-instanced wheels.

# --- Shared Materials (0 duplicate bakes; only 2 tileable procedural sets) ---
material paint_black = pbr("#0d1016", rough=0.16, metal=0.38, clearcoat=1.0, clearcoat_rough=0.04)
material paint_white = pbr("#edf0f5", rough=0.15, metal=0.06, clearcoat=1.0, clearcoat_rough=0.04)

# Mesh-independent tileable trim bakes once into shared_materials for body & lightbar
material dark_trim = pbr("#181b20", rough=0.68, metal=0.10, tileable=true, uv_scale=(3.0, 3.0))
  | layer(color="#242933", rough=0.56, mask=fbm(28, oct=3) * 0.22)

# Shared across push-bar ram pads and all 4 instanced wheel tires
material rubber_tire = preset("rubber_tire", color="#16181c", grime=0.15, scale=1.5, tileable=true)

material livery_blue    = pbr("#123b8f", rough=0.22, metal=0.20, clearcoat=0.9, clearcoat_rough=0.06)
material gold_badge     = pbr("#dfb13b", rough=0.24, metal=0.92)
material steel_rim      = pbr("#1d2128", rough=0.34, metal=0.80)
material chrome         = pbr("#e0e6ef", rough=0.09, metal=0.96)
material glass_tint     = pbr("#0b1422", rough=0.05, metal=0.14, clearcoat=1.0, clearcoat_rough=0.02)
material brake_disc     = pbr("#8d95a0", rough=0.32, metal=0.88)
material brake_caliper  = pbr("#bf1d24", rough=0.34, metal=0.25)

# ACES-safe HDR emissives (near-zero secondary channels prevent hue shift)
material headlight_glow = pbr("#eef6ff", rough=0.08, metal=0.0, emissive="#e4f2ff", emissive_strength=3.0, clearcoat=1.0, clearcoat_rough=0.04)
material led_red        = pbr("#d80d14", rough=0.12, metal=0.0, emissive="#ff0000", emissive_strength=2.6, clearcoat=1.0, clearcoat_rough=0.05)
material led_blue       = pbr("#083cf0", rough=0.12, metal=0.0, emissive="#0008ff", emissive_strength=2.2, clearcoat=1.0, clearcoat_rough=0.05)
material amber_glow     = pbr("#e07000", rough=0.14, metal=0.0, emissive="#ff5c00", emissive_strength=1.0, clearcoat=1.0, clearcoat_rough=0.05)

# Master dimensions
_wheel_r = 0.345
_wheel_y = 0.345
_track_x = 0.825
_front_z = 1.44
_rear_z  = -1.44

# 15-point sculpted automotive cross-section ring in (x, y) for axis=z loft
def body_ring(wb, wr, wl, wm, wsh, wt, yb, yr, yl, ym, ysh, yt, ytop) = [
  (-wb, yb),
  ( wb, yb),
  ( wr, yr),
  ( wl, yl),
  ( wm, ym),
  ( wsh, ysh),
  ( wt, yt),
  ( wt * 0.56, ytop),
  ( 0.0, ytop + 0.022),
  (-wt * 0.56, ytop),
  (-wt, yt),
  (-wsh, ysh),
  (-wm, ym),
  (-wl, yl),
  (-wr, yr)
]

# 6-point symmetric greenhouse cross-section ring in (x, y) for axis=z loft
def cab_ring(wb, wt, yb, yt) = [
  (-wb, yb),
  ( wb, yb),
  ( wt, yt),
  ( wt * 0.54, yt + 0.026),
  (-wt * 0.54, yt + 0.026),
  (-wt, yt)
]

# Reusable Police Interceptor Wheel prototype (+X outward, grounded on y = 0)
_wheel = merge(
  lathe([
    (0.205, -0.102),
    (0.220, -0.118),
    (0.275, -0.123),
    (0.324, -0.117),
    (0.341, -0.100),
    (0.345, -0.072),
    (0.345,  0.072),
    (0.341,  0.100),
    (0.324,  0.117),
    (0.275,  0.123),
    (0.220,  0.118),
    (0.205,  0.102),
    (0.205, -0.102)
  ], segs=28, axis=x) | smooth(angle=55) | mat(rubber_tire),
  lathe([
    (0.185, -0.098),
    (0.214, -0.098),
    (0.220, -0.088),
    (0.220,  0.096),
    (0.215,  0.108),
    (0.194,  0.108),
    (0.188,  0.068),
    (0.172,  0.044),
    (0.172, -0.098),
    (0.185, -0.098)
  ], segs=28, axis=x) | smooth(angle=45) | mat(steel_rim),
  cyl(0.174, 0.042, segs=24, axis=x) | move(0.015, 0, 0) | mat(steel_rim),
  [
    box(0.032, 0.036, 0.115) | move(0.056, 0, 0.125) | rx(i * 36)
    for i in range(10)
  ] | merge() | mat(steel_rim),
  lathe([
    (0.0,   0.045),
    (0.112, 0.045),
    (0.114, 0.072),
    (0.104, 0.094),
    (0.072, 0.108),
    (0.030, 0.113),
    (0.0,   0.114)
  ], segs=24, axis=x) | smooth(angle=60) | mat(chrome),
  [
    cyl(0.011, 0.022, segs=6, axis=x)
      | move(0.092, cosd(i * 72) * 0.068, sind(i * 72) * 0.068)
    for i in range(5)
  ] | merge() | mat(chrome),
  # Inner brake rotor (inner face at local x = -0.030) & red caliper
  cyl(0.162, 0.024, segs=24, axis=x) | move(-0.018, 0, 0) | mat(brake_disc),
  box(0.044, 0.092, 0.064) | bevel(all, 0.008, segs=1) | move(-0.016, 0.045, -0.112) | mat(brake_caliper)
) | ground(y=0)

# Tightly hugging beveled wheel-arch fender flares (outer x=0.980 vs wm=0.965)
def arch_flare(z_c, r_in, r_out, x0, x1) {
  outer_arc = [(z_c + cosd(a) * r_out, max(0.245, _wheel_y + sind(a) * r_out)) for a in linspace(-6, 186, 22)]
  inner_arc = [(z_c + cosd(a) * r_in,  max(0.245, _wheel_y + sind(a) * r_in))  for a in linspace(186, -6, 22)]
  extrude2d(outer_arc + inner_arc, x0, x1, axis=x)
    | bevel(sharp, 0.007, segs=1)
    | smooth(angle=45)
    | mat(paint_black)
}

# Inner dark wheel-well arch liner (distinct X/radius range so zero coplanar overlap with flare)
def arch_liner(z_c, r_in, r_out, x0, x1) {
  outer_arc = [(z_c + cosd(a) * r_out, max(0.250, _wheel_y + sind(a) * r_out)) for a in linspace(-6, 186, 20)]
  inner_arc = [(z_c + cosd(a) * r_in,  max(0.250, _wheel_y + sind(a) * r_in))  for a in linspace(186, -6, 20)]
  extrude2d(outer_arc + inner_arc, x0, x1, axis=x) | smooth(angle=40) | mat(dark_trim)
}

# Stamped police shield emblem polygon in (z, y) extruded along axis=x
def door_shield(side, z_c, y_c) {
  s_pts = [
    (z_c,         y_c - 0.090),
    (z_c + 0.058, y_c - 0.045),
    (z_c + 0.068, y_c + 0.046),
    (z_c + 0.034, y_c + 0.072),
    (z_c,         y_c + 0.084),
    (z_c - 0.034, y_c + 0.072),
    (z_c - 0.068, y_c + 0.046),
    (z_c - 0.058, y_c - 0.045)
  ]
  i_pts = [
    (z_c,         y_c - 0.060),
    (z_c + 0.040, y_c - 0.030),
    (z_c + 0.046, y_c + 0.030),
    (z_c,         y_c + 0.054),
    (z_c - 0.046, y_c + 0.030),
    (z_c - 0.040, y_c - 0.030)
  ]
  x_in   = side > 0 ? 0.930 : -0.950
  x_out  = side > 0 ? 0.950 : -0.930
  xi_in  = side > 0 ? 0.948 : -0.954
  xi_out = side > 0 ? 0.954 : -0.948
  merge(
    extrude2d(s_pts, x_in, x_out, axis=x) | mat(gold_badge),
    extrude2d(i_pts, xi_in, xi_out, axis=x) | mat(livery_blue)
  )
}

# Contoured door shut-line seam following the curved side wall cleanly into window sill
def door_seam(z_c, y_top_sill) {
  pts = [
    (0.892, 0.295), (0.944, 0.400), (0.957, 0.690), (0.933, 0.850), (0.892, y_top_sill),
    (0.862, y_top_sill), (0.905, 0.850), (0.928, 0.690), (0.916, 0.400), (0.866, 0.295)
  ]
  extrude2d(pts, z_c - 0.0045, z_c + 0.0045, axis=z) | mat(dark_trim)
}

# --- 1. Sculpted Lower Cruiser Body (muscular interceptor stance, rounded corners) ---
# Door stations (-0.92, -0.10, 0.76) differ by 0.007m from fender guard stations (-0.99, 0.83)
# so CSG cuts NEVER merge door faces across z = -0.92 or z = +0.76.
_lower_raw = loft([
  (-2.40, body_ring(0.64, 0.69, 0.72, 0.74, 0.71, 0.66, 0.31, 0.36, 0.46, 0.68, 0.80, 0.86, 0.890)),
  (-2.36, body_ring(0.75, 0.80, 0.84, 0.86, 0.83, 0.78, 0.28, 0.33, 0.43, 0.69, 0.84, 0.91, 0.945)),
  (-2.26, body_ring(0.82, 0.87, 0.905, 0.925, 0.90, 0.85, 0.25, 0.30, 0.41, 0.71, 0.88, 0.96, 0.995)),
  (-2.00, body_ring(0.84, 0.89, 0.93, 0.955, 0.93, 0.885, 0.23, 0.295, 0.40, 0.72, 0.90, 0.99, 1.030)),
  (-1.44, body_ring(0.85, 0.90, 0.945, 0.965, 0.94, 0.895, 0.22, 0.295, 0.40, 0.72, 0.90, 1.00, 1.045)),
  (-0.99, body_ring(0.835, 0.892, 0.942, 0.957, 0.932, 0.892, 0.22, 0.295, 0.40, 0.70, 0.88, 0.98, 1.015)),
  (-0.92, body_ring(0.825, 0.885, 0.935, 0.950, 0.925, 0.885, 0.22, 0.295, 0.40, 0.69, 0.87, 0.97, 1.005)),
  (-0.10, body_ring(0.825, 0.885, 0.935, 0.950, 0.925, 0.885, 0.22, 0.295, 0.40, 0.68, 0.85, 0.95, 0.985)),
  ( 0.76, body_ring(0.825, 0.885, 0.935, 0.950, 0.925, 0.885, 0.22, 0.295, 0.40, 0.67, 0.83, 0.93, 0.962)),
  ( 0.83, body_ring(0.835, 0.892, 0.942, 0.957, 0.932, 0.892, 0.22, 0.295, 0.40, 0.67, 0.83, 0.925, 0.956)),
  ( 1.44, body_ring(0.85, 0.90, 0.945, 0.965, 0.94, 0.895, 0.22, 0.295, 0.39, 0.66, 0.81, 0.895, 0.925)),
  ( 1.88, body_ring(0.835, 0.885, 0.925, 0.945, 0.92, 0.875, 0.23, 0.295, 0.39, 0.64, 0.78, 0.845, 0.878)),
  ( 2.14, body_ring(0.80, 0.85, 0.89, 0.915, 0.885, 0.84, 0.24, 0.30, 0.39, 0.61, 0.74, 0.80, 0.832)),
  ( 2.28, body_ring(0.75, 0.80, 0.84, 0.865, 0.835, 0.79, 0.255, 0.31, 0.40, 0.59, 0.70, 0.755, 0.785)),
  ( 2.36, body_ring(0.67, 0.72, 0.76, 0.78, 0.75, 0.705, 0.275, 0.325, 0.41, 0.57, 0.67, 0.715, 0.740)),
  ( 2.40, body_ring(0.56, 0.60, 0.635, 0.655, 0.63, 0.59, 0.30, 0.345, 0.42, 0.55, 0.63, 0.665, 0.685))
], axis=z, align=false)

_well_cyl = cyl(0.405, 0.62, segs=28, axis=x)
_lower_body = _lower_raw
  | cut(_well_cyl, at=( 0.86, _wheel_y,  _front_z))
  | cut(_well_cyl, at=(-0.86, _wheel_y,  _front_z))
  | cut(_well_cyl, at=( 0.86, _wheel_y,  _rear_z))
  | cut(_well_cyl, at=(-0.86, _wheel_y,  _rear_z))
  | smooth(angle=40)
  | mat(paint_black)
  | mat(
      paint_white,
      faces=by_box((-1.05, 0.296, -0.919), (1.05, 1.00, 0.759))
        & (by_normal((1, 0, 0), angle=48) + by_normal((-1, 0, 0), angle=48))
    )

# Sculpted hood power dome sunken deep inside hood and raised clear above hood crown
_hood_dome = loft([
  (0.96, [(-0.46, 0.875), (0.46, 0.875), (0.37, 0.978), (0.0, 0.992), (-0.37, 0.978)]),
  (1.48, [(-0.42, 0.840), (0.42, 0.840), (0.34, 0.944), (0.0, 0.958), (-0.34, 0.944)]),
  (1.96, [(-0.36, 0.770), (0.36, 0.770), (0.28, 0.872), (0.0, 0.884), (-0.28, 0.872)]),
  (2.20, [(-0.30, 0.715), (0.30, 0.715), (0.23, 0.798), (0.0, 0.806), (-0.23, 0.798)]),
  (2.30, [(-0.24, 0.675), (0.24, 0.675), (0.18, 0.742), (0.0, 0.746), (-0.18, 0.742)])
], axis=z, align=false) | smooth(angle=45) | mat(paint_black)

# Continuous beveled wheel-arch fender flares hugging wheel arches tightly
_flares = merge(
  arch_flare(_front_z, 0.400, 0.436, 0.860, 0.980) | mirror(axis=x, keep=true),
  arch_flare(_rear_z,  0.400, 0.436, 0.860, 0.980) | mirror(axis=x, keep=true)
)

_well_liners = merge(
  arch_liner(_front_z, 0.394, 0.424, 0.640, 0.865) | mirror(axis=x, keep=true),
  arch_liner(_rear_z,  0.394, 0.424, 0.640, 0.865) | mirror(axis=x, keep=true)
)

# Underbody floorpan, side rocker sills & axles bridging cleanly to brake rotors (0.0005m clearance)
_axle_len = (_track_x - 0.0305) * 2.0
_underbody = merge(
  box(1.14, 0.06, 3.66) | move(0, 0.22, 0.0),
  cyl(0.036, _axle_len, segs=12, axis=x) | move(0, _wheel_y, _front_z),
  cyl(0.036, _axle_len, segs=12, axis=x) | move(0, _wheel_y, _rear_z),
  box(0.08, 0.065, 1.98) | bevel(all, 0.014, segs=1) | move(0.905, 0.248, -0.08) | mirror(axis=x, keep=true)
) | mat(dark_trim)

# --- 2. Side Cruiser Livery Stripes, Contoured Door Seams, Badges & Handles ---
_side_stripes = merge(
  box(0.016, 0.066, 1.65) | move(0.948, 0.585, -0.08) | mat(livery_blue),
  box(0.016, 0.013, 1.65) | move(0.949, 0.633, -0.08) | mat(gold_badge),
  box(0.016, 0.013, 1.65) | move(0.947, 0.537, -0.08) | mat(gold_badge),
  door_seam(-0.92, 0.985),
  door_seam(-0.10, 0.965),
  door_seam( 0.76, 0.945)
) | mirror(axis=x, keep=true)

_door_badges = merge(
  door_shield( 1, 0.30, 0.77),
  door_shield(-1, 0.30, 0.77)
)

def door_handle(z_pos, y_pos) = merge(
  box(0.026, 0.028, 0.132) | bevel(all, 0.006, segs=1) | move(0.932, y_pos, z_pos) | mat(dark_trim),
  box(0.024, 0.020, 0.112) | bevel(all, 0.006, segs=1) | move(0.951, y_pos, z_pos) | mat(chrome)
)
_handles = merge(
  door_handle( 0.02, 0.835),
  door_handle(-0.76, 0.860)
) | mirror(axis=x, keep=true)

# --- 3. Front Fascia: surface_hit()-Seated Grille, Headlights, Fog Lamps & Push Bar ---
_hl_hit = surface_hit(_lower_body, (0.56, 0.57, 3.2), dir=(0, 0, -1), offset=0.0)
_fg_hit = surface_hit(_lower_body, (0.56, 0.38, 3.2), dir=(0, 0, -1), offset=0.0)
_ug_hit = surface_hit(_lower_body, (0.0,  0.56, 3.2), dir=(0, 0, -1), offset=0.0)
_lg_hit = surface_hit(_lower_body, (0.0,  0.39, 3.2), dir=(0, 0, -1), offset=0.0)

_front_chin = box(1.48, 0.070, 0.24)
  | bevel(all, 0.022, segs=2)
  | move(0, 0.285, 2.315)
  | mat(dark_trim)

# Lower grille slats sized cleanly between push-bar uprights (x in [-0.36, +0.36])
_lower_grille = merge(
  box(0.76, 0.125, 0.08) | move(0, 0.385, _lg_hit.pos[2] - 0.015) | mat(dark_trim),
  [box(0.70, 0.012, 0.024) | move(0, 0.346 + i * 0.027, _lg_hit.pos[2] + 0.026) for i in range(4)] | merge() | mat(steel_rim)
)

# Upper chrome-framed police interceptor grille + center crest
_upper_grille = merge(
  box(0.76, 0.175, 0.09) | bevel(all, 0.016, segs=2) | move(0, 0.562, _ug_hit.pos[2] - 0.010) | mat(chrome),
  box(0.70, 0.135, 0.07) | move(0, 0.562, _ug_hit.pos[2] + 0.008) | mat(dark_trim),
  [box(0.67, 0.013, 0.022) | move(0, 0.518 + i * 0.030, _ug_hit.pos[2] + 0.044) for i in range(4)] | merge() | mat(steel_rim),
  box(0.076, 0.068, 0.022) | bevel(all, 0.008, segs=1) | move(0, 0.562, _ug_hit.pos[2] + 0.056) | mat(gold_badge),
  box(0.044, 0.038, 0.012) | move(0, 0.562, _ug_hit.pos[2] + 0.070) | mat(livery_blue)
)

# Dual-projector headlights seated proud on the curved nose corners via surface_hit()
_headlight_r = merge(
  box(0.31, 0.124, 0.14) | bevel(all, 0.020, segs=2) | mat(dark_trim),
  box(0.25, 0.020, 0.026) | move(-0.012, 0.036, 0.064) | mat(headlight_glow),
  cyl(0.030, 0.028, segs=16, axis=z) | move(-0.072, -0.012, 0.065) | mat(headlight_glow),
  cyl(0.027, 0.028, segs=16, axis=z) | move( 0.012, -0.012, 0.065) | mat(headlight_glow),
  box(0.042, 0.070, 0.026) | bevel(all, 0.007, segs=1) | move(0.110, -0.006, 0.062) | mat(amber_glow)
) | ry(10) | move(_hl_hit.pos[0], _hl_hit.pos[1], _hl_hit.pos[2] - 0.022)

_fog_r = merge(
  box(0.155, 0.078, 0.12) | bevel(all, 0.016, segs=1) | mat(dark_trim),
  cyl(0.027, 0.028, segs=14, axis=z) | move(0, 0, 0.052) | mat(headlight_glow)
) | ry(10) | move(_fg_hit.pos[0], _fg_hit.pos[1], _fg_hit.pos[2] - 0.022)

_front_lights = merge(_headlight_r, _fog_r) | mirror(axis=x, keep=true)

# Heavy-Duty Police Push Bar with continuous bent-tube wrap-around wings
_pb_z = max(_ug_hit.pos[2], 2.40) - 2.40
_pb_uprights = extrude2d([
  (2.26 + _pb_z, 0.27),
  (2.47 + _pb_z, 0.29),
  (2.515 + _pb_z, 0.56),
  (2.465 + _pb_z, 0.77),
  (2.385 + _pb_z, 0.79),
  (2.335 + _pb_z, 0.56),
  (2.23 + _pb_z, 0.30)
], 0.36, 0.42, axis=x)
  | bevel(sharp, 0.008, segs=1)
  | mat(dark_trim)
  | mirror(axis=x, keep=true)

_pb_rubber_pads = extrude2d([
  (2.472 + _pb_z, 0.31),
  (2.508 + _pb_z, 0.32),
  (2.544 + _pb_z, 0.56),
  (2.494 + _pb_z, 0.75),
  (2.460 + _pb_z, 0.74),
  (2.504 + _pb_z, 0.56)
], 0.368, 0.412, axis=x) | mat(rubber_tire) | mirror(axis=x, keep=true)

_pb_wing_r = tube([
  ((0.390, 0.708, 2.455 + _pb_z), 0.017),
  ((0.600, 0.702, 2.432 + _pb_z), 0.017),
  ((0.705, 0.692, 2.398 + _pb_z), 0.017),
  ((0.745, 0.676, 2.376 + _pb_z), 0.017),
  ((0.760, 0.640, 2.368 + _pb_z), 0.017),
  ((0.764, 0.578, 2.372 + _pb_z), 0.017),
  ((0.760, 0.514, 2.376 + _pb_z), 0.017),
  ((0.742, 0.478, 2.382 + _pb_z), 0.017),
  ((0.700, 0.464, 2.402 + _pb_z), 0.017),
  ((0.600, 0.462, 2.434 + _pb_z), 0.017),
  ((0.390, 0.462, 2.478 + _pb_z), 0.017)
], segs=12, cap="dome") | smooth(angle=55)

_pb_crossbars = merge(
  cyl(0.022, 0.80, segs=14, axis=x) | move(0, 0.71, 2.458 + _pb_z),
  cyl(0.024, 0.80, segs=14, axis=x) | move(0, 0.46, 2.480 + _pb_z),
  _pb_wing_r | mirror(axis=x, keep=true),
  box(0.045, 0.055, 0.22) | move(0.39, 0.34, 2.27 + _pb_z) | mirror(axis=x, keep=true)
) | mat(dark_trim)

_pb_strobes = merge(
  box(0.11, 0.030, 0.028) | bevel(all, 0.006, segs=1) | move( 0.20, 0.71, 2.490 + _pb_z) | mat(led_red),
  box(0.11, 0.030, 0.028) | bevel(all, 0.006, segs=1) | move(-0.20, 0.71, 2.490 + _pb_z) | mat(led_blue)
)

_push_bar = merge(_pb_uprights, _pb_rubber_pads, _pb_crossbars, _pb_strobes)

# --- 4. Rear Fascia: Flush Taillights, Plate, Diffuser, Dual Exhaust & Spoiler ---
_rear_lights = merge(
  box(1.38, 0.128, 0.14) | bevel(all, 0.024, segs=2) | move(0, 0.775, -2.350) | mat(dark_trim),
  box(1.16, 0.018, 0.022) | move(0, 0.816, -2.421) | mat(led_red),
  box(1.16, 0.018, 0.022) | move(0, 0.734, -2.421) | mat(led_red),
  box(0.020, 0.062, 0.022) | move(0.57, 0.775, -2.421) | mat(led_red) | mirror(axis=x, keep=true),
  box(0.18, 0.016, 0.020) | move(0.41, 0.775, -2.420) | mat(led_red) | mirror(axis=x, keep=true),
  box(0.13, 0.026, 0.022) | move(0.16, 0.775, -2.421) | mat(headlight_glow) | mirror(axis=x, keep=true),
  box(0.052, 0.088, 0.022) | bevel(all, 0.006, segs=1) | move(0.622, 0.775, -2.418) | mat(amber_glow) | mirror(axis=x, keep=true)
)

_rear_plate = merge(
  box(0.35, 0.185, 0.04) | bevel(all, 0.006, segs=1) | move(0, 0.545, -2.390) | mat(dark_trim),
  box(0.305, 0.120, 0.014) | move(0, 0.530, -2.414) | mat(paint_white),
  box(0.305, 0.030, 0.014) | move(0, 0.607, -2.414) | mat(livery_blue)
)

# Rear diffuser offset past tail loft end-cap (-2.40) so zero coplanar z-fighting
_rear_diffuser = merge(
  box(1.42, 0.13, 0.15) | bevel(all, 0.020, segs=1) | move(0, 0.315, -2.345) | mat(dark_trim),
  [box(0.016, 0.085, 0.055) | bevel(all, 0.003, segs=1) | move(-0.22 + i * 0.11, 0.305, -2.435) for i in range(5)] | merge() | mat(dark_trim)
)

_exhaust_tip = cyl(0.046, 0.15, segs=18, axis=z)
  | cut(cyl(0.036, 0.16, segs=14, axis=z), at=(0, 0, -0.02))
  | move(0.50, 0.305, -2.405)
  | mat(chrome)
_exhaust_inner = cyl(0.035, 0.05, segs=14, axis=z) | move(0.50, 0.305, -2.365) | mat(dark_trim)
_exhausts = merge(_exhaust_tip, _exhaust_inner) | mirror(axis=x, keep=true)

# Sleek gloss-black rear trunk lip spoiler with sturdy tapered pedestals
_spoiler_ped = loft([
  [(0.465, 0.940, -2.275), (0.525, 0.940, -2.275), (0.525, 0.940, -2.115), (0.465, 0.940, -2.115)],
  [(0.478, 1.028, -2.248), (0.512, 1.028, -2.248), (0.512, 1.028, -2.165), (0.478, 1.028, -2.165)]
], align=false) | mirror(axis=x, keep=true)
_spoiler = merge(
  box(1.50, 0.028, 0.130) | bevel(all, 0.011, segs=2) | rx(-8) | move(0, 1.032, -2.21),
  _spoiler_ped
) | mat(paint_black)

# --- 5. Cabin / Greenhouse (Straight Flush Windshield & Rear-Window Pillars) ---
_glass_core = loft([
  (-1.42, cab_ring(0.80, 0.72, 0.94, 1.03)),
  (-0.84, cab_ring(0.835, 0.605, 0.93, 1.422)),
  (-0.10, cab_ring(0.840, 0.615, 0.92, 1.442)),
  ( 0.33, cab_ring(0.830, 0.605, 0.90, 1.428)),
  ( 0.91, cab_ring(0.80, 0.72, 0.87, 0.96))
], axis=z, align=false) | smooth(angle=42) | mat(glass_tint)

_roof_cap = loft([
  (-0.89, [(-0.59, 1.404), (0.59, 1.404), (0.57, 1.432), (0.31, 1.448), (0.0, 1.454), (-0.31, 1.448), (-0.57, 1.432)]),
  (-0.81, [(-0.635, 1.418), (0.635, 1.418), (0.615, 1.450), (0.34, 1.474), (0.0, 1.484), (-0.34, 1.474), (-0.615, 1.450)]),
  (-0.10, [(-0.650, 1.428), (0.650, 1.428), (0.630, 1.460), (0.35, 1.486), (0.0, 1.496), (-0.35, 1.486), (-0.630, 1.460)]),
  ( 0.32, [(-0.635, 1.420), (0.635, 1.420), (0.615, 1.452), (0.34, 1.476), (0.0, 1.486), (-0.34, 1.476), (-0.615, 1.452)]),
  ( 0.39, [(-0.59, 1.406), (0.59, 1.406), (0.57, 1.434), (0.31, 1.450), (0.0, 1.456), (-0.31, 1.450), (-0.57, 1.434)])
], axis=z, align=false) | smooth(angle=48) | mat(paint_white)

_roof_rails = box(0.022, 0.014, 1.00)
  | bevel(all, 0.004, segs=1)
  | move(0.575, 1.458, -0.24)
  | mat(dark_trim)
  | mirror(axis=x, keep=true)

# 3-station A-pillars: base skirt into cowl + straight slope proud of windshield (+Z)
_a_pillars = loft([
  [(0.700, 0.900, 0.942), (0.835, 0.900, 0.942), (0.835, 0.900, 0.855), (0.745, 0.900, 0.855)],
  [(0.700, 0.960, 0.942), (0.830, 0.960, 0.942), (0.830, 0.960, 0.855), (0.745, 0.960, 0.855)],
  [(0.558, 1.428, 0.368), (0.625, 1.428, 0.368), (0.632, 1.428, 0.275), (0.565, 1.428, 0.275)]
], align=false) | mat(paint_white) | mirror(axis=x, keep=true)

# Flush lofted B-pillars stopping strictly at window sill and roof rail
_b_pillars = loft([
  [(0.805, 0.945, -0.155), (0.858, 0.945, -0.155), (0.858, 0.945, -0.045), (0.805, 0.945, -0.045)],
  [(0.592, 1.434, -0.155), (0.640, 1.434, -0.155), (0.640, 1.434, -0.045), (0.592, 1.434, -0.045)]
], align=false) | mat(dark_trim) | mirror(axis=x, keep=true)

# 3-station swept C-pillars: base skirt into deck + straight slope proud of rear window (-Z)
_c_pillars = loft([
  [(0.690, 0.955, -1.458), (0.835, 0.955, -1.458), (0.842, 0.955, -1.000), (0.730, 0.955, -1.000)],
  [(0.690, 1.030, -1.458), (0.830, 1.030, -1.458), (0.836, 1.030, -0.975), (0.725, 1.030, -0.975)],
  [(0.542, 1.426, -0.882), (0.628, 1.426, -0.882), (0.634, 1.426, -0.645), (0.558, 1.426, -0.645)]
], align=false) | mat(paint_white) | mirror(axis=x, keep=true)

_win_sill = beam_between((0.865, 0.946, 0.87), (0.865, 0.986, -1.03), 0.032, 0.024)
  | mat(dark_trim)
  | mirror(axis=x, keep=true)

_wipers = merge(
  box(1.50, 0.030, 0.11) | move(0, 0.942, 0.93),
  beam_between((0.06, 0.962, 0.91), (0.58, 1.018, 0.83), 0.015, 0.013),
  beam_between((-0.52, 0.962, 0.91), (-0.02, 1.018, 0.83), 0.015, 0.013)
) | mat(dark_trim)

_side_mirrors = merge(
  beam_between((0.84, 0.945, 0.64), (0.98, 1.005, 0.60), 0.034, 0.040) | mat(dark_trim),
  box(0.165, 0.100, 0.092) | bevel(all, 0.026, segs=2) | move(1.01, 1.015, 0.60) | mat(paint_black),
  box(0.132, 0.072, 0.012) | move(1.01, 1.015, 0.553) | mat(glass_tint)
) | mirror(axis=x, keep=true)

_spotlight = merge(
  beam_between((0.77, 1.01, 0.78), (0.96, 1.11, 0.86), 0.022, 0.022, round=true, segs=10) | mat(dark_trim),
  lathe([
    (0.0,   -0.082),
    (0.036, -0.076),
    (0.068, -0.042),
    (0.080,  0.006),
    (0.082,  0.034),
    (0.070,  0.034),
    (0.0,    0.030)
  ], segs=22, axis=z) | smooth(angle=55) | move(0.97, 1.125, 0.885) | mat(chrome),
  cyl(0.068, 0.014, segs=20, axis=z) | move(0.97, 1.125, 0.922) | mat(headlight_glow)
)

_antennas = merge(
  extrude2d([(-0.74, 1.462), (-0.56, 1.462), (-0.68, 1.540), (-0.75, 1.530)], -0.018, 0.018, axis=x)
    | bevel(sharp, 0.004, segs=1) | mat(paint_black),
  cyl(0.018, 0.020, segs=12) | move(0.32, 1.472, -0.76) | mat(dark_trim) | mirror(axis=x, keep=true),
  cone(0.0065, 0.0025, 0.50, segs=8) | move(0.32, 1.728, -0.76) | mat(dark_trim) | mirror(axis=x, keep=true)
)

# --- 6. Aerodynamic Roof LED Lightbar (seated flush via surface_hit) ---
_lb_z = -0.10
_lb_hit_in  = surface_hit(_roof_cap, (0.48, 2.0, _lb_z), dir=(0, -1, 0), offset=0.0005)
_lb_hit_out = surface_hit(_roof_cap, (0.56, 2.0, _lb_z), dir=(0, -1, 0), offset=0.0005)
_lb_y = _lb_hit_in.pos[1] + 0.095

_lb_pad = extrude2d([
  (0.48, _lb_hit_in.pos[1]),
  (0.56, _lb_hit_out.pos[1]),
  (0.56, _lb_hit_out.pos[1] + 0.024),
  (0.48, _lb_hit_in.pos[1] + 0.024)
], _lb_z - 0.095, _lb_z + 0.095, axis=z) | mat(dark_trim)

_lb_stanchion = extrude2d([
  (0.495, _lb_hit_in.pos[1] + 0.022),
  (0.545, _lb_hit_out.pos[1] + 0.022),
  (0.545, _lb_y - 0.044),
  (0.495, _lb_y - 0.044)
], _lb_z - 0.072, _lb_z + 0.072, axis=z) | bevel(sharp, 0.005, segs=1) | mat(dark_trim)

lightbar = merge(
  _lb_pad | mirror(axis=x, keep=true),
  _lb_stanchion | mirror(axis=x, keep=true),
  box(1.22, 0.026, 0.24) | bevel(all, 0.008, segs=1) | move(0, _lb_y - 0.036, _lb_z) | mat(dark_trim),
  box(1.18, 0.024, 0.22) | bevel(all, 0.009, segs=1) | move(0, _lb_y + 0.044, _lb_z) | mat(dark_trim),
  box(0.22, 0.070, 0.236) | bevel(all, 0.008, segs=1) | move(0, _lb_y + 0.004, _lb_z) | mat(dark_trim),
  box(0.16, 0.044, 0.256) | bevel(all, 0.006, segs=1) | move(0, _lb_y + 0.004, _lb_z) | mat(headlight_glow),
  box(0.45, 0.064, 0.242) | bevel(all, 0.014, segs=2) | move( 0.355, _lb_y + 0.004, _lb_z) | mat(led_red),
  box(0.45, 0.064, 0.242) | bevel(all, 0.014, segs=2) | move(-0.355, _lb_y + 0.004, _lb_z) | mat(led_blue),
  [box(0.015, 0.070, 0.248) | move(0.23 + i * 0.14, _lb_y + 0.004, _lb_z) for i in range(3)]
    | merge() | mat(dark_trim) | mirror(axis=x, keep=true),
  box(0.044, 0.072, 0.232) | bevel(all, 0.012, segs=1) | move(0.602, _lb_y + 0.004, _lb_z) | mat(dark_trim) | mirror(axis=x, keep=true)
)

# --- Assemble Final Clean Parts ---
chassis_body = merge(
  _lower_body,
  _hood_dome,
  _flares,
  _well_liners,
  _underbody,
  _side_stripes,
  _door_badges,
  _handles,
  _front_chin,
  _lower_grille,
  _upper_grille,
  _front_lights,
  _push_bar,
  _rear_lights,
  _rear_plate,
  _rear_diffuser,
  _exhausts,
  _spoiler,
  _glass_core,
  _roof_cap,
  _roof_rails,
  _a_pillars,
  _b_pillars,
  _c_pillars,
  _win_sill,
  _wipers,
  _side_mirrors,
  _spotlight,
  _antennas
)

# GPU-instanced wheels (1 prototype mesh + 1 shared tire texture set across 4 wheels)
wheels = _wheel | instances([
  { pos: ( _track_x, 0,  _front_z), rot: (0,   0, 0) },
  { pos: (-_track_x, 0,  _front_z), rot: (0, 180, 0) },
  { pos: ( _track_x, 0,  _rear_z),  rot: (0,   0, 0) },
  { pos: (-_track_x, 0,  _rear_z),  rot: (0, 180, 0) }
])

# Subtle punctual siren lights layer directly onto default studio lighting rig
siren_r = point_light(color="#ff2020", intensity=1.2, range=3.5, pos=( 0.40, _lb_y + 0.16, _lb_z))
siren_b = point_light(color="#2078ff", intensity=1.2, range=3.5, pos=(-0.40, _lb_y + 0.16, _lb_z))
`,
	},
];
