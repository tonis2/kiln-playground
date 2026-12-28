module viewer;

import std::collections::list;
import std::collections::map;
import std::collections::object;
import std::core::mem;
import std::encoding::json;
import std::math;
import gltf;
import image;
import ktx::basis;
import ktx::codec;
import ktx::container;
import ktx::util;

excuse SCENE_LOAD_FAILED;

// ----------------------------------------------------------------
// Column-major 4x4 matrix helpers (matching WGSL mat4x4<f32> directly)
// ----------------------------------------------------------------

struct ColMat4
{
	float[16] m;
}

fn ColMat4 mat4_identity()
{
	return {
		.m = {
			1, 0, 0, 0,
			0, 1, 0, 0,
			0, 0, 1, 0,
			0, 0, 0, 1,
		}
	};
}

fn ColMat4 mat4_mul(ColMat4 a, ColMat4 b)
{
	ColMat4 out;
	for (sz c = 0; c < 4; c++)
	{
		for (sz r = 0; r < 4; r++)
		{
			float sum = 0.0f;
			for (sz k = 0; k < 4; k++)
			{
				sum += a.m[k * 4 + r] * b.m[c * 4 + k];
			}
			out.m[c * 4 + r] = sum;
		}
	}
	return out;
}

fn float[<3>] mat4_mul_point(ColMat4 a, float[<3>] p)
{
	return {
		a.m[0] * p.x + a.m[4] * p.y + a.m[8] * p.z + a.m[12],
		a.m[1] * p.x + a.m[5] * p.y + a.m[9] * p.z + a.m[13],
		a.m[2] * p.x + a.m[6] * p.y + a.m[10] * p.z + a.m[14],
	};
}

fn float[<3>] mat4_mul_dir(ColMat4 a, float[<3>] d)
{
	return {
		a.m[0] * d.x + a.m[4] * d.y + a.m[8] * d.z,
		a.m[1] * d.x + a.m[5] * d.y + a.m[9] * d.z,
		a.m[2] * d.x + a.m[6] * d.y + a.m[10] * d.z,
	};
}

fn float[<4>] quat_normalize(float[<4>] q)
{
	float len_sq = q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w;
	if (len_sq < 1e-10f) return { 0, 0, 0, 1 };
	float inv = 1.0f / math::sqrt(len_sq);
	return q * inv;
}

fn float[<4>] quat_conj(float[<4>] q)
{
	return { -q.x, -q.y, -q.z, q.w };
}

fn float[<4>] quat_mul(float[<4>] a, float[<4>] b)
{
	return {
		a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
		a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
		a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
		a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
	};
}

fn float[<4>] quat_slerp(float[<4>] a, float[<4>] b, float t)
{
	float[<4>] q1 = quat_normalize(a);
	float[<4>] q2 = quat_normalize(b);
	float dot = q1.x * q2.x + q1.y * q2.y + q1.z * q2.z + q1.w * q2.w;
	if (dot < 0.0f)
	{
		q2 = -q2;
		dot = -dot;
	}
	if (dot > 0.9995f)
	{
		return quat_normalize(q1 + (q2 - q1) * t);
	}
	float theta = math::acos(math::clamp(dot, -1.0f, 1.0f));
	float sin_t = math::sin(theta);
	float wa = math::sin((1.0f - t) * theta) / sin_t;
	float wb = math::sin(t * theta) / sin_t;
	return q1 * wa + q2 * wb;
}

fn ColMat4 mat4_from_trs(float[<3>] t, float[<4>] r_in, float[<3>] s)
{
	float[<4>] q = quat_normalize(r_in);
	float xx = q.x * q.x;
	float yy = q.y * q.y;
	float zz = q.z * q.z;
	float xy = q.x * q.y;
	float xz = q.x * q.z;
	float yz = q.y * q.z;
	float wx = q.w * q.x;
	float wy = q.w * q.y;
	float wz = q.w * q.z;

	return {
		.m = {
			(1.0f - 2.0f * (yy + zz)) * s.x,
			(2.0f * (xy + wz)) * s.x,
			(2.0f * (xz - wy)) * s.x,
			0.0f,

			(2.0f * (xy - wz)) * s.y,
			(1.0f - 2.0f * (xx + zz)) * s.y,
			(2.0f * (yz + wx)) * s.y,
			0.0f,

			(2.0f * (xz + wy)) * s.z,
			(2.0f * (yz - wx)) * s.z,
			(1.0f - 2.0f * (xx + yy)) * s.z,
			0.0f,

			t.x, t.y, t.z, 1.0f,
		}
	};
}

fn ColMat4 mat4_normal_matrix(ColMat4 m)
{
	// Inverse-transpose of upper-left 3x3 placed into a column-major 4x4.
	float a00 = m.m[0]; float a01 = m.m[4]; float a02 = m.m[8];
	float a10 = m.m[1]; float a11 = m.m[5]; float a12 = m.m[9];
	float a20 = m.m[2]; float a21 = m.m[6]; float a22 = m.m[10];

	float c00 = a11 * a22 - a12 * a21;
	float c01 = -(a10 * a22 - a12 * a20);
	float c02 = a10 * a21 - a11 * a20;

	float c10 = -(a01 * a22 - a02 * a21);
	float c11 = a00 * a22 - a02 * a20;
	float c12 = -(a00 * a21 - a01 * a20);

	float c20 = a01 * a12 - a02 * a11;
	float c21 = -(a00 * a12 - a02 * a10);
	float c22 = a00 * a11 - a01 * a10;

	float det = a00 * c00 + a01 * c01 + a02 * c02;
	if (math::abs(det) < 1e-10f) return mat4_identity();
	float inv = 1.0f / det;

	return {
		.m = {
			c00 * inv, c10 * inv, c20 * inv, 0,
			c01 * inv, c11 * inv, c21 * inv, 0,
			c02 * inv, c12 * inv, c22 * inv, 0,
			0, 0, 0, 1,
		}
	};
}

fn ColMat4 mat4_inverse(ColMat4 src)
{
	float[16] m = src.m;
	float[16] inv;

	inv[0] = m[5]*m[10]*m[15] - m[5]*m[11]*m[14] - m[9]*m[6]*m[15] + m[9]*m[7]*m[14] + m[13]*m[6]*m[11] - m[13]*m[7]*m[10];
	inv[4] = -m[4]*m[10]*m[15] + m[4]*m[11]*m[14] + m[8]*m[6]*m[15] - m[8]*m[7]*m[14] - m[12]*m[6]*m[11] + m[12]*m[7]*m[10];
	inv[8] = m[4]*m[9]*m[15] - m[4]*m[11]*m[13] - m[8]*m[5]*m[15] + m[8]*m[7]*m[13] + m[12]*m[5]*m[11] - m[12]*m[7]*m[9];
	inv[12] = -m[4]*m[9]*m[14] + m[4]*m[10]*m[13] + m[8]*m[5]*m[14] - m[8]*m[6]*m[13] - m[12]*m[5]*m[10] + m[12]*m[6]*m[9];
	inv[1] = -m[1]*m[10]*m[15] + m[1]*m[11]*m[14] + m[9]*m[2]*m[15] - m[9]*m[3]*m[14] - m[13]*m[2]*m[11] + m[13]*m[3]*m[10];
	inv[5] = m[0]*m[10]*m[15] - m[0]*m[11]*m[14] - m[8]*m[2]*m[15] + m[8]*m[3]*m[14] + m[12]*m[2]*m[11] - m[12]*m[3]*m[10];
	inv[9] = -m[0]*m[9]*m[15] + m[0]*m[11]*m[13] + m[8]*m[1]*m[15] - m[8]*m[3]*m[13] - m[12]*m[1]*m[11] + m[12]*m[3]*m[9];
	inv[13] = m[0]*m[9]*m[14] - m[0]*m[10]*m[13] - m[8]*m[1]*m[14] + m[8]*m[2]*m[13] + m[12]*m[1]*m[10] - m[12]*m[2]*m[9];
	inv[2] = m[1]*m[6]*m[15] - m[1]*m[7]*m[14] - m[5]*m[2]*m[15] + m[5]*m[3]*m[14] + m[13]*m[2]*m[7] - m[13]*m[3]*m[6];
	inv[6] = -m[0]*m[6]*m[15] + m[0]*m[7]*m[14] + m[4]*m[2]*m[15] - m[4]*m[3]*m[14] - m[12]*m[2]*m[7] + m[12]*m[3]*m[6];
	inv[10] = m[0]*m[5]*m[15] - m[0]*m[7]*m[13] - m[4]*m[1]*m[15] + m[4]*m[3]*m[13] + m[12]*m[1]*m[7] - m[12]*m[3]*m[5];
	inv[14] = -m[0]*m[5]*m[14] + m[0]*m[6]*m[13] + m[4]*m[1]*m[14] - m[4]*m[2]*m[13] - m[12]*m[1]*m[6] + m[12]*m[2]*m[5];
	inv[3] = -m[1]*m[6]*m[11] + m[1]*m[7]*m[10] + m[5]*m[2]*m[11] - m[5]*m[3]*m[10] - m[9]*m[2]*m[7] + m[9]*m[3]*m[6];
	inv[7] = m[0]*m[6]*m[11] - m[0]*m[7]*m[10] - m[4]*m[2]*m[11] + m[4]*m[3]*m[10] + m[8]*m[2]*m[7] - m[8]*m[3]*m[6];
	inv[11] = -m[0]*m[5]*m[11] + m[0]*m[7]*m[9] + m[4]*m[1]*m[11] - m[4]*m[3]*m[9] - m[8]*m[1]*m[7] + m[8]*m[3]*m[5];
	inv[15] = m[0]*m[5]*m[10] - m[0]*m[6]*m[9] - m[4]*m[1]*m[10] + m[4]*m[2]*m[9] + m[8]*m[1]*m[6] - m[8]*m[2]*m[5];

	float det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
	if (math::abs(det) < 1e-10f) return mat4_identity();
	float d = 1.0f / det;
	for (sz i = 0; i < 16; i++) inv[i] *= d;
	return { .m = inv };
}

