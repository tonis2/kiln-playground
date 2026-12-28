module viewer;

const ZString PBR_WGSL = `
struct GpuLight {
    pos_type: vec4<f32>,
    dir_range: vec4<f32>,
    color_intensity: vec4<f32>,
    cone_pad: vec4<f32>,
};

struct SceneUniforms {
    view_proj: mat4x4<f32>,
    camera_pos: vec4<f32>,
    env_params: vec4<f32>,
    lights: array<GpuLight, 16>,
};

struct ObjectMatUniforms {
    model: mat4x4<f32>,
    normal_mat: mat4x4<f32>,
    base_color: vec4<f32>,
    emissive_strength: vec4<f32>,
    pbr_params: vec4<f32>,
    ext_params: vec4<f32>,
    sheen_params: vec4<f32>,
    pad0: vec4<f32>,
    pad1: vec4<f32>,
    pad2: vec4<f32>,
};

@group(0) @binding(0) var<uniform> scene: SceneUniforms;

@group(1) @binding(0) var<uniform> obj: ObjectMatUniforms;
@group(1) @binding(1) var mat_sampler: sampler;
@group(1) @binding(2) var base_color_tex: texture_2d<f32>;
@group(1) @binding(3) var mr_tex: texture_2d<f32>;
@group(1) @binding(4) var normal_tex: texture_2d<f32>;
@group(1) @binding(5) var ao_tex: texture_2d<f32>;
@group(1) @binding(6) var emissive_tex: texture_2d<f32>;
@group(1) @binding(7) var transmission_tex: texture_2d<f32>;
@group(1) @binding(8) var clearcoat_tex: texture_2d<f32>;

struct VertexIn {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
    @location(3) tangent: vec4<f32>,
    @location(4) color: vec4<f32>,
};

struct VertexOut {
    @builtin(position) clip_pos: vec4<f32>,
    @location(0) world_pos: vec3<f32>,
    @location(1) world_normal: vec3<f32>,
    @location(2) world_tangent: vec4<f32>,
    @location(3) uv: vec2<f32>,
    @location(4) color: vec4<f32>,
};

const PI: f32 = 3.14159265359;

fn srgb_to_linear(c: vec3<f32>) -> vec3<f32> {
    return pow(max(c, vec3<f32>(0.0)), vec3<f32>(2.2));
}

fn linear_to_srgb(c: vec3<f32>) -> vec3<f32> {
    return pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2));
}

fn aces_tonemap(x: vec3<f32>) -> vec3<f32> {
    let a = 2.51;
    let b = 0.03;
    let c = 2.43;
    let d = 0.59;
    let e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn distribution_ggx(n_dot_h: f32, roughness: f32) -> f32 {
    let a = roughness * roughness;
    let a2 = a * a;
    let denom = (n_dot_h * n_dot_h * (a2 - 1.0) + 1.0);
    return a2 / max(PI * denom * denom, 0.00001);
}

fn geometry_schlick_ggx(n_dot_v: f32, roughness: f32) -> f32 {
    let r = roughness + 1.0;
    let k = (r * r) * 0.125;
    return n_dot_v / max(n_dot_v * (1.0 - k) + k, 0.00001);
}

fn geometry_smith(n_dot_v: f32, n_dot_l: f32, roughness: f32) -> f32 {
    return geometry_schlick_ggx(n_dot_v, roughness) * geometry_schlick_ggx(n_dot_l, roughness);
}

fn fresnel_schlick(cos_theta: f32, f0: vec3<f32>) -> vec3<f32> {
    let om = clamp(1.0 - cos_theta, 0.0, 1.0);
    let om2 = om * om;
    return f0 + (vec3<f32>(1.0) - f0) * (om2 * om2 * om);
}

fn fresnel_schlick_roughness(cos_theta: f32, f0: vec3<f32>, roughness: f32) -> vec3<f32> {
    let om = clamp(1.0 - cos_theta, 0.0, 1.0);
    let om2 = om * om;
    let f90 = max(vec3<f32>(1.0 - roughness), f0);
    return f0 + (f90 - f0) * (om2 * om2 * om);
}

fn softbox(dir: vec3<f32>, center: vec3<f32>, half_cos: f32, roughness: f32) -> f32 {
    let d = dot(dir, center);
    let edge = mix(0.025, 0.55, roughness * roughness);
    return smoothstep(half_cos - edge, half_cos + edge, d);
}

fn eval_studio_env(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
    let up = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    let ground = vec3<f32>(0.09, 0.09, 0.10);
    let horizon = vec3<f32>(0.30, 0.31, 0.34);
    let sky = vec3<f32>(0.54, 0.58, 0.65);
    var env = mix(mix(ground, horizon, smoothstep(0.0, 0.5, up)), sky, smoothstep(0.5, 1.0, up));

    let sharp = max(1.0 - roughness, 0.0);
    let gloss = sharp * sharp;

    let horiz_band = exp(-dir.y * dir.y * mix(4.0, 22.0, gloss));
    let az_var = 0.55 + 0.45 * sin(dir.x * 3.14159 + 0.6) * cos(dir.z * 2.2);
    env = env + vec3<f32>(0.34, 0.33, 0.32) * horiz_band * az_var * mix(0.15, 0.85, sharp);

    let key_dir = normalize(vec3<f32>(0.52, 0.56, 0.64));
    let key_box = softbox(dir, key_dir, 0.86, roughness) * mix(0.28, 2.4, gloss)
        + pow(max(dot(dir, key_dir), 0.0001), mix(4.0, 96.0, gloss)) * mix(0.18, 2.8, gloss);
    env = env + vec3<f32>(1.0, 0.96, 0.88) * key_box;

    let fill_dir = normalize(vec3<f32>(-0.66, 0.36, 0.66));
    env = env + vec3<f32>(0.76, 0.86, 1.0) * softbox(dir, fill_dir, 0.84, roughness) * mix(0.20, 1.65, gloss);

    let top_dir = normalize(vec3<f32>(-0.08, 0.96, 0.25));
    env = env + vec3<f32>(0.98, 0.97, 0.96) * softbox(dir, top_dir, 0.82, roughness) * mix(0.22, 1.9, gloss);

    let rim_dir = normalize(vec3<f32>(-0.45, 0.48, -0.75));
    env = env + vec3<f32>(0.82, 0.90, 1.0) * softbox(dir, rim_dir, 0.85, roughness) * mix(0.15, 1.5, gloss);

    let bounce_dir = normalize(vec3<f32>(0.22, -0.18, 0.95));
    env = env + vec3<f32>(0.95, 0.88, 0.78) * softbox(dir, bounce_dir, 0.78, roughness) * mix(0.12, 0.72, gloss);

    return env;
}

@vertex
fn vs_main(in: VertexIn) -> VertexOut {
    var out: VertexOut;
    let world_pos = obj.model * vec4<f32>(in.pos, 1.0);
    out.clip_pos = scene.view_proj * world_pos;
    out.world_pos = world_pos.xyz;
    let n = (obj.normal_mat * vec4<f32>(in.normal, 0.0)).xyz;
    out.world_normal = select(vec3<f32>(0.0, 1.0, 0.0), normalize(n), dot(n, n) > 1e-8);
    let t = (obj.model * vec4<f32>(in.tangent.xyz, 0.0)).xyz;
    out.world_tangent = vec4<f32>(select(vec3<f32>(1.0, 0.0, 0.0), normalize(t), dot(t, t) > 1e-8), in.tangent.w);
    out.uv = in.uv;
    out.color = in.color;
    return out;
}

@fragment
fn fs_main(in: VertexOut, @builtin(front_facing) is_front: bool) -> @location(0) vec4<f32> {
    let flags = u32(obj.pbr_params.w + 0.5);
    let is_unlit = (flags & 1u) != 0u;
    let has_normal_map = (flags & 2u) != 0u;
    let is_mask = (flags & 4u) != 0u;
    let is_double_sided = (flags & 8u) != 0u;

    let base_sample = textureSample(base_color_tex, mat_sampler, in.uv);
    let base_lin = srgb_to_linear(base_sample.rgb) * obj.base_color.rgb * in.color.rgb;
    var alpha = base_sample.a * obj.base_color.a * in.color.a;

    if (is_mask && alpha < obj.pbr_params.z) {
        discard;
    }

    let mr_sample = textureSample(mr_tex, mat_sampler, in.uv);
    let metallic = clamp(obj.pbr_params.x * mr_sample.b, 0.0, 1.0);
    let roughness = clamp(obj.pbr_params.y * mr_sample.g, 0.045, 1.0);
    let ao = clamp(textureSample(ao_tex, mat_sampler, in.uv).r, 0.0, 1.0);
    let emissive = srgb_to_linear(textureSample(emissive_tex, mat_sampler, in.uv).rgb) * obj.emissive_strength.rgb * obj.emissive_strength.w;

    var n = normalize(in.world_normal);
    if (!is_front) {
        n = -n;
    }
    if (has_normal_map) {
        let nm = textureSample(normal_tex, mat_sampler, in.uv).xyz * 2.0 - 1.0;
        let t_raw = in.world_tangent.xyz - n * dot(n, in.world_tangent.xyz);
        var t = vec3<f32>(1.0, 0.0, 0.0);
        if (dot(t_raw, t_raw) > 1e-6) {
            t = normalize(t_raw);
        } else {
            let helper = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(n.y) > 0.99);
            t = normalize(cross(helper, n));
        }
        let b_sign_raw = select(1.0, in.world_tangent.w, abs(in.world_tangent.w) > 0.5);
        let b_sign = select(-b_sign_raw, b_sign_raw, is_front);
        let b = cross(n, t) * b_sign;
        n = normalize(t * nm.x + b * nm.y + n * nm.z);
    }

    let shading_mode = i32(scene.env_params.y + 0.5);
    if (shading_mode == 1) {
        return vec4<f32>(linear_to_srgb(base_lin), 1.0);
    }
    if (shading_mode == 2) {
        return vec4<f32>(n * 0.5 + 0.5, 1.0);
    }
    if (shading_mode == 3) {
        return vec4<f32>(vec3<f32>(roughness), 1.0);
    }
    if (shading_mode == 4) {
        return vec4<f32>(vec3<f32>(metallic), 1.0);
    }
    if (shading_mode == 5) {
        return vec4<f32>(vec3<f32>(ao), 1.0);
    }

    if (is_unlit) {
        let lit = aces_tonemap((base_lin + emissive) * scene.camera_pos.w);
        return vec4<f32>(linear_to_srgb(lit), alpha);
    }

    let v = normalize(scene.camera_pos.xyz - in.world_pos);
    let n_dot_v = max(dot(n, v), 0.001);
    let ior = max(obj.ext_params.w, 1.0);
    let f0_dielectric_val = pow((ior - 1.0) / (ior + 1.0), 2.0);
    let f0 = mix(vec3<f32>(f0_dielectric_val), base_lin, metallic);

    let cc_sample = textureSample(clearcoat_tex, mat_sampler, in.uv);
    let clearcoat = clamp(obj.ext_params.x * cc_sample.r, 0.0, 1.0);
    let cc_rough = clamp(obj.ext_params.y * cc_sample.g, 0.045, 1.0);
    let tv_sample = textureSample(transmission_tex, mat_sampler, in.uv);
    let transmission = clamp(obj.ext_params.z * tv_sample.r, 0.0, 1.0);
    let vol_color = obj.pad0.rgb;
    let thickness = obj.pad0.w * tv_sample.g;
    let atten_dist = obj.pad1.x;
    let dispersion = obj.pad1.y;
    var vol_atten = vol_color;
    if (thickness > 1e-5 && atten_dist > 1e-5) {
        let optical_depth = min(thickness / atten_dist, 8.0);
        vol_atten = pow(clamp(vol_color, vec3<f32>(0.002), vec3<f32>(1.0)), vec3<f32>(optical_depth * 0.55));
    }
    let gem_factor = clamp((ior - 1.48) / 0.32, 0.0, 1.0);
    let body_tint = base_lin * mix(vec3<f32>(1.0), vol_atten, 0.72);
    let refr_g = refract(-v, n, 1.0 / ior);
    let back_n = normalize(vec3<f32>(-n.x, -n.y * 0.6 + 0.55, -n.z));
    let bounce_g = reflect(refr_g, back_n);
    let sheen_color = obj.sheen_params.rgb;
    let sheen_rough = clamp(obj.sheen_params.w, 0.05, 1.0);

    var lo = vec3<f32>(0.0);
    let light_count = min(i32(scene.env_params.z + 0.5), 16);
    for (var i: i32 = 0; i < light_count; i = i + 1) {
        let light = scene.lights[i];
        let l_type = i32(light.pos_type.w + 0.5);
        let l_range = light.dir_range.w;
        var l = vec3<f32>(0.0, 1.0, 0.0);
        var atten = 1.0;

        if (l_type == 0) {
            l = normalize(-light.dir_range.xyz);
        } else {
            let to_light = light.pos_type.xyz - in.world_pos;
            let dist_sq = max(dot(to_light, to_light), 0.0004);
            let dist = sqrt(dist_sq);
            l = to_light / dist;
            atten = 1.0 / dist_sq;
            if (l_range > 0.0) {
                let d_over_r = dist / l_range;
                let w = clamp(1.0 - d_over_r * d_over_r * d_over_r * d_over_r, 0.0, 1.0);
                atten = atten * w * w;
            }
            if (l_type == 2) {
                let spot_dir = normalize(light.dir_range.xyz);
                let cd = dot(spot_dir, -l);
                let cos_inner = light.cone_pad.x;
                let cos_outer = light.cone_pad.y;
                let cone = clamp((cd - cos_outer) / max(cos_inner - cos_outer, 0.0001), 0.0, 1.0);
                atten = atten * cone * cone;
            }
        }

        if (atten <= 0.00001) {
            continue;
        }
        let n_dot_l = max(dot(n, l), 0.0);
        let radiance = light.color_intensity.rgb * light.color_intensity.w * atten;

        if (n_dot_l > 0.0) {
            let h = normalize(v + l);
            let n_dot_h = max(dot(n, h), 0.0);
            let h_dot_v = max(dot(h, v), 0.0);

            let direct_rough = max(roughness, 0.075);
            let ndf = distribution_ggx(n_dot_h, direct_rough);
            let g = geometry_smith(n_dot_v, n_dot_l, direct_rough);
            let f = fresnel_schlick(h_dot_v, f0);
            let spec = (ndf * g * f) / max(4.0 * n_dot_v * n_dot_l, 0.0001);
            let kd = (vec3<f32>(1.0) - f) * (1.0 - metallic) * (1.0 - transmission);
            var contrib = (kd * base_lin / PI + spec) * radiance * n_dot_l;

            if (clearcoat > 0.001) {
                let cc_f = fresnel_schlick(h_dot_v, vec3<f32>(0.04));
                let cc_ndf = distribution_ggx(n_dot_h, cc_rough);
                let cc_g = geometry_smith(n_dot_v, n_dot_l, cc_rough);
                let cc_spec = (cc_ndf * cc_g * cc_f) / max(4.0 * n_dot_v * n_dot_l, 0.0001);
                contrib = contrib * (1.0 - clearcoat * cc_f) + cc_spec * clearcoat * radiance * n_dot_l;
            }

            if (dot(sheen_color, sheen_color) > 0.0001) {
                let rim = pow(clamp(1.0 - h_dot_v, 0.0001, 1.0), mix(5.0, 2.0, sheen_rough));
                contrib = contrib + sheen_color * rim * radiance * n_dot_l * 0.35;
            }

            lo = lo + contrib;
        }

        if (transmission > 0.001) {
            let blv = max(dot(-l, v), 0.0);
            let back_scatter = blv * blv * blv * 0.45 + 0.15 * max(dot(-n, l), 0.0);
            let bg_l = dot(bounce_g, l);
            let pav_glint = select(0.0, pow(max(bg_l, 0.0001), mix(6.0, 28.0, 1.0 - roughness)), bg_l > 0.0);
            let crown_glow = n_dot_l * 0.28 * gem_factor;
            lo = lo + body_tint * radiance * (back_scatter + (pav_glint * 1.45 + crown_glow) * gem_factor) * transmission * (1.0 - metallic);
        }
    }

    let env_strength = scene.env_params.x;
    let r = reflect(-v, n);
    let f_env = fresnel_schlick_roughness(n_dot_v, f0, roughness);
    let kd_env = (vec3<f32>(1.0) - f_env) * (1.0 - metallic) * (1.0 - transmission);
    let diff_ibl = eval_studio_env(n, 1.0) * base_lin * kd_env;
    let spec_ao = clamp(pow(max(n_dot_v + ao, 0.0001), exp2(-16.0 * roughness - 1.0)) - 1.0 + ao, 0.0, 1.0);
    let spec_occ = mix(spec_ao, 1.0, transmission * 0.85);
    let spec_ibl = eval_studio_env(r, roughness) * f_env * (1.0 - roughness * 0.35);
    var ambient = (diff_ibl * ao + spec_ibl * spec_occ) * env_strength;

    if (clearcoat > 0.001) {
        let cc_f_env = fresnel_schlick_roughness(n_dot_v, vec3<f32>(0.04), cc_rough);
        ambient = ambient * (1.0 - clearcoat * cc_f_env) + eval_studio_env(r, cc_rough) * cc_f_env * clearcoat * env_strength * spec_ao;
    }

    if (transmission > 0.001) {
        let fres = fresnel_schlick_roughness(n_dot_v, vec3<f32>(f0_dielectric_val), roughness).x;
        let tint_lum = dot(vol_atten, vec3<f32>(0.2126, 0.7152, 0.0722));
        let refr_rough = roughness * 0.5;
        var env_refr = eval_studio_env(refr_g, refr_rough);
        var env_bounce = eval_studio_env(bounce_g, refr_rough);
        if (dispersion > 0.001) {
            let delta = min(dispersion * (ior - 1.0) * 0.12, 0.25);
            let ior_r = max(1.01, ior - delta);
            let ior_b = ior + delta;
            let refr_r = refract(-v, n, 1.0 / ior_r);
            let refr_b = refract(-v, n, 1.0 / ior_b);
            let bounce_r = reflect(refr_r, back_n);
            let bounce_b = reflect(refr_b, back_n);
            env_refr = vec3<f32>(
                eval_studio_env(refr_r, refr_rough).x,
                env_refr.y,
                eval_studio_env(refr_b, refr_rough).z,
            );
            env_bounce = vec3<f32>(
                eval_studio_env(bounce_r, refr_rough).x,
                env_bounce.y,
                eval_studio_env(bounce_b, refr_rough).z,
            );
        }
        let internal_env = mix(env_refr, env_refr * 0.45 + env_bounce * 1.15, gem_factor);
        let trans_col = internal_env * body_tint * (1.0 - fres) * (1.0 - metallic);
        lo = lo + trans_col * transmission * max(env_strength, 0.35);
        let vol_alpha = clamp(fres * 0.85 + (1.0 - tint_lum) * 0.75 + 0.14, 0.18, 0.96);
        alpha = mix(alpha, vol_alpha, transmission);
    }

    let color_lin = (ambient + lo + emissive) * scene.camera_pos.w;
    let mapped = aces_tonemap(color_lin);
    return vec4<f32>(linear_to_srgb(mapped), alpha);
}
`;

const ZString LINE_WGSL = `
struct GpuLight {
    pos_type: vec4<f32>,
    dir_range: vec4<f32>,
    color_intensity: vec4<f32>,
    cone_pad: vec4<f32>,
};

struct SceneUniforms {
    view_proj: mat4x4<f32>,
    camera_pos: vec4<f32>,
    env_params: vec4<f32>,
    lights: array<GpuLight, 16>,
};

@group(0) @binding(0) var<uniform> scene: SceneUniforms;

struct VertexIn {
    @location(0) pos: vec3<f32>,
    @location(1) color: vec4<f32>,
};

struct VertexOut {
    @builtin(position) clip_pos: vec4<f32>,
    @location(0) color: vec4<f32>,
};

@vertex
fn vs_main(in: VertexIn) -> VertexOut {
    var out: VertexOut;
    out.clip_pos = scene.view_proj * vec4<f32>(in.pos, 1.0);
    out.color = in.color;
    return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
    return in.color;
}
`;
