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
    return f0 + (vec3<f32>(1.0) - f0) * pow(clamp(1.0 - cos_theta, 0.0, 1.0), 5.0);
}

fn eval_studio_env(dir: vec3<f32>, roughness: f32) -> vec3<f32> {
    let up = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    let ground = vec3<f32>(0.07, 0.075, 0.09);
    let horizon = vec3<f32>(0.24, 0.27, 0.34);
    let sky = vec3<f32>(0.50, 0.58, 0.72);
    let hemi = mix(mix(ground, horizon, smoothstep(0.0, 0.5, up)), sky, smoothstep(0.5, 1.0, up));

    let sharp = max(1.0 - roughness, 0.0);
    let key_dir = normalize(vec3<f32>(0.55, 0.72, 0.42));
    let rim_dir = normalize(vec3<f32>(-0.65, 0.35, -0.65));
    let key_spec = pow(max(dot(dir, key_dir), 0.0), mix(3.0, 48.0, sharp * sharp)) * mix(0.25, 1.35, sharp);
    let rim_spec = pow(max(dot(dir, rim_dir), 0.0), mix(2.0, 24.0, sharp * sharp)) * mix(0.15, 0.70, sharp);
    return hemi + vec3<f32>(1.0, 0.96, 0.90) * key_spec + vec3<f32>(0.55, 0.72, 1.0) * rim_spec;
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
    if (is_double_sided && !is_front) {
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
        let b_sign = select(1.0, in.world_tangent.w, abs(in.world_tangent.w) > 0.5);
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
    let transmission = clamp(obj.ext_params.z * textureSample(transmission_tex, mat_sampler, in.uv).r, 0.0, 1.0);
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

        let n_dot_l = max(dot(n, l), 0.0);
        if (n_dot_l <= 0.0 || atten <= 0.00001) {
            continue;
        }
        let h = normalize(v + l);
        let n_dot_h = max(dot(n, h), 0.0);
        let h_dot_v = max(dot(h, v), 0.0);
        let radiance = light.color_intensity.rgb * light.color_intensity.w * atten;

        let ndf = distribution_ggx(n_dot_h, roughness);
        let g = geometry_smith(n_dot_v, n_dot_l, roughness);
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
            let rim = pow(clamp(1.0 - h_dot_v, 0.0, 1.0), mix(5.0, 2.0, sheen_rough));
            contrib = contrib + sheen_color * rim * radiance * n_dot_l * 0.35;
        }

        if (transmission > 0.001) {
            let vol_tint = obj.pad0.rgb;
            let scatter = pow(max(dot(-l, v), 0.0), 3.0) * 0.45 + 0.15 * max(dot(-n, l), 0.0);
            lo = lo + base_lin * vol_tint * radiance * scatter * transmission;
        }

        lo = lo + contrib;
    }

    let env_strength = scene.env_params.x;
    let r = reflect(-v, n);
    let f_env = fresnel_schlick(n_dot_v, f0);
    let kd_env = (vec3<f32>(1.0) - f_env) * (1.0 - metallic) * (1.0 - transmission);
    let diff_ibl = eval_studio_env(n, 1.0) * base_lin * kd_env;
    let spec_ibl = eval_studio_env(r, roughness) * f_env * (1.0 - roughness * 0.45) * mix(1.0, 0.55, transmission);
    var ambient = (diff_ibl + spec_ibl) * ao * env_strength;

    if (clearcoat > 0.001) {
        let cc_f_env = fresnel_schlick(n_dot_v, vec3<f32>(0.04));
        ambient = ambient * (1.0 - clearcoat * cc_f_env) + eval_studio_env(r, cc_rough) * cc_f_env * clearcoat * env_strength * ao;
    }

    if (transmission > 0.001) {
        let fres = fresnel_schlick(n_dot_v, vec3<f32>(f0_dielectric_val)).x;
        let vol_tint = obj.pad0.rgb;
        let tint_lum = dot(vol_tint, vec3<f32>(0.2126, 0.7152, 0.0722));
        let refr_env = eval_studio_env(refract(-v, n, 1.0 / ior), roughness * 0.35);
        let deep_tint = mix(base_lin * vol_tint, vol_tint * vol_tint, 0.55 * (1.0 - tint_lum));
        let trans_col = refr_env * deep_tint * mix(0.85, 1.25, 1.0 - tint_lum);
        lo = lo + trans_col * transmission * env_strength;
        let vol_alpha = clamp(fres * 0.85 + (1.0 - tint_lum) * 0.78 + 0.16, 0.18, 0.96);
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