fn ColMat4 mat4_perspective_wgpu(float fovy_rad, float aspect, float z_near, float z_far)
{
	float f = 1.0f / math::tan(fovy_rad * 0.5f);
	float nf = 1.0f / (z_near - z_far);
	return {
		.m = {
			f / aspect, 0, 0, 0,
			0, f, 0, 0,
			0, 0, z_far * nf, -1,
			0, 0, z_far * z_near * nf, 0,
		}
	};
}

fn ColMat4 mat4_look_at(float[<3>] eye, float[<3>] target, float[<3>] up)
{
	float[<3>] z = (eye - target).normalize();
	float[<3>] x = up.cross(z).normalize();
	float[<3>] y = z.cross(x);
	return {
		.m = {
			x.x, y.x, z.x, 0,
			x.y, y.y, z.y, 0,
			x.z, y.z, z.z, 0,
			-x.dot(eye), -y.dot(eye), -z.dot(eye), 1,
		}
	};
}

// ----------------------------------------------------------------
// Scene types
// ----------------------------------------------------------------

const uint MAT_FLAG_UNLIT        = 1u << 0;
const uint MAT_FLAG_NORMAL_MAP   = 1u << 1;
const uint MAT_FLAG_MASK         = 1u << 2;
const uint MAT_FLAG_DOUBLE_SIDED = 1u << 3;

struct PbrVertex
{
	float[3] pos;
	float[3] normal;
	float[2] uv;
	float[4] tangent;
	float[4] color;
}

struct LineVertex
{
	float[3] pos;
	float[4] color;
}

struct SkinVert
{
	ushort[4] joints;
	float[4] weights;
}

struct SceneTexture
{
	uint width;
	uint height;
	char[] rgba;
}

struct SceneMaterial
{
	float[4] base_color;
	float[3] emissive;
	float emissive_strength;
	float metallic;
	float roughness;
	float alpha_cutoff;
	float clearcoat_factor;
	float clearcoat_roughness;
	float transmission_factor;
	float ior;
	float[3] sheen_color;
	float sheen_roughness;
	float[3] volume_attenuation;
	float volume_thickness;
	float volume_attenuation_dist;
	float dispersion;
	uint flags;
	bool transparent;
	int base_color_tex;
	int mr_tex;
	int normal_tex;
	int ao_tex;
	int emissive_tex;
	int transmission_tex;
	int clearcoat_tex;
}

struct SceneMeshPrim
{
	PbrVertex[] base_verts;
	PbrVertex[] skinned_verts;
	SkinVert[] skin_verts;
	uint[] indices;
	int material_idx;
	float[<3>] aabb_min;
	float[<3>] aabb_max;
	bool has_skin;
}

struct SceneDraw
{
	sz node_idx;
	sz prim_idx;
	bool has_inst_xform;
	ColMat4 inst_mat;
}

struct SceneNode
{
	String name;
	int parent;
	bool has_raw_matrix;
	ColMat4 raw_matrix;
	float[<3>] base_t;
	float[<4>] base_r;
	float[<3>] base_s;
	float[<3>] anim_t;
	float[<4>] anim_r;
	float[<3>] anim_s;
	bool phys_override;
	float[<3>] phys_t;
	float[<4>] phys_r;
	ColMat4 local_mat;
	ColMat4 world_mat;
	int skin_idx;
	bool visible;
}

struct SceneSkin
{
	sz[] joint_nodes;
	ColMat4[] inverse_binds;
	ColMat4[] joint_mats;
}

enum AnimTargetProp : char
{
	TRANSLATION,
	ROTATION,
	SCALE,
}

enum AnimInterp : char
{
	LINEAR,
	STEP,
	CUBICSPLINE,
}

struct SceneAnimChannel
{
	sz target_node;
	AnimTargetProp prop;
	AnimInterp interp;
	float[] times;
	float[<4>][] values;
}

struct SceneAnim
{
	float duration;
	List {SceneAnimChannel} channels;
}

constset SceneLightKind : inline uint
{
	DIRECTIONAL = 0,
	POINT       = 1,
	SPOT        = 2,
}

struct SceneLight
{
	sz node_idx;
	SceneLightKind kind;
	float[3] color;
	float intensity;
	float range;
	float inner_cone_cos;
	float outer_cone_cos;
}

enum ColliderShapeKind : char
{
	BOX,
	SPHERE,
	CAPSULE,
	CYLINDER,
	CONVEX,
	MESH,
}

struct WireEdge @local
{
	uint a;
	uint b;
	float[<3>] n0;
	float[<3>] n1;
	char face_count;
}

struct SceneCollider
{
	sz node_idx;
	sz physics_node_idx;
	float[<3>] local_offset;
	float[<4>] local_rot;
	ColliderShapeKind shape;
	float[<3>] size;
	float radius;
	float height;
	float[<3>][] mesh_verts; // owned by Scene, centered at collider local COM
	uint[] mesh_indices;     // owned by Scene, 3 indices per triangle
	uint[] wire_edges;       // owned by Scene, 2 vertex indices per edge
	bool is_trigger;
	bool has_motion;
	bool is_kinematic;
	bool force_static;
	bool has_custom_restitution;
	float restitution;
	bool has_custom_friction;
	float friction;
	float mass;
	float linear_dampening;
	float angular_dampening;
	float[<3>] init_vel;
	float[<3>] init_ang_vel;
}

struct Scene
{
	Allocator allocator;
	List {SceneTexture} textures;
	List {SceneMaterial} materials;
	List {SceneMeshPrim} prims;
	List {SceneDraw} draws;
	List {SceneNode} nodes;
	List {SceneSkin} skins;
	List {SceneAnim} anims;
	List {SceneLight} lights;
	List {SceneCollider} colliders;
	float[<3>] bounds_min;
	float[<3>] bounds_max;
	float floor_y;
	bool has_bounds;
	uint total_verts;
	uint total_tris;
}

fn void Scene.init(&self, Allocator allocator)
{
	self.allocator = allocator;
	self.textures.init(allocator);
	self.materials.init(allocator);
	self.prims.init(allocator);
	self.draws.init(allocator);
	self.nodes.init(allocator);
	self.skins.init(allocator);
	self.anims.init(allocator);
	self.lights.init(allocator);
	self.colliders.init(allocator);
	self.bounds_min = { -0.5, 0.0, -0.5 };
	self.bounds_max = { 0.5, 1.0, 0.5 };
	self.floor_y = 0.0f;
	self.has_bounds = false;
	self.total_verts = 0;
	self.total_tris = 0;
}

fn void Scene.release_texture_pixels(&self)
{
	foreach (&t : self.textures)
	{
		if (t.rgba.len > 0)
		{
			alloc::free(self.allocator, t.rgba);
			t.rgba = {};
		}
	}
}

fn void Scene.free(&self)
{
	foreach (&t : self.textures)
	{
		if (t.rgba.len > 0) alloc::free(self.allocator, t.rgba);
	}
	self.textures.free();
	self.materials.free();

	foreach (&p : self.prims)
	{
		if (p.base_verts.len > 0) alloc::free(self.allocator, p.base_verts);
		if (p.skinned_verts.len > 0) alloc::free(self.allocator, p.skinned_verts);
		if (p.skin_verts.len > 0) alloc::free(self.allocator, p.skin_verts);
		if (p.indices.len > 0) alloc::free(self.allocator, p.indices);
	}
	self.prims.free();
	self.draws.free();

	foreach (&n : self.nodes)
	{
		if (n.name.len > 0) n.name.free(self.allocator);
	}
	self.nodes.free();

	foreach (&s : self.skins)
	{
		if (s.joint_nodes.len > 0) alloc::free(self.allocator, s.joint_nodes);
		if (s.inverse_binds.len > 0) alloc::free(self.allocator, s.inverse_binds);
		if (s.joint_mats.len > 0) alloc::free(self.allocator, s.joint_mats);
	}
	self.skins.free();

	foreach (&a : self.anims)
	{
		foreach (&ch : a.channels)
		{
			if (ch.times.len > 0) alloc::free(self.allocator, ch.times);
			if (ch.values.len > 0) alloc::free(self.allocator, ch.values);
		}
		a.channels.free();
	}
	self.anims.free();
	self.lights.free();
	foreach (&col : self.colliders)
	{
		if (col.mesh_verts.len > 0) alloc::free(self.allocator, col.mesh_verts);
		if (col.mesh_indices.len > 0) alloc::free(self.allocator, col.mesh_indices);
		if (col.wire_edges.len > 0) alloc::free(self.allocator, col.wire_edges);
	}
	self.colliders.free();
}

// ----------------------------------------------------------------
// Accessor reading helpers
// ----------------------------------------------------------------

fn sz component_count(gltf::AccessorType t) @local
{
	switch (t)
	{
		case SCALAR: return 1;
		case VEC2:   return 2;
		case VEC3:   return 3;
		case VEC4:   return 4;
		case MAT2:   return 4;
		case MAT3:   return 9;
		case MAT4:   return 16;
	}
}

fn sz component_byte_size(gltf::DataType t) @local
{
	switch (t)
	{
		case ICHAR:  return 1;
		case CHAR:   return 1;
		case SHORT:  return 2;
		case USHORT: return 2;
		case UINT:   return 4;
		case FLOAT:  return 4;
	}
}

fn float read_comp_f32(char* ptr, gltf::Accessor* acc) @local
{
	float raw = 0.0f;
	switch (acc.data_type)
	{
		case FLOAT:
			mem::copy(&raw, ptr, 4);
			return raw;
		case ICHAR:
			ichar v;
			mem::copy(&v, ptr, 1);
			raw = (float)v;
		case CHAR:
			char v;
			mem::copy(&v, ptr, 1);
			raw = (float)v;
		case SHORT:
			short v;
			mem::copy(&v, ptr, 2);
			raw = (float)v;
		case USHORT:
			ushort v;
			mem::copy(&v, ptr, 2);
			raw = (float)v;
		case UINT:
			uint v;
			mem::copy(&v, ptr, 4);
			raw = (float)v;
	}
	return acc.dequantize_component(raw);
}

fn uint read_comp_u32(char* ptr, gltf::DataType dt) @local
{
	switch (dt)
	{
		case CHAR:
			return (uint)ptr[0];
		case ICHAR:
			return (uint)(ichar)ptr[0];
		case USHORT:
			ushort v;
			mem::copy(&v, ptr, 2);
			return (uint)v;
		case SHORT:
			short v;
			mem::copy(&v, ptr, 2);
			return (uint)v;
		case UINT:
			uint v;
			mem::copy(&v, ptr, 4);
			return v;
		case FLOAT:
			float v;
			mem::copy(&v, ptr, 4);
			return (uint)v;
	}
}

fn bool accessor_span(gltf::GltfStream* stream, sz acc_idx, gltf::Accessor* out_acc, char** out_ptr, sz* out_stride) @local
{
	if (acc_idx < 0 || acc_idx >= stream.gltf.accessors.len()) return false;
	gltf::Accessor acc = stream.gltf.accessors[acc_idx];
	if ((sz)acc.view >= stream.gltf.bufferViews.len()) return false;
	gltf::BufferView bv = stream.gltf.bufferViews[(sz)acc.view];
	if ((sz)bv.buffer >= stream.buffer_slots.len) return false;
	gltf::BufferSlot slot = stream.buffer_slots[(sz)bv.buffer];
	if (slot.ptr == null) return false;
	sz comp_sz = component_byte_size(acc.data_type);
	sz comps = component_count(acc.type);
	sz packed = comp_sz * comps;
	sz stride = bv.byteStride > 0 ? (sz)bv.byteStride : packed;
	sz base = bv.offset + acc.offset;
	if (base < 0 || (usz)base >= (usz)slot.len) return false;
	*out_acc = acc;
	*out_ptr = slot.ptr + base;
	*out_stride = stride;
	return true;
}

fn void read_acc_vec(gltf::Accessor* acc, char* base, sz stride, sz idx, float* out, sz max_comps) @local
{
	sz comp_sz = component_byte_size(acc.data_type);
	sz comps = component_count(acc.type);
	if (comps > max_comps) comps = max_comps;
	char* p = base + idx * stride;
	for (sz c = 0; c < comps; c++)
	{
		out[c] = read_comp_f32(p + c * comp_sz, acc);
	}
}

fn int texture_image_index(gltf::Gltf* g, gltf::TextureInfo info) @local
{
	if (info.source < 0 || (sz)info.source >= g.images.len()) return -1;
	return info.source;
}

fn bool is_secondary_lod_name(String name) @local
{
	if (name.len < 5) return false;
	sz p = name.len - 5;
	return name[p] == '_' && name[p + 1] == 'L' && name[p + 2] == 'O' && name[p + 3] == 'D'
		&& name[p + 4] >= '1' && name[p + 4] <= '9';
}

fn bool is_node_tree_visible(List {SceneNode}* nodes, sz ni) @local
{
	sz cur = ni;
	for (sz depth = 0; depth < nodes.len(); depth++)
	{
		if (!(*nodes)[cur].visible) return false;
		int parent = (*nodes)[cur].parent;
		if (parent < 0 || (sz)parent >= nodes.len()) return true;
		cur = (sz)parent;
	}
	return true;
}

fn bool mat4_is_non_identity(Matrix4f mat) @local
{
	Matrix4f id = matrix::IDENTITY4;
	for (sz i = 0; i < 16; i++)
	{
		if (math::abs(mat.m[i] - id.m[i]) > 1e-6f) return true;
	}
	return false;
}

fn bool try_decode_ktx2_rgba(char[] bytes, Allocator allocator, uint* out_w, uint* out_h, char[]* out_rgba) @local
{
	if (bytes.len < ktx::container::HEADER_SIZE || bytes[:12] != ktx::container::IDENTIFIER[..]) return false;
	uint vk_fmt = ktx::util::rd32(bytes, 12);
	if (vk_fmt == 0)
	{
		ktx::basis::Transcoded? tr = ktx::basis::transcode(allocator, bytes, 0, 0, 0, ktx::basis::TF_RGBA32, 1);
		if (catch tr) return false;
		if (tr.width == 0 || tr.height == 0 || tr.data.len < (sz)tr.width * (sz)tr.height * 4)
		{
			if (tr.data.len > 0) alloc::free(allocator, tr.data);
			return false;
		}
		*out_w = tr.width;
		*out_h = tr.height;
		*out_rgba = tr.data;
		return true;
	}
	bool ok = false;
	@pool()
	{
		ktx::container::Texture? tex = ktx::container::read(tmem, bytes);
		if (catch tex) return false;
		char[]? img_bytes = tex.image(0, 0, 0);
		if (catch img_bytes) return false;
		uint w = tex.level_width(0);
		uint h = tex.level_height(0);
		char[]? dec = ktx::codec::decode_image(allocator, tex.vk_format, img_bytes, w, h);
		if (catch dec) return false;
		if (w == 0 || h == 0 || dec.len < (sz)w * (sz)h * 4)
		{
			if (dec.len > 0) alloc::free(allocator, dec);
			return false;
		}
		*out_w = w;
		*out_h = h;
		*out_rgba = dec;
		ok = true;
	};
	return ok;
}

fn void parse_node_physics_extras(String extras_json, SceneCollider* sc) @local
{
	if (extras_json.len == 0) return;
	@pool()
	{
		Object*? obj = json::tparse(extras_json);
		if (catch obj) return;
		if (!obj.is_map()) return;

		if (try mode = obj.get_string("physics"))
		{
			if (mode == "static")
			{
				sc.force_static = true;
				sc.has_motion = false;
				sc.mass = 0.0f;
			}
			else if (mode == "dynamic")
			{
				sc.force_static = false;
				sc.has_motion = true;
				if (sc.mass <= 0.0f) sc.mass = 1.0f;
			}
			else if (mode == "kinematic")
			{
				sc.is_kinematic = true;
				sc.has_motion = true;
				sc.mass = 0.0f;
			}
		}

		if (try m = obj.get_float("mass"))
		{
			if (m <= 0.0)
			{
				sc.force_static = true;
				sc.has_motion = false;
				sc.mass = 0.0f;
			}
			else
			{
				sc.force_static = false;
				sc.has_motion = true;
				sc.mass = (float)m;
			}
		}

		if (try r = obj.get_float("restitution"))
		{
			sc.has_custom_restitution = true;
			sc.restitution = (float)math::clamp(r, 0.0, 1.0);
		}
		if (try f = obj.get_float("friction"))
		{
			sc.has_custom_friction = true;
			sc.friction = (float)math::clamp(f, 0.0, 2.0);
		}

		if (try vx = obj.get_float("vx")) sc.init_vel.x = (float)vx;
		if (try vy = obj.get_float("vy")) sc.init_vel.y = (float)vy;
		if (try vz = obj.get_float("vz")) sc.init_vel.z = (float)vz;
		if (try avx = obj.get_float("avx")) sc.init_ang_vel.x = (float)avx;
		if (try avy = obj.get_float("avy")) sc.init_ang_vel.y = (float)avy;
		if (try avz = obj.get_float("avz")) sc.init_ang_vel.z = (float)avz;
	};
}

// ----------------------------------------------------------------
// Load GLB bytes into Scene
// ----------------------------------------------------------------

fn void? Scene.load_glb(&self, char[] glb_bytes) => @pool()
{
	gltf::GltfStream stream = gltf::open_bytes(glb_bytes, "scene.glb", mem) ?? SCENE_LOAD_FAILED~!;
	defer stream.close();

	if (catch stream.load_all_buffers()) return SCENE_LOAD_FAILED~;

	gltf::Gltf* g = &stream.gltf;

	// 1. Decode embedded images (PNG / JPEG) to RGBA8
	sz img_count = g.images.len();
	int[] img_remap = mem::talloc_array(int, img_count > 0 ? img_count : 1);
	for (sz i = 0; i < img_count; i++)
	{
		img_remap[i] = -1;
		gltf::Image gi = g.images[i];
		char[] bytes;
		bool loaded_img = false;
		if (gi.type == ENCODED_BIN && gi.view >= 0 && (sz)gi.view < g.bufferViews.len())
		{
			gltf::BufferView bv = g.bufferViews[(sz)gi.view];
			if ((sz)bv.buffer >= stream.buffer_slots.len) continue;
			gltf::BufferSlot buf_slot = stream.buffer_slots[(sz)bv.buffer];
			if (buf_slot.ptr == null || (usz)bv.offset > (usz)buf_slot.len || (usz)bv.byteLength > (usz)buf_slot.len - (usz)bv.offset) continue;
			bytes = buf_slot.ptr[(sz)bv.offset:(sz)bv.byteLength];
		}
		else
		{
			if (catch stream.load_image((uint)i)) continue;
			loaded_img = true;
			bytes = stream.image_slots[i].data;
		}
		defer if (loaded_img) stream.unload_image((uint)i);
		if (bytes.len < 8) continue;

		uint tex_w = 0;
		uint tex_h = 0;
		char[] rgba;
		if (try_decode_ktx2_rgba(bytes, self.allocator, &tex_w, &tex_h, &rgba))
		{
			int tex_idx = (int)self.textures.len();
			self.textures.push({
				.width = tex_w,
				.height = tex_h,
				.rgba = rgba,
			});
			img_remap[i] = tex_idx;
			continue;
		}

		image::Image? decoded;
		bool is_png = bytes[0] == 0x89 && bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G';
		bool is_jpg = bytes[0] == 0xFF && bytes[1] == 0xD8;
		if (is_png)
		{
			decoded = image::png::load_bytes(bytes, mem);
		}
		else if (is_jpg)
		{
			decoded = image::jpeg::load_bytes(bytes, mem);
		}
		else
		{
			continue;
		}
		if (catch decoded) continue;

		sz expected_len = (sz)decoded.width * (sz)decoded.height * 4;
		if (decoded.format == RGBA && decoded.bit_depth == 8 && decoded.pixels.len >= expected_len)
		{
			rgba = decoded.pixels;
		}
		else
		{
			rgba = decoded.to_rgba(self.allocator);
			decoded.free();
		}
		int tex_idx = (int)self.textures.len();
		self.textures.push({
			.width = decoded.width,
			.height = decoded.height,
			.rgba = rgba,
		});
		img_remap[i] = tex_idx;
	}

	// 2. Materials
	for (sz i = 0; i < g.materials.len(); i++)
	{
		gltf::Material gm = g.materials[i];
		SceneMaterial sm;
		sm.base_color = { gm.baseColorFactor.x, gm.baseColorFactor.y, gm.baseColorFactor.z, gm.baseColorFactor.w };
		sm.emissive = { gm.emissiveFactor.x, gm.emissiveFactor.y, gm.emissiveFactor.z };
		sm.emissive_strength = gm.emissiveStrength > 0.0f ? gm.emissiveStrength : 1.0f;
		sm.metallic = gm.metallicFactor;
		sm.roughness = gm.roughnessFactor;
		sm.alpha_cutoff = gm.alphaCutOff > 0.0f ? gm.alphaCutOff : 0.5f;
		sm.ior = gm.has_ior && gm.ior > 0.0f ? gm.ior : 1.5f;

		if (gm.clearcoat.present)
		{
			sm.clearcoat_factor = gm.clearcoat.factor;
			sm.clearcoat_roughness = gm.clearcoat.roughness_factor;
		}
		if (gm.transmission.present)
		{
			sm.transmission_factor = gm.transmission.factor;
		}
		if (gm.sheen.present)
		{
			sm.sheen_color = { gm.sheen.color_factor.x, gm.sheen.color_factor.y, gm.sheen.color_factor.z };
			sm.sheen_roughness = gm.sheen.roughness_factor;
		}
		if (gm.volume.present)
		{
			sm.volume_attenuation = { gm.volume.attenuation_color.x, gm.volume.attenuation_color.y, gm.volume.attenuation_color.z };
			sm.volume_thickness = gm.volume.thickness_factor;
			sm.volume_attenuation_dist = gm.volume.attenuation_distance;
		}
		else
		{
			sm.volume_attenuation = { 1.0f, 1.0f, 1.0f };
			sm.volume_thickness = 0.0f;
			sm.volume_attenuation_dist = 0.0f;
		}
		sm.dispersion = (gm.has_dispersion && gm.dispersion > 0.0f) ? gm.dispersion : 0.0f;

		sm.flags = 0;
		if (gm.unlit) sm.flags |= MAT_FLAG_UNLIT;
		if (gm.doubleSided) sm.flags |= MAT_FLAG_DOUBLE_SIDED;
		if (gm.alphaMode == MASK || gm.alphaMode == CUTOFF) sm.flags |= MAT_FLAG_MASK;
		int bc_i = texture_image_index(g, gm.baseColorTexture);
		int mr_i = texture_image_index(g, gm.metallicRoughnessTexture);
		int nm_i = texture_image_index(g, gm.normalTexture);
		int ao_i = texture_image_index(g, gm.occlusionTexture);
		int em_i = texture_image_index(g, gm.emissiveTexture);
		int tr_i = texture_image_index(g, gm.transmission.texture);
		int cc_i = texture_image_index(g, gm.clearcoat.texture);

		sm.base_color_tex = (bc_i >= 0 && (sz)bc_i < img_count) ? img_remap[bc_i] : -1;
		sm.mr_tex = (mr_i >= 0 && (sz)mr_i < img_count) ? img_remap[mr_i] : -1;
		sm.normal_tex = (nm_i >= 0 && (sz)nm_i < img_count) ? img_remap[nm_i] : -1;
		sm.ao_tex = (ao_i >= 0 && (sz)ao_i < img_count) ? img_remap[ao_i] : -1;
		sm.emissive_tex = (em_i >= 0 && (sz)em_i < img_count) ? img_remap[em_i] : -1;
		sm.transmission_tex = (tr_i >= 0 && (sz)tr_i < img_count) ? img_remap[tr_i] : -1;
		sm.clearcoat_tex = (cc_i >= 0 && (sz)cc_i < img_count) ? img_remap[cc_i] : -1;

		// Packed atlases mix opaque and transmissive regions via transmission_tex, so keep them in the depth-writing opaque pass.
		sm.transparent = (gm.alphaMode == BLEND) || (sm.transmission_factor > 0.01f && sm.transmission_tex < 0);

		if (sm.normal_tex >= 0) sm.flags |= MAT_FLAG_NORMAL_MAP;
		self.materials.push(sm);
	}

	if (self.materials.len() == 0)
	{
		self.materials.push({
			.base_color = { 0.8f, 0.8f, 0.8f, 1.0f },
			.emissive_strength = 1.0f,
			.metallic = 0.0f,
			.roughness = 0.5f,
			.ior = 1.5f,
			.volume_attenuation = { 1.0f, 1.0f, 1.0f },
			.base_color_tex = -1,
			.mr_tex = -1,
			.normal_tex = -1,
			.ao_tex = -1,
			.emissive_tex = -1,
			.transmission_tex = -1,
			.clearcoat_tex = -1,
		});
	}

	// 3. Meshes -> flat list of SceneMeshPrim + per-mesh range table
	sz mesh_count = g.meshes.len();
	sz[] mesh_prim_start = mem::talloc_array(sz, mesh_count > 0 ? mesh_count : 1);
	sz[] mesh_prim_count = mem::talloc_array(sz, mesh_count > 0 ? mesh_count : 1);

	for (sz mi = 0; mi < mesh_count; mi++)
	{
		gltf::Mesh gm = g.meshes[mi];
		mesh_prim_start[mi] = self.prims.len();
		sz count_for_mesh = 0;

		for (sz pi = 0; pi < gm.primitives.len(); pi++)
		{
			gltf::Primitive gp = gm.primitives[pi];
			sz? pos_attr = gp.attributes.get("POSITION");
			if (catch pos_attr) continue;

			gltf::Accessor pos_acc;
			char* pos_ptr = null;
			sz pos_stride = 0;
			if (!accessor_span(&stream, pos_attr, &pos_acc, &pos_ptr, &pos_stride)) continue;
			sz vcount = (sz)pos_acc.count;
			if (vcount == 0) continue;

			PbrVertex[] verts = alloc::new_array(self.allocator, PbrVertex, vcount);
			float[<3>] pmin = { float::max, float::max, float::max };
			float[<3>] pmax = { -float::max, -float::max, -float::max };

			for (sz vi = 0; vi < vcount; vi++)
			{
				float[3] p;
				read_acc_vec(&pos_acc, pos_ptr, pos_stride, vi, &p, 3);
				verts[vi].pos = p;
				verts[vi].normal = { 0, 1, 0 };
				verts[vi].uv = { 0, 0 };
				verts[vi].tangent = { 1, 0, 0, 1 };
				verts[vi].color = { 1, 1, 1, 1 };
				if (p[0] < pmin.x) pmin.x = p[0];
				if (p[1] < pmin.y) pmin.y = p[1];
				if (p[2] < pmin.z) pmin.z = p[2];
				if (p[0] > pmax.x) pmax.x = p[0];
				if (p[1] > pmax.y) pmax.y = p[1];
				if (p[2] > pmax.z) pmax.z = p[2];
			}

			if (try norm_attr = gp.attributes.get("NORMAL"))
			{
				gltf::Accessor acc; char* ptr; sz stride;
				if (accessor_span(&stream, norm_attr, &acc, &ptr, &stride))
				{
					sz n = (sz)acc.count < vcount ? (sz)acc.count : vcount;
					for (sz vi = 0; vi < n; vi++)
					{
						read_acc_vec(&acc, ptr, stride, vi, &verts[vi].normal, 3);
					}
				}
			}

			if (try uv_attr = gp.attributes.get("TEXCOORD_0"))
			{
				gltf::Accessor acc; char* ptr; sz stride;
				if (accessor_span(&stream, uv_attr, &acc, &ptr, &stride))
				{
					sz n = (sz)acc.count < vcount ? (sz)acc.count : vcount;
					for (sz vi = 0; vi < n; vi++)
					{
						read_acc_vec(&acc, ptr, stride, vi, &verts[vi].uv, 2);
					}
				}
			}

			if (try tan_attr = gp.attributes.get("TANGENT"))
			{
				gltf::Accessor acc; char* ptr; sz stride;
				if (accessor_span(&stream, tan_attr, &acc, &ptr, &stride))
				{
					sz n = (sz)acc.count < vcount ? (sz)acc.count : vcount;
					for (sz vi = 0; vi < n; vi++)
					{
						read_acc_vec(&acc, ptr, stride, vi, &verts[vi].tangent, 4);
					}
				}
			}

			if (try col_attr = gp.attributes.get("COLOR_0"))
			{
				gltf::Accessor acc; char* ptr; sz stride;
				if (accessor_span(&stream, col_attr, &acc, &ptr, &stride))
				{
					sz n = (sz)acc.count < vcount ? (sz)acc.count : vcount;
					for (sz vi = 0; vi < n; vi++)
					{
						float[4] c = { 1, 1, 1, 1 };
						read_acc_vec(&acc, ptr, stride, vi, &c, 4);
						verts[vi].color = c;
					}
				}
			}

			uint[] indices;
			if (try idx_attr = gp.attributes.get("indices"))
			{
				gltf::Accessor acc; char* ptr; sz stride;
				if (accessor_span(&stream, idx_attr, &acc, &ptr, &stride) && acc.count > 0)
				{
					indices = alloc::new_array(self.allocator, uint, (sz)acc.count);
					for (sz ii = 0; ii < (sz)acc.count; ii++)
					{
						indices[ii] = read_comp_u32(ptr + ii * stride, acc.data_type);
					}
				}
			}
			else
			{
				indices = alloc::new_array(self.allocator, uint, vcount);
				for (sz ii = 0; ii < vcount; ii++) indices[ii] = (uint)ii;
			}

			bool has_skin = false;
			SkinVert[] skin_verts;
			PbrVertex[] skinned_verts;
			if (try j_attr = gp.attributes.get("JOINTS_0"))
			{
				if (try w_attr = gp.attributes.get("WEIGHTS_0"))
				{
					gltf::Accessor j_acc; char* j_ptr; sz j_stride;
					gltf::Accessor w_acc; char* w_ptr; sz w_stride;
					if (accessor_span(&stream, j_attr, &j_acc, &j_ptr, &j_stride) &&
						accessor_span(&stream, w_attr, &w_acc, &w_ptr, &w_stride))
					{
						has_skin = true;
						skin_verts = alloc::new_array(self.allocator, SkinVert, vcount);
						skinned_verts = alloc::new_array(self.allocator, PbrVertex, vcount);
						mem::copy(skinned_verts.ptr, verts.ptr, vcount * PbrVertex::size);
						sz j_csz = component_byte_size(j_acc.data_type);
						sz n = (sz)j_acc.count < vcount ? (sz)j_acc.count : vcount;
						if ((sz)w_acc.count < n) n = (sz)w_acc.count;
						for (sz vi = 0; vi < n; vi++)
						{
							char* jp = j_ptr + vi * j_stride;
							for (sz c = 0; c < 4; c++)
							{
								skin_verts[vi].joints[c] = (ushort)read_comp_u32(jp + c * j_csz, j_acc.data_type);
							}
							read_acc_vec(&w_acc, w_ptr, w_stride, vi, &skin_verts[vi].weights, 4);
						}
					}
				}
			}

			int mat_idx = 0;
			if (try m_attr = gp.attributes.get("material"))
			{
				if (m_attr >= 0 && m_attr < self.materials.len()) mat_idx = (int)m_attr;
			}

			self.prims.push({
				.base_verts = verts,
				.skinned_verts = skinned_verts,
				.skin_verts = skin_verts,
				.indices = indices,
				.material_idx = mat_idx,
				.aabb_min = pmin,
				.aabb_max = pmax,
				.has_skin = has_skin,
			});
			count_for_mesh++;
		}
		mesh_prim_count[mi] = count_for_mesh;
	}

	// 4. Nodes
	sz node_count = g.nodes.len();
	for (sz ni = 0; ni < node_count; ni++)
	{
		gltf::Node gn = g.nodes[ni];
		bool has_mat = mat4_is_non_identity(gn.matrix);
		float[<3>] t = { gn.translation.x, gn.translation.y, gn.translation.z };
		float[<4>] r = quat_normalize({ gn.rotation.v[0], gn.rotation.v[1], gn.rotation.v[2], gn.rotation.v[3] });
		float[<3>] s = {
			gn.scale.x != 0.0f ? gn.scale.x : 1.0f,
			gn.scale.y != 0.0f ? gn.scale.y : 1.0f,
			gn.scale.z != 0.0f ? gn.scale.z : 1.0f,
		};
		ColMat4 raw = { .m = gn.matrix.m };
		ColMat4 local = has_mat ? raw : mat4_from_trs(t, r, s);
		self.nodes.push({
			.name = gn.name.len > 0 ? gn.name.copy(self.allocator) : "",
			.parent = -1,
			.has_raw_matrix = has_mat,
			.raw_matrix = raw,
			.base_t = t,
			.base_r = r,
			.base_s = s,
			.anim_t = t,
			.anim_r = r,
			.anim_s = s,
			.local_mat = local,
			.world_mat = local,
			.skin_idx = gn.skin,
			.visible = gn.visible && !is_secondary_lod_name(gn.name),
		});
	}

	for (sz ni = 0; ni < node_count; ni++)
	{
		gltf::Node gn = g.nodes[ni];
		foreach (child : gn.children)
		{
			if ((sz)child < node_count) self.nodes[(sz)child].parent = (int)ni;
		}
	}

	// 5. Draws (including EXT_mesh_gpu_instancing)
	for (sz ni = 0; ni < node_count; ni++)
	{
		if (!is_node_tree_visible(&self.nodes, ni)) continue;
		gltf::Node gn = g.nodes[ni];
		if (gn.mesh < 0 || (sz)gn.mesh >= mesh_count) continue;
		sz pstart = mesh_prim_start[(sz)gn.mesh];
		sz pcount = mesh_prim_count[(sz)gn.mesh];
		if (pcount == 0) continue;

		sz? it_attr = gn.attributes.get("TRANSLATION");
		sz? ir_attr = gn.attributes.get("ROTATION");
		sz? is_attr = gn.attributes.get("SCALE");
		bool has_inst = @ok(it_attr) || @ok(ir_attr) || @ok(is_attr);

		if (has_inst)
		{
			gltf::Accessor t_acc; char* t_ptr = null; sz t_stride = 0; bool ok_t = false;
			gltf::Accessor r_acc; char* r_ptr = null; sz r_stride = 0; bool ok_r = false;
			gltf::Accessor s_acc; char* s_ptr = null; sz s_stride = 0; bool ok_s = false;
			sz inst_count = 0;
			if (try idx = it_attr) { ok_t = accessor_span(&stream, idx, &t_acc, &t_ptr, &t_stride); if (ok_t) inst_count = (sz)t_acc.count; }
			if (try idx = ir_attr) { ok_r = accessor_span(&stream, idx, &r_acc, &r_ptr, &r_stride); if (ok_r && (sz)r_acc.count > inst_count) inst_count = (sz)r_acc.count; }
			if (try idx = is_attr) { ok_s = accessor_span(&stream, idx, &s_acc, &s_ptr, &s_stride); if (ok_s && (sz)s_acc.count > inst_count) inst_count = (sz)s_acc.count; }
			for (sz ii = 0; ii < inst_count; ii++)
			{
				float[3] it = { 0, 0, 0 };
				float[4] ir = { 0, 0, 0, 1 };
				float[3] isc = { 1, 1, 1 };
				if (ok_t && ii < (sz)t_acc.count) read_acc_vec(&t_acc, t_ptr, t_stride, ii, &it, 3);
				if (ok_r && ii < (sz)r_acc.count) read_acc_vec(&r_acc, r_ptr, r_stride, ii, &ir, 4);
				if (ok_s && ii < (sz)s_acc.count) read_acc_vec(&s_acc, s_ptr, s_stride, ii, &isc, 3);
				ColMat4 imat = mat4_from_trs({ it[0], it[1], it[2] }, { ir[0], ir[1], ir[2], ir[3] }, { isc[0], isc[1], isc[2] });
				for (sz k = 0; k < pcount; k++)
				{
					self.draws.push({ .node_idx = ni, .prim_idx = pstart + k, .has_inst_xform = true, .inst_mat = imat });
				}
			}
		}
		else
		{
			for (sz k = 0; k < pcount; k++)
			{
				self.draws.push({ .node_idx = ni, .prim_idx = pstart + k, .has_inst_xform = false, .inst_mat = mat4_identity() });
			}
		}
	}

	// 6. Skins
	for (sz si = 0; si < g.skins.len(); si++)
	{
		gltf::Skin gs = g.skins[si];
		sz jcount = gs.joints.len();
		if (jcount == 0) continue;
		sz[] joints = alloc::new_array(self.allocator, sz, jcount);
		ColMat4[] ibms = alloc::new_array(self.allocator, ColMat4, jcount);
		ColMat4[] jmats = alloc::new_array(self.allocator, ColMat4, jcount);
		gltf::Accessor ibm_acc; char* ibm_ptr = null; sz ibm_stride = 0;
		bool has_ibm = accessor_span(&stream, (sz)gs.inverseBindAccessor, &ibm_acc, &ibm_ptr, &ibm_stride);
		for (sz ji = 0; ji < jcount; ji++)
		{
			joints[ji] = (sz)gs.joints[ji];
			ibms[ji] = mat4_identity();
			jmats[ji] = mat4_identity();
			if (has_ibm && ji < (sz)ibm_acc.count)
			{
				read_acc_vec(&ibm_acc, ibm_ptr, ibm_stride, ji, &ibms[ji].m, 16);
			}
		}
		self.skins.push({ .joint_nodes = joints, .inverse_binds = ibms, .joint_mats = jmats });
	}

	// 7. Animations (node TRS channels)
	for (sz ai = 0; ai < g.animations.len(); ai++)
	{
		gltf::Animation ga = g.animations[ai];
		SceneAnim anim;
		anim.duration = ga.max_time;
		anim.channels.init(self.allocator);
		for (sz ci = 0; ci < ga.channels.len(); ci++)
		{
			gltf::Channel gc = ga.channels[ci];
			if ((sz)gc.target.node >= node_count) continue;
			AnimTargetProp prop;
			switch (gc.target.path)
			{
				case TRANSLATION: prop = TRANSLATION;
				case ROTATION:    prop = ROTATION;
				case SCALE:       prop = SCALE;
				default:          continue;
			}
			if ((sz)gc.sampler >= ga.samplers.len()) continue;
			gltf::AnimationSampler gs = ga.samplers[(sz)gc.sampler];
			gltf::Accessor t_acc; char* t_ptr = null; sz t_stride = 0;
			gltf::Accessor v_acc; char* v_ptr = null; sz v_stride = 0;
			if (!accessor_span(&stream, (sz)gs.input, &t_acc, &t_ptr, &t_stride)) continue;
			if (!accessor_span(&stream, (sz)gs.output, &v_acc, &v_ptr, &v_stride)) continue;
			sz kcount = (sz)t_acc.count;
			if (kcount == 0) continue;

			float[] times = alloc::new_array(self.allocator, float, kcount);
			float[<4>][] vals = alloc::new_array(self.allocator, float[<4>], (sz)v_acc.count);
			for (sz ki = 0; ki < kcount; ki++)
			{
				float tv;
				read_acc_vec(&t_acc, t_ptr, t_stride, ki, &tv, 1);
				times[ki] = tv;
				if (tv > anim.duration) anim.duration = tv;
			}
			for (sz vi = 0; vi < (sz)v_acc.count; vi++)
			{
				float[4] vv = { 0, 0, 0, 1 };
				read_acc_vec(&v_acc, v_ptr, v_stride, vi, &vv, 4);
				vals[vi] = { vv[0], vv[1], vv[2], vv[3] };
			}
			AnimInterp interp = LINEAR;
			if (gs.interpolation == STEP) interp = STEP;
			if (gs.interpolation == CUBICSPLINE) interp = CUBICSPLINE;
			anim.channels.push({
				.target_node = (sz)gc.target.node,
				.prop = prop,
				.interp = interp,
				.times = times,
				.values = vals,
			});
		}
		if (anim.channels.len() > 0)
		{
			self.anims.push(anim);
		}
		else
		{
			anim.channels.free();
		}
	}

	// 8. Punctual lights
	for (sz ni = 0; ni < node_count; ni++)
	{
		gltf::Node gn = g.nodes[ni];
		if (gn.light < 0 || (sz)gn.light >= g.lights.len()) continue;
		gltf::Light gl = g.lights[(sz)gn.light];
		SceneLightKind kind = POINT;
		if (gl.type == DIRECTIONAL) kind = DIRECTIONAL;
		if (gl.type == SPOT) kind = SPOT;
		float inner = gl.inner_cone_angle;
		float outer = gl.outer_cone_angle > inner ? gl.outer_cone_angle : (float)(math::PI * 0.25);
		self.lights.push({
			.node_idx = ni,
			.kind = kind,
			.color = gl.color,
			.intensity = gl.intensity > 0.0f ? gl.intensity : 1.0f,
			.range = gl.range,
			.inner_cone_cos = math::cos(inner),
			.outer_cone_cos = math::cos(outer),
		});
	}

	// 9. Update initial world matrices before resolving collider AABBs / scene bounds
	self.update_transforms(0.0f, false);

	// 10. Colliders (KHR_physics_rigid_bodies / KHR_implicit_shapes)
	for (sz ni = 0; ni < node_count; ni++)
	{
		gltf::Node gn = g.nodes[ni];
		if (gn.collider < 0 || (sz)gn.collider >= g.colliders.len()) continue;
		gltf::Collider gc = g.colliders[(sz)gn.collider];

		sz phys_node = ni;
		float[<3>] offset = { 0, 0, 0 };
		float[<4>] local_rot = { 0, 0, 0, 1 };
		if (gn.mesh < 0 && self.nodes[ni].parent >= 0)
		{
			phys_node = (sz)self.nodes[ni].parent;
			offset = self.nodes[ni].base_t;
			local_rot = quat_normalize(self.nodes[ni].base_r);
		}

		SceneCollider sc;
		sc.node_idx = ni;
		sc.physics_node_idx = phys_node;
		sc.local_offset = offset;
		sc.local_rot = local_rot;
		sc.is_trigger = gc.is_trigger;
		sc.size = { 0.5, 0.5, 0.5 };
		sc.radius = 0.25f;
		sc.height = 0.5f;
		sc.shape = BOX;

		if (gc.has_shape() && (sz)gc.shape < g.shapes.len())
		{
			gltf::Shape sh = g.shapes[(sz)gc.shape];
			switch (sh.type)
			{
				case BOX:
					sc.shape = BOX;
					sc.size = { math::max(sh.size.x, 0.02f), math::max(sh.size.y, 0.02f), math::max(sh.size.z, 0.02f) };
				case SPHERE:
					sc.shape = SPHERE;
					sc.radius = math::max(sh.radius, 0.02f);
				case CAPSULE:
					sc.shape = CAPSULE;
					sc.radius = math::max(sh.radius_bottom > 0.0f ? sh.radius_bottom : sh.radius_top, 0.02f);
					sc.height = math::max(sh.height, 0.02f);
				case CYLINDER:
					sc.shape = CYLINDER;
					sc.radius = math::max(sh.radius_bottom > 0.0f ? sh.radius_bottom : sh.radius_top, 0.02f);
					sc.height = math::max(sh.height, 0.02f);
			}
		}
		else if (gc.has_mesh() && (sz)gc.mesh < mesh_count)
		{
			sz pstart = mesh_prim_start[(sz)gc.mesh];
			sz pcount = mesh_prim_count[(sz)gc.mesh];
			if (pcount > 0)
			{
				float[<3>] cmin = { float::max, float::max, float::max };
				float[<3>] cmax = { -float::max, -float::max, -float::max };
				List {float[<3>]} welded;
				welded.tinit();
				List {uint} raw_indices;
				raw_indices.tinit();

				for (sz k = 0; k < pcount; k++)
				{
					SceneMeshPrim* pr = &self.prims[pstart + k];
					if (pr.base_verts.len == 0 || pr.indices.len < 3) continue;
					uint[] remap = mem::talloc_array(uint, pr.base_verts.len);
					foreach (vi, &v : pr.base_verts)
					{
						float[<3>] p = { v.pos[0], v.pos[1], v.pos[2] };
						if (p.x < cmin.x) cmin.x = p.x;
						if (p.y < cmin.y) cmin.y = p.y;
						if (p.z < cmin.z) cmin.z = p.z;
						if (p.x > cmax.x) cmax.x = p.x;
						if (p.y > cmax.y) cmax.y = p.y;
						if (p.z > cmax.z) cmax.z = p.z;

						// Weld flat-shaded triangle duplicates at 0.1 mm so convex hulls stay under MANIFOLD_VERTEX_LIMIT.
						uint matched = uint::max;
						for (sz wi = 0; wi < welded.len(); wi++)
						{
							float[<3>] d = p - welded[wi];
							if (d.dot(d) < 1e-8f)
							{
								matched = (uint)wi;
								break;
							}
						}
						if (matched == uint::max)
						{
							matched = (uint)welded.len();
							welded.push(p);
						}
						remap[vi] = matched;
					}

					for (sz ii = 0; ii + 2 < pr.indices.len; ii += 3)
					{
						uint i0 = remap[(sz)pr.indices[ii]];
						uint i1 = remap[(sz)pr.indices[ii + 1]];
						uint i2 = remap[(sz)pr.indices[ii + 2]];
						if (i0 != i1 && i0 != i2 && i1 != i2)
						{
							raw_indices.push(i0);
							raw_indices.push(i1);
							raw_indices.push(i2);
						}
					}
				}

				if (welded.len() > 0)
				{
					float[<3>] sz_vec = cmax - cmin;
					sc.size = { math::max(sz_vec.x, 0.02f), math::max(sz_vec.y, 0.02f), math::max(sz_vec.z, 0.02f) };

					float signed_vol6 = 0.0f;
					float[<3>] weighted_com = { 0, 0, 0 };
					for (sz ti = 0; ti + 2 < raw_indices.len(); ti += 3)
					{
						float[<3>] a = welded[(sz)raw_indices[ti]];
						float[<3>] b = welded[(sz)raw_indices[ti + 1]];
						float[<3>] c = welded[(sz)raw_indices[ti + 2]];
						float det = a.dot(b.cross(c));
						signed_vol6 += det;
						weighted_com += (a + b + c) * det;
					}
					float[<3>] center = math::abs(signed_vol6) > 1e-6f
						? weighted_com / (4.0f * signed_vol6)
						: (cmin + cmax) * 0.5f;
					sc.local_offset = offset + mat4_mul_dir(mat4_from_trs({ 0, 0, 0 }, sc.local_rot, { 1, 1, 1 }), center);

					if (welded.len() >= 4 && raw_indices.len() >= 3)
					{
						sc.mesh_verts = alloc::new_array(self.allocator, float[<3>], welded.len());
						foreach (wi, p : welded) sc.mesh_verts[wi] = p - center;
						sc.mesh_indices = alloc::new_array(self.allocator, uint, raw_indices.len());
						mem::copy(sc.mesh_indices.ptr, raw_indices.entries, raw_indices.len() * uint::size);
						sc.shape = gc.convex_hull ? CONVEX : MESH;

						// Keep boundary and sharp edges so coplanar quad diagonals don't clutter collider overlays.
						HashMap {ulong, sz} edge_map;
						edge_map.tinit();
						List {WireEdge} edges;
						edges.tinit();
						for (sz ti = 0; ti + 2 < raw_indices.len(); ti += 3)
						{
							uint i0 = raw_indices[ti];
							uint i1 = raw_indices[ti + 1];
							uint i2 = raw_indices[ti + 2];
							float[<3>] a = sc.mesh_verts[(sz)i0];
							float[<3>] b = sc.mesh_verts[(sz)i1];
							float[<3>] c = sc.mesh_verts[(sz)i2];
							float[<3>] cr = (b - a).cross(c - a);
							float clen = cr.length();
							if (clen < 1e-8f) continue;
							float[<3>] fnorm = cr * (1.0f / clen);

							uint[3] tri_u = { i0, i1, i2 };
							uint[3] tri_v = { i1, i2, i0 };
							for (sz ei = 0; ei < 3; ei++)
							{
								uint ea = tri_u[ei] < tri_v[ei] ? tri_u[ei] : tri_v[ei];
								uint eb = tri_u[ei] < tri_v[ei] ? tri_v[ei] : tri_u[ei];
								ulong key = ((ulong)ea << 32) | (ulong)eb;
								if (try eidx = edge_map.get(key))
								{
									if (edges[eidx].face_count == 1)
									{
										edges[eidx].n1 = fnorm;
										edges[eidx].face_count = 2;
									}
								}
								else
								{
									edge_map.set(key, edges.len());
									edges.push({ .a = ea, .b = eb, .n0 = fnorm, .face_count = 1 });
								}
							}
						}

						const sz MAX_WIRE_EDGES = 4000;
						List {uint} wire;
						wire.tinit();
						foreach (&ed : edges)
						{
							if (wire.len() / 2 >= MAX_WIRE_EDGES) break;
							if (ed.face_count == 1 || ed.n0.dot(ed.n1) < 0.995f)
							{
								wire.push(ed.a);
								wire.push(ed.b);
							}
						}
						if (wire.len() >= 2)
						{
							sc.wire_edges = alloc::new_array(self.allocator, uint, wire.len());
							mem::copy(sc.wire_edges.ptr, wire.entries, wire.len() * uint::size);
						}
					}
				}
			}
		}

		int motion_idx = gn.motion;
		if (motion_idx < 0 && phys_node != ni) motion_idx = g.nodes[phys_node].motion;
		if (motion_idx >= 0 && (sz)motion_idx < g.motions.len())
		{
			gltf::Motion mot = g.motions[(sz)motion_idx];
			sc.has_motion = true;
			sc.is_kinematic = mot.is_kinematic;
			sc.mass = mot.mass;
			sc.linear_dampening = mot.linear_dampening;
			sc.angular_dampening = mot.angular_dampening;
			sc.init_vel = { mot.linear_velocity.x, mot.linear_velocity.y, mot.linear_velocity.z };
			sc.init_ang_vel = { mot.angular_velocity.x, mot.angular_velocity.y, mot.angular_velocity.z };
		}

		parse_node_physics_extras(gn.extras_json, &sc);
		if (phys_node != ni) parse_node_physics_extras(g.nodes[phys_node].extras_json, &sc);

		self.colliders.push(sc);
	}

	// 11. Compute total bounds and stats
	float[<3>] bmin = { float::max, float::max, float::max };
	float[<3>] bmax = { -float::max, -float::max, -float::max };
	foreach (&d : self.draws)
	{
		SceneMeshPrim* pr = &self.prims[d.prim_idx];
		self.total_verts += (uint)pr.base_verts.len;
		self.total_tris += (uint)(pr.indices.len / 3);
		ColMat4 wm = d.has_inst_xform ? mat4_mul(self.nodes[d.node_idx].world_mat, d.inst_mat) : self.nodes[d.node_idx].world_mat;
		for (int c = 0; c < 8; c++)
		{
			float[<3>] corner = {
				(c & 1) != 0 ? pr.aabb_max.x : pr.aabb_min.x,
				(c & 2) != 0 ? pr.aabb_max.y : pr.aabb_min.y,
				(c & 4) != 0 ? pr.aabb_max.z : pr.aabb_min.z,
			};
			float[<3>] wp = mat4_mul_point(wm, corner);
			if (wp.x < bmin.x) bmin.x = wp.x;
			if (wp.y < bmin.y) bmin.y = wp.y;
			if (wp.z < bmin.z) bmin.z = wp.z;
			if (wp.x > bmax.x) bmax.x = wp.x;
			if (wp.y > bmax.y) bmax.y = wp.y;
			if (wp.z > bmax.z) bmax.z = wp.z;
		}
		self.has_bounds = true;
	}
	if (self.has_bounds)
	{
		self.bounds_min = bmin;
		self.bounds_max = bmax;
		self.floor_y = bmin.y;
	}
}

fn float[<4>] sample_channel(SceneAnimChannel* ch, float t) @local
{
	sz n = ch.times.len;
	if (n == 0 || ch.values.len == 0) return { 0, 0, 0, 1 };
	if (n == 1 || t <= ch.times[0]) return ch.values[ch.interp == CUBICSPLINE ? 1 : 0];
	if (t >= ch.times[n - 1])
	{
		sz idx = ch.interp == CUBICSPLINE ? (n - 1) * 3 + 1 : n - 1;
		return idx < ch.values.len ? ch.values[idx] : ch.values[ch.values.len - 1];
	}

	sz seg = 0;
	for (sz i = 0; i < n - 1; i++)
	{
		if (t < ch.times[i + 1])
		{
			seg = i;
			break;
		}
	}
	float t0 = ch.times[seg];
	float t1 = ch.times[seg + 1];
	float u = (t1 > t0) ? (t - t0) / (t1 - t0) : 0.0f;

	sz i0 = ch.interp == CUBICSPLINE ? seg * 3 + 1 : seg;
	sz i1 = ch.interp == CUBICSPLINE ? (seg + 1) * 3 + 1 : seg + 1;
	if (i0 >= ch.values.len) i0 = ch.values.len - 1;
	if (i1 >= ch.values.len) i1 = ch.values.len - 1;
	float[<4>] v0 = ch.values[i0];
	float[<4>] v1 = ch.values[i1];

	if (ch.interp == STEP) return v0;
	if (ch.prop == ROTATION) return quat_slerp(v0, v1, u);
	return v0 + (v1 - v0) * u;
}

fn void Scene.update_transforms(&self, float time, bool anim_playing) => @pool()
{
	foreach (&n : self.nodes)
	{
		n.anim_t = n.base_t;
		n.anim_r = n.base_r;
		n.anim_s = n.base_s;
	}

	if (anim_playing)
	{
		foreach (&anim : self.anims)
		{
			float t = anim.duration > 1e-5f ? (time - math::floor(time / anim.duration) * anim.duration) : 0.0f;
			foreach (&ch : anim.channels)
			{
				if (ch.target_node >= self.nodes.len()) continue;
				SceneNode* n = &self.nodes[ch.target_node];
				float[<4>] val = sample_channel(ch, t);
				switch (ch.prop)
				{
					case TRANSLATION: n.anim_t = { val.x, val.y, val.z };
					case ROTATION:    n.anim_r = quat_normalize(val);
					case SCALE:       n.anim_s = { val.x, val.y, val.z };
				}
				n.has_raw_matrix = false;
			}
		}
	}

	for (sz i = 0; i < self.nodes.len(); i++)
	{
		SceneNode* n = &self.nodes[i];
		if (n.phys_override)
		{
			n.local_mat = mat4_from_trs(n.phys_t, n.phys_r, n.anim_s);
		}
		else if (n.has_raw_matrix && !anim_playing)
		{
			n.local_mat = n.raw_matrix;
		}
		else
		{
			n.local_mat = mat4_from_trs(n.anim_t, n.anim_r, n.anim_s);
		}
	}

	// Propagate world matrices (handles arbitrary parent index ordering)
	sz node_count = self.nodes.len();
	bool[] resolved = mem::talloc_array(bool, node_count > 0 ? node_count : 1);
	for (sz i = 0; i < node_count; i++) resolved[i] = false;
	for (sz pass = 0; pass < node_count; pass++)
	{
		bool progressed = false;
		for (sz i = 0; i < node_count; i++)
		{
			if (resolved[i]) continue;
			int p = self.nodes[i].parent;
			if (p < 0 || (sz)p >= node_count)
			{
				self.nodes[i].world_mat = self.nodes[i].local_mat;
				resolved[i] = true;
				progressed = true;
			}
			else if (resolved[(sz)p])
			{
				self.nodes[i].world_mat = mat4_mul(self.nodes[(sz)p].world_mat, self.nodes[i].local_mat);
				resolved[i] = true;
				progressed = true;
			}
		}
		if (!progressed) break;
	}

	// Update skinning joint matrices
	foreach (&sk : self.skins)
	{
		for (sz ji = 0; ji < sk.joint_nodes.len; ji++)
		{
			sz jnode = sk.joint_nodes[ji];
			if (jnode < node_count)
			{
				sk.joint_mats[ji] = mat4_mul(self.nodes[jnode].world_mat, sk.inverse_binds[ji]);
			}
		}
	}
}
