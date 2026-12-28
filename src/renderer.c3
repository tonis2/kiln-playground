module viewer;

import std::collections::list;
import std::core::mem;
import std::math;
import wgpu;
import collision;

const uint FLAG_GRID        = 1u << 0;
const uint FLAG_COLLIDERS   = 1u << 1;
const uint FLAG_LIGHTS      = 1u << 2;
const uint FLAG_WIREFRAME   = 1u << 3;
const uint FLAG_STUDIO_FILL = 1u << 4;
const uint FLAG_ANIM_PLAY   = 1u << 5;

struct GpuLight
{
	float[4] pos_type;
	float[4] dir_range;
	float[4] color_intensity;
	float[4] cone_pad;
}

struct SceneUniforms
{
	float[16] view_proj;
	float[4] camera_pos;
	float[4] env_params;
	GpuLight[16] lights;
}

struct ObjectMatUniforms
{
	float[16] model;
	float[16] normal_mat;
	float[4] base_color;
	float[4] emissive_strength;
	float[4] pbr_params;
	float[4] ext_params;
	float[4] sheen_params;
	float[4] pad0;
	float[4] pad1;
	float[4] pad2;
}

struct OrbitCamera
{
	float[<3>] target;
	float yaw;
	float pitch;
	float distance;
	float[<3>] default_target;
	float default_yaw;
	float default_pitch;
	float default_distance;
}

fn void OrbitCamera.fit_scene(&self, Scene* scene)
{
	float[<3>] center = (scene.bounds_min + scene.bounds_max) * 0.5f;
	float[<3>] ext = (scene.bounds_max - scene.bounds_min) * 0.5f;
	float radius = math::sqrt(ext.x * ext.x + ext.y * ext.y + ext.z * ext.z);
	if (radius < 0.2f) radius = 1.0f;
	self.default_target = center;
	self.default_yaw = 0.62f;
	self.default_pitch = 0.38f;
	self.default_distance = radius * 2.45f;
	self.reset();
}

fn void OrbitCamera.reset(&self)
{
	self.target = self.default_target;
	self.yaw = self.default_yaw;
	self.pitch = self.default_pitch;
	self.distance = self.default_distance;
}

fn float[<3>] OrbitCamera.eye(&self)
{
	float cp = math::cos(self.pitch);
	return self.target + (float[<3>]){
		math::sin(self.yaw) * cp * self.distance,
		math::sin(self.pitch) * self.distance,
		math::cos(self.yaw) * cp * self.distance,
	};
}

struct GpuTexture
{
	wgpu::Texture tex;
	wgpu::TextureView view;
}

struct GpuPrim
{
	wgpu::Buffer vb;
	wgpu::Buffer ib;
	uint index_count;
	ulong vb_size;
	ulong ib_size;
	int material_idx;
}

struct GpuDraw
{
	sz scene_draw_idx;
	sz gpu_prim_idx;
	int material_idx;
	bool transparent;
	bool double_sided;
	wgpu::Buffer ub;
	wgpu::BindGroup bg;
}

struct Renderer
{
	Allocator allocator;
	wgpu::Instance instance;
	wgpu::Adapter adapter;
	wgpu::Device device;
	wgpu::Queue queue;
	wgpu::Surface surface;
	wgpu::TextureFormat surface_format;
	uint width;
	uint height;

	wgpu::Texture depth_tex;
	wgpu::TextureView depth_view;
	wgpu::Sampler sampler;
	GpuTexture white_tex;
	GpuTexture flat_normal_tex;

	wgpu::BindGroupLayout scene_bgl;
	wgpu::BindGroupLayout mat_bgl;
	wgpu::Buffer scene_ub;
	wgpu::BindGroup scene_bg;

	wgpu::RenderPipeline pipe_opaque;
	wgpu::RenderPipeline pipe_opaque_2s;
	wgpu::RenderPipeline pipe_trans;
	wgpu::RenderPipeline pipe_trans_2s;
	wgpu::RenderPipeline pipe_line;

	List {GpuTexture} gpu_textures;
	List {GpuPrim} gpu_prims;
	List {GpuDraw} gpu_draws;

	wgpu::Buffer line_vb;
	wgpu::Buffer line_ib;
	sz line_vert_cap;
	sz line_idx_cap;
	List {LineVertex} line_verts;
	List {uint} line_indices;

	bool initialized;
}

struct AdapterResult @local { wgpu::Adapter adapter; }
struct DeviceResult @local  { wgpu::Device device; }

fn void on_adapter(wgpu::RequestAdapterStatus status, wgpu::Adapter adapter, wgpu::StringView msg, void* ud1, void* ud2) @local
{
	((AdapterResult*)ud1).adapter = adapter;
}

fn void on_device(wgpu::RequestDeviceStatus status, wgpu::Device device, wgpu::StringView msg, void* ud1, void* ud2) @local
{
	((DeviceResult*)ud1).device = device;
}

fn GpuTexture create_rgba_texture(wgpu::Device device, wgpu::Queue queue, uint w, uint h, char* data, bool is_normal = false) @local => @pool()
{
	const uint MAX_MIPS = 5;
	uint mip_count = 1;
	uint mw = w;
	uint mh = h;
	while ((mw > 1 || mh > 1) && mip_count < MAX_MIPS)
	{
		mw = mw > 1 ? mw / 2 : 1;
		mh = mh > 1 ? mh / 2 : 1;
		mip_count++;
	}

	wgpu::TextureDescriptor desc = {
		.usage = wgpu::TEXTURE_USAGE_TEXTURE_BINDING | wgpu::TEXTURE_USAGE_COPY_DST,
		.dimension = wgpu::TEXTURE_DIMENSION_2D,
		.size = { .width = w, .height = h, .depth_or_array_layers = 1 },
		.format = wgpu::TEXTURE_FORMAT_RGBA8_UNORM,
		.mip_level_count = mip_count,
		.sample_count = 1,
	};
	wgpu::Texture tex = wgpu::deviceCreateTexture(device, &desc);
	wgpu::TexelCopyTextureInfo dst = { .texture = tex, .mip_level = 0, .aspect = wgpu::TEXTURE_ASPECT_ALL };
	wgpu::TexelCopyBufferLayout layout = { .offset = 0, .bytes_per_row = w * 4, .rows_per_image = h };
	wgpu::Extent3D ext = { .width = w, .height = h, .depth_or_array_layers = 1 };
	wgpu::queueWriteTexture(queue, &dst, data, (usz)w * (usz)h * 4, &layout, &ext);

	if (mip_count > 1)
	{
		uint cw = w;
		uint ch = h;
		uint first_nw = w > 1 ? w / 2 : 1;
		uint first_nh = h > 1 ? h / 2 : 1;
		sz half_bytes = (sz)first_nw * (sz)first_nh * 4;
		char[] buf_a = mem::talloc_array(char, half_bytes);
		char[] buf_b = mem::talloc_array(char, half_bytes);
		char* src_ptr = data;
		for (uint level = 1; level < mip_count; level++)
		{
			uint nw = cw > 1 ? cw / 2 : 1;
			uint nh = ch > 1 ? ch / 2 : 1;
			char[] dst_buf = (level & 1u) != 0 ? buf_a : buf_b;
			for (uint y = 0; y < nh; y++)
			{
				uint sy0 = y * 2;
				uint sy1 = sy0 + 1 < ch ? sy0 + 1 : ch - 1;
				for (uint x = 0; x < nw; x++)
				{
					uint sx0 = x * 2;
					uint sx1 = sx0 + 1 < cw ? sx0 + 1 : cw - 1;
					sz i00 = ((sz)sy0 * (sz)cw + (sz)sx0) * 4;
					sz i10 = ((sz)sy0 * (sz)cw + (sz)sx1) * 4;
					sz i01 = ((sz)sy1 * (sz)cw + (sz)sx0) * 4;
					sz i11 = ((sz)sy1 * (sz)cw + (sz)sx1) * 4;
					sz oi = ((sz)y * (sz)nw + (sz)x) * 4;
					if (is_normal)
					{
						float nx = ((float)src_ptr[i00] + (float)src_ptr[i10] + (float)src_ptr[i01] + (float)src_ptr[i11]) * 0.25f - 127.5f;
						float ny = ((float)src_ptr[i00 + 1] + (float)src_ptr[i10 + 1] + (float)src_ptr[i01 + 1] + (float)src_ptr[i11 + 1]) * 0.25f - 127.5f;
						float nz = ((float)src_ptr[i00 + 2] + (float)src_ptr[i10 + 2] + (float)src_ptr[i01 + 2] + (float)src_ptr[i11 + 2]) * 0.25f - 127.5f;
						float len = math::sqrt(nx * nx + ny * ny + nz * nz);
						if (len < 1e-5f)
						{
							nx = 0.0f;
							ny = 0.0f;
							nz = 1.0f;
						}
						else
						{
							float inv = 1.0f / len;
							nx *= inv;
							ny *= inv;
							nz *= inv;
						}
						dst_buf[oi]     = (char)math::clamp(math::round(nx * 127.5f + 127.5f), 0.0f, 255.0f);
						dst_buf[oi + 1] = (char)math::clamp(math::round(ny * 127.5f + 127.5f), 0.0f, 255.0f);
						dst_buf[oi + 2] = (char)math::clamp(math::round(nz * 127.5f + 127.5f), 0.0f, 255.0f);
						dst_buf[oi + 3] = 255;
					}
					else
					{
						for (sz c = 0; c < 4; c++)
						{
							uint sum = (uint)src_ptr[i00 + c] + (uint)src_ptr[i10 + c] + (uint)src_ptr[i01 + c] + (uint)src_ptr[i11 + c];
							dst_buf[oi + c] = (char)((sum + 2u) >> 2);
						}
					}
				}
			}
			wgpu::TexelCopyTextureInfo mdst = { .texture = tex, .mip_level = level, .aspect = wgpu::TEXTURE_ASPECT_ALL };
			wgpu::TexelCopyBufferLayout mlayout = { .offset = 0, .bytes_per_row = nw * 4, .rows_per_image = nh };
			wgpu::Extent3D mext = { .width = nw, .height = nh, .depth_or_array_layers = 1 };
			wgpu::queueWriteTexture(queue, &mdst, dst_buf.ptr, (usz)nw * (usz)nh * 4, &mlayout, &mext);
			src_ptr = dst_buf.ptr;
			cw = nw;
			ch = nh;
		}
	}

	wgpu::TextureView view = wgpu::textureCreateView(tex, null);
	return { .tex = tex, .view = view };
}

fn void Renderer.create_depth_target(&self)
{
	if (self.depth_view)
	{
		wgpu::textureViewRelease(self.depth_view);
		self.depth_view = (wgpu::TextureView)null;
	}
	if (self.depth_tex)
	{
		wgpu::textureDestroy(self.depth_tex);
		self.depth_tex = (wgpu::Texture)null;
	}
	uint w = self.width > 0 ? self.width : 1;
	uint h = self.height > 0 ? self.height : 1;
	wgpu::TextureDescriptor desc = {
		.usage = wgpu::TEXTURE_USAGE_RENDER_ATTACHMENT,
		.dimension = wgpu::TEXTURE_DIMENSION_2D,
		.size = { .width = w, .height = h, .depth_or_array_layers = 1 },
		.format = wgpu::TEXTURE_FORMAT_DEPTH24_PLUS,
		.mip_level_count = 1,
		.sample_count = 1,
	};
	self.depth_tex = wgpu::deviceCreateTexture(self.device, &desc);
	self.depth_view = wgpu::textureCreateView(self.depth_tex, null);
}

fn wgpu::RenderPipeline build_pbr_pipeline(
	wgpu::Device device,
	wgpu::PipelineLayout layout,
	wgpu::ShaderModule shader,
	wgpu::TextureFormat format,
	wgpu::CullMode cull_mode,
	wgpu::OptionalBool depth_write,
	bool alpha_blend) @local
{
	wgpu::VertexAttribute[5] attrs = {
		{ .format = wgpu::VERTEX_FORMAT_FLOAT32X3, .offset = 0,  .shader_location = 0 },
		{ .format = wgpu::VERTEX_FORMAT_FLOAT32X3, .offset = 12, .shader_location = 1 },
		{ .format = wgpu::VERTEX_FORMAT_FLOAT32X2, .offset = 24, .shader_location = 2 },
		{ .format = wgpu::VERTEX_FORMAT_FLOAT32X4, .offset = 32, .shader_location = 3 },
		{ .format = wgpu::VERTEX_FORMAT_FLOAT32X4, .offset = 48, .shader_location = 4 },
	};
	wgpu::VertexBufferLayout vbl = {
		.step_mode = wgpu::VERTEX_STEP_MODE_VERTEX,
		.array_stride = (ulong)PbrVertex::size,
		.attributes_count = 5,
		.attributes = &attrs,
	};
	wgpu::BlendState blend = {
		.color = {
			.operation = wgpu::BLEND_OPERATION_ADD,
			.src_factor = wgpu::BLEND_FACTOR_SRC_ALPHA,
			.dst_factor = wgpu::BLEND_FACTOR_ONE_MINUS_SRC_ALPHA,
		},
		.alpha = {
			.operation = wgpu::BLEND_OPERATION_ADD,
			.src_factor = wgpu::BLEND_FACTOR_ONE,
			.dst_factor = wgpu::BLEND_FACTOR_ONE_MINUS_SRC_ALPHA,
		},
	};
	wgpu::ColorTargetState target = {
		.format = format,
		.blend = alpha_blend ? &blend : null,
		.write_mask = wgpu::COLOR_WRITE_MASK_ALL,
	};
	wgpu::FragmentState frag = {
		.shader_module = shader,
		.entry_point = wgpu::sv("fs_main"),
		.targets_count = 1,
		.targets = &target,
	};
	wgpu::VertexState vert = {
		.shader_module = shader,
		.entry_point = wgpu::sv("vs_main"),
		.buffers_count = 1,
		.buffers = &vbl,
	};
	wgpu::PrimitiveState prim = {
		.topology = wgpu::PRIMITIVE_TOPOLOGY_TRIANGLE_LIST,
		.front_face = wgpu::FRONT_FACE_CCW,
		.cull_mode = cull_mode,
	};
	wgpu::DepthStencilState ds = {
		.format = wgpu::TEXTURE_FORMAT_DEPTH24_PLUS,
		.depth_write_enabled = depth_write,
		.depth_compare = wgpu::COMPARE_FUNCTION_LESS,
	};
	wgpu::MultisampleState ms = { .count = 1, .mask = 0xFFFFFFFF };
	wgpu::RenderPipelineDescriptor desc = {
		.label = wgpu::sv("Kiln PBR"),
		.layout = layout,
		.vertex = vert,
		.primitive = prim,
		.depth_stencil = &ds,
		.multisample = ms,
		.fragment = &frag,
	};
	return wgpu::deviceCreateRenderPipeline(device, &desc);
}

fn wgpu::RenderPipeline build_line_pipeline(
	wgpu::Device device,
	wgpu::PipelineLayout layout,
	wgpu::ShaderModule shader,
	wgpu::TextureFormat format) @local
{
	wgpu::VertexAttribute[2] attrs = {
		{ .format = wgpu::VERTEX_FORMAT_FLOAT32X3, .offset = 0,  .shader_location = 0 },
		{ .format = wgpu::VERTEX_FORMAT_FLOAT32X4, .offset = 12, .shader_location = 1 },
	};
	wgpu::VertexBufferLayout vbl = {
		.step_mode = wgpu::VERTEX_STEP_MODE_VERTEX,
		.array_stride = (ulong)LineVertex::size,
		.attributes_count = 2,
		.attributes = &attrs,
	};
	wgpu::BlendState blend = {
		.color = {
			.operation = wgpu::BLEND_OPERATION_ADD,
			.src_factor = wgpu::BLEND_FACTOR_SRC_ALPHA,
			.dst_factor = wgpu::BLEND_FACTOR_ONE_MINUS_SRC_ALPHA,
		},
		.alpha = {
			.operation = wgpu::BLEND_OPERATION_ADD,
			.src_factor = wgpu::BLEND_FACTOR_ONE,
			.dst_factor = wgpu::BLEND_FACTOR_ONE_MINUS_SRC_ALPHA,
		},
	};
	wgpu::ColorTargetState target = {
		.format = format,
		.blend = &blend,
		.write_mask = wgpu::COLOR_WRITE_MASK_ALL,
	};
	wgpu::FragmentState frag = {
		.shader_module = shader,
		.entry_point = wgpu::sv("fs_main"),
		.targets_count = 1,
		.targets = &target,
	};
	wgpu::VertexState vert = {
		.shader_module = shader,
		.entry_point = wgpu::sv("vs_main"),
		.buffers_count = 1,
		.buffers = &vbl,
	};
	wgpu::PrimitiveState prim = {
		.topology = wgpu::PRIMITIVE_TOPOLOGY_LINE_LIST,
		.front_face = wgpu::FRONT_FACE_CCW,
		.cull_mode = wgpu::CULL_MODE_NONE,
	};
	wgpu::DepthStencilState ds = {
		.format = wgpu::TEXTURE_FORMAT_DEPTH24_PLUS,
		.depth_write_enabled = wgpu::OPTIONAL_BOOL_FALSE,
		.depth_compare = wgpu::COMPARE_FUNCTION_LESS_EQUAL,
	};
	wgpu::MultisampleState ms = { .count = 1, .mask = 0xFFFFFFFF };
	wgpu::RenderPipelineDescriptor desc = {
		.label = wgpu::sv("Kiln Lines"),
		.layout = layout,
		.vertex = vert,
		.primitive = prim,
		.depth_stencil = &ds,
		.multisample = ms,
		.fragment = &frag,
	};
	return wgpu::deviceCreateRenderPipeline(device, &desc);
}

fn void Renderer.init(&self, Allocator allocator, uint width, uint height, uint format_u32)
{
	self.allocator = allocator;
	self.width = width > 0 ? width : 1;
	self.height = height > 0 ? height : 1;
	self.surface_format = (wgpu::TextureFormat)format_u32;
	self.gpu_textures.init(allocator);
	self.gpu_prims.init(allocator);
	self.gpu_draws.init(allocator);
	self.line_verts.init(allocator);
	self.line_indices.init(allocator);

	wgpu::InstanceDescriptor inst_desc;
	self.instance = wgpu::createInstance(&inst_desc);

	AdapterResult ar;
	wgpu::RequestAdapterOptions a_opts = {
		.power_preference = wgpu::POWER_PREFERENCE_HIGH_PERFORMANCE,
		.feature_level = wgpu::FEATURE_LEVEL_CORE,
	};
	wgpu::RequestAdapterCallbackInfo a_cb = {
		.mode = wgpu::CALLBACK_MODE_ALLOW_SPONTANEOUS,
		.callback = &on_adapter,
		.userdata1 = &ar,
	};
	wgpu::instanceRequestAdapter(self.instance, &a_opts, a_cb);
	self.adapter = ar.adapter;

	DeviceResult dr;
	wgpu::DeviceDescriptor d_desc;
	wgpu::RequestDeviceCallbackInfo d_cb = {
		.mode = wgpu::CALLBACK_MODE_ALLOW_SPONTANEOUS,
		.callback = &on_device,
		.userdata1 = &dr,
	};
	wgpu::adapterRequestDevice(self.adapter, &d_desc, d_cb);
	self.device = dr.device;
	self.queue = wgpu::deviceGetQueue(self.device);

	wgpu::SurfaceDescriptor s_desc = { .label = wgpu::sv_empty() };
	self.surface = wgpu::instanceCreateSurface(self.instance, &s_desc);
	wgpu::SurfaceConfiguration s_cfg = {
		.device = self.device,
		.format = self.surface_format,
		.usage = wgpu::TEXTURE_USAGE_RENDER_ATTACHMENT,
		.width = self.width,
		.height = self.height,
		.alpha_mode = wgpu::COMPOSITE_ALPHA_MODE_AUTO,
		.present_mode = wgpu::PRESENT_MODE_FIFO,
	};
	wgpu::surfaceConfigure(self.surface, &s_cfg);

	self.create_depth_target();

	// Fallback 1x1 textures
	char[4] white_px = { 255, 255, 255, 255 };
	char[4] norm_px = { 128, 128, 255, 255 };
	self.white_tex = create_rgba_texture(self.device, self.queue, 1, 1, &white_px);
	self.flat_normal_tex = create_rgba_texture(self.device, self.queue, 1, 1, &norm_px);

	wgpu::SamplerDescriptor samp_desc = {
		.address_mode_u = wgpu::ADDRESS_MODE_REPEAT,
		.address_mode_v = wgpu::ADDRESS_MODE_REPEAT,
		.address_mode_w = wgpu::ADDRESS_MODE_REPEAT,
		.mag_filter = wgpu::FILTER_MODE_LINEAR,
		.min_filter = wgpu::FILTER_MODE_LINEAR,
		.mipmap_filter = wgpu::MIPMAP_FILTER_MODE_LINEAR,
		.max_anisotropy = 1,
	};
	self.sampler = wgpu::deviceCreateSampler(self.device, &samp_desc);

	// Group 0: SceneUniforms
	wgpu::BindGroupLayoutEntry scene_entry = {
		.binding = 0,
		.visibility = wgpu::SHADER_STAGE_VERTEX | wgpu::SHADER_STAGE_FRAGMENT,
		.buffer = { .type = wgpu::BUFFER_BINDING_TYPE_UNIFORM, .min_binding_size = (ulong)SceneUniforms::size },
	};
	wgpu::BindGroupLayoutDescriptor scene_bgl_desc = {
		.entries_count = 1,
		.entries = &scene_entry,
	};
	self.scene_bgl = wgpu::deviceCreateBindGroupLayout(self.device, &scene_bgl_desc);

	wgpu::BufferDescriptor scene_ub_desc = {
		.usage = wgpu::BUFFER_USAGE_UNIFORM | wgpu::BUFFER_USAGE_COPY_DST,
		.size = (ulong)SceneUniforms::size,
	};
	self.scene_ub = wgpu::deviceCreateBuffer(self.device, &scene_ub_desc);
	wgpu::BindGroupEntry scene_bg_entry = {
		.binding = 0,
		.buffer = self.scene_ub,
		.offset = 0,
		.size = (ulong)SceneUniforms::size,
	};
	wgpu::BindGroupDescriptor scene_bg_desc = {
		.layout = self.scene_bgl,
		.entries_count = 1,
		.entries = &scene_bg_entry,
	};
	self.scene_bg = wgpu::deviceCreateBindGroup(self.device, &scene_bg_desc);

	// Group 1: ObjectMatUniforms + Sampler + 7 textures
	wgpu::BindGroupLayoutEntry[9] mat_entries = {
		{ .binding = 0, .visibility = wgpu::SHADER_STAGE_VERTEX | wgpu::SHADER_STAGE_FRAGMENT, .buffer = { .type = wgpu::BUFFER_BINDING_TYPE_UNIFORM, .min_binding_size = (ulong)ObjectMatUniforms::size } },
		{ .binding = 1, .visibility = wgpu::SHADER_STAGE_FRAGMENT, .sampler = { .type = wgpu::SAMPLER_BINDING_TYPE_FILTERING } },
		{ .binding = 2, .visibility = wgpu::SHADER_STAGE_FRAGMENT, .texture = { .sample_type = wgpu::TEXTURE_SAMPLE_TYPE_FLOAT, .view_dimension = wgpu::TEXTURE_VIEW_DIMENSION_2D } },
		{ .binding = 3, .visibility = wgpu::SHADER_STAGE_FRAGMENT, .texture = { .sample_type = wgpu::TEXTURE_SAMPLE_TYPE_FLOAT, .view_dimension = wgpu::TEXTURE_VIEW_DIMENSION_2D } },
		{ .binding = 4, .visibility = wgpu::SHADER_STAGE_FRAGMENT, .texture = { .sample_type = wgpu::TEXTURE_SAMPLE_TYPE_FLOAT, .view_dimension = wgpu::TEXTURE_VIEW_DIMENSION_2D } },
		{ .binding = 5, .visibility = wgpu::SHADER_STAGE_FRAGMENT, .texture = { .sample_type = wgpu::TEXTURE_SAMPLE_TYPE_FLOAT, .view_dimension = wgpu::TEXTURE_VIEW_DIMENSION_2D } },
		{ .binding = 6, .visibility = wgpu::SHADER_STAGE_FRAGMENT, .texture = { .sample_type = wgpu::TEXTURE_SAMPLE_TYPE_FLOAT, .view_dimension = wgpu::TEXTURE_VIEW_DIMENSION_2D } },
		{ .binding = 7, .visibility = wgpu::SHADER_STAGE_FRAGMENT, .texture = { .sample_type = wgpu::TEXTURE_SAMPLE_TYPE_FLOAT, .view_dimension = wgpu::TEXTURE_VIEW_DIMENSION_2D } },
		{ .binding = 8, .visibility = wgpu::SHADER_STAGE_FRAGMENT, .texture = { .sample_type = wgpu::TEXTURE_SAMPLE_TYPE_FLOAT, .view_dimension = wgpu::TEXTURE_VIEW_DIMENSION_2D } },
	};
	wgpu::BindGroupLayoutDescriptor mat_bgl_desc = {
		.entries_count = 9,
		.entries = &mat_entries,
	};
	self.mat_bgl = wgpu::deviceCreateBindGroupLayout(self.device, &mat_bgl_desc);

	// Pipelines
	wgpu::BindGroupLayout[2] pbr_bgls = { self.scene_bgl, self.mat_bgl };
	wgpu::PipelineLayoutDescriptor pbr_pl_desc = { .bind_group_layouts_count = 2, .bind_group_layouts = &pbr_bgls };
	wgpu::PipelineLayout pbr_pl = wgpu::deviceCreatePipelineLayout(self.device, &pbr_pl_desc);

	wgpu::ShaderSourceWGSL pbr_src = {
		.chain_next = null,
		.s_type = wgpu::S_TYPE_SHADER_SOURCE_WGSL,
		.code = wgpu::sv((char*)PBR_WGSL),
	};
	wgpu::ShaderModuleDescriptor pbr_sm_desc = { .next_in_chain = &pbr_src };
	wgpu::ShaderModule pbr_sm = wgpu::deviceCreateShaderModule(self.device, &pbr_sm_desc);

	self.pipe_opaque = build_pbr_pipeline(self.device, pbr_pl, pbr_sm, self.surface_format, wgpu::CULL_MODE_BACK, wgpu::OPTIONAL_BOOL_TRUE, false);
	self.pipe_opaque_2s = build_pbr_pipeline(self.device, pbr_pl, pbr_sm, self.surface_format, wgpu::CULL_MODE_NONE, wgpu::OPTIONAL_BOOL_TRUE, false);
	self.pipe_trans = build_pbr_pipeline(self.device, pbr_pl, pbr_sm, self.surface_format, wgpu::CULL_MODE_BACK, wgpu::OPTIONAL_BOOL_FALSE, true);
	self.pipe_trans_2s = build_pbr_pipeline(self.device, pbr_pl, pbr_sm, self.surface_format, wgpu::CULL_MODE_NONE, wgpu::OPTIONAL_BOOL_FALSE, true);

	wgpu::BindGroupLayout[1] line_bgls = { self.scene_bgl };
	wgpu::PipelineLayoutDescriptor line_pl_desc = { .bind_group_layouts_count = 1, .bind_group_layouts = &line_bgls };
	wgpu::PipelineLayout line_pl = wgpu::deviceCreatePipelineLayout(self.device, &line_pl_desc);

	wgpu::ShaderSourceWGSL line_src = {
		.chain_next = null,
		.s_type = wgpu::S_TYPE_SHADER_SOURCE_WGSL,
		.code = wgpu::sv((char*)LINE_WGSL),
	};
	wgpu::ShaderModuleDescriptor line_sm_desc = { .next_in_chain = &line_src };
	wgpu::ShaderModule line_sm = wgpu::deviceCreateShaderModule(self.device, &line_sm_desc);
	self.pipe_line = build_line_pipeline(self.device, line_pl, line_sm, self.surface_format);

	wgpu::shaderModuleRelease(pbr_sm);
	wgpu::pipelineLayoutRelease(pbr_pl);
	wgpu::shaderModuleRelease(line_sm);
	wgpu::pipelineLayoutRelease(line_pl);

	self.initialized = true;
}

fn void Renderer.resize(&self, uint width, uint height)
{
	if (!self.initialized) return;
	uint w = width > 0 ? width : 1;
	uint h = height > 0 ? height : 1;
	if (w == self.width && h == self.height) return;
	self.width = w;
	self.height = h;
	wgpu::SurfaceConfiguration s_cfg = {
		.device = self.device,
		.format = self.surface_format,
		.usage = wgpu::TEXTURE_USAGE_RENDER_ATTACHMENT,
		.width = w,
		.height = h,
		.alpha_mode = wgpu::COMPOSITE_ALPHA_MODE_AUTO,
		.present_mode = wgpu::PRESENT_MODE_FIFO,
	};
	wgpu::surfaceConfigure(self.surface, &s_cfg);
	self.create_depth_target();
}

fn void Renderer.clear_scene_gpu(&self)
{
	foreach (&d : self.gpu_draws)
	{
		if (d.bg) wgpu::bindGroupRelease(d.bg);
		if (d.ub) wgpu::bufferDestroy(d.ub);
	}
	self.gpu_draws.clear();

	foreach (&p : self.gpu_prims)
	{
		if (p.vb) wgpu::bufferDestroy(p.vb);
		if (p.ib) wgpu::bufferDestroy(p.ib);
	}
	self.gpu_prims.clear();

	foreach (&t : self.gpu_textures)
	{
		if (t.view) wgpu::textureViewRelease(t.view);
		if (t.tex) wgpu::textureDestroy(t.tex);
	}
	self.gpu_textures.clear();
}

fn void Renderer.upload_scene(&self, Scene* scene)
{
	if (!self.initialized) return;
	self.clear_scene_gpu();

	@pool()
	{
		sz tex_count = scene.textures.len();
		bool[] is_normal = mem::talloc_array(bool, tex_count > 0 ? tex_count : 1);
		foreach (&sm : scene.materials)
		{
			if (sm.normal_tex >= 0 && (sz)sm.normal_tex < tex_count)
			{
				is_normal[(sz)sm.normal_tex] = true;
			}
		}
		foreach (ti, &t : scene.textures)
		{
			if (t.width == 0 || t.height == 0 || t.rgba.len == 0)
			{
				self.gpu_textures.push({ .tex = (wgpu::Texture)null, .view = self.white_tex.view });
				continue;
			}
			self.gpu_textures.push(create_rgba_texture(self.device, self.queue, t.width, t.height, t.rgba.ptr, is_normal[ti]));
		}
	};

	foreach (&p : scene.prims)
	{
		if (p.base_verts.len == 0 || p.indices.len == 0)
		{
			self.gpu_prims.push({});
			continue;
		}
		ulong vb_sz = (ulong)(p.base_verts.len * PbrVertex::size);
		ulong ib_sz = (ulong)(p.indices.len * uint::size);

		wgpu::BufferDescriptor vb_desc = {
			.usage = wgpu::BUFFER_USAGE_VERTEX | wgpu::BUFFER_USAGE_COPY_DST,
			.size = vb_sz,
		};
		wgpu::Buffer vb = wgpu::deviceCreateBuffer(self.device, &vb_desc);
		wgpu::queueWriteBuffer(self.queue, vb, 0, p.base_verts.ptr, (usz)vb_sz);

		wgpu::BufferDescriptor ib_desc = {
			.usage = wgpu::BUFFER_USAGE_INDEX | wgpu::BUFFER_USAGE_COPY_DST,
			.size = ib_sz,
		};
		wgpu::Buffer ib = wgpu::deviceCreateBuffer(self.device, &ib_desc);
		wgpu::queueWriteBuffer(self.queue, ib, 0, p.indices.ptr, (usz)ib_sz);

		self.gpu_prims.push({
			.vb = vb,
			.ib = ib,
			.index_count = (uint)p.indices.len,
			.vb_size = vb_sz,
			.ib_size = ib_sz,
			.material_idx = p.material_idx,
		});
	}

	foreach (di, &d : scene.draws)
	{
		GpuPrim* gp = &self.gpu_prims[d.prim_idx];
		if (!gp.vb || gp.index_count == 0) continue;
		SceneMaterial* sm = &scene.materials[(sz)gp.material_idx];

		wgpu::BufferDescriptor ub_desc = {
			.usage = wgpu::BUFFER_USAGE_UNIFORM | wgpu::BUFFER_USAGE_COPY_DST,
			.size = (ulong)ObjectMatUniforms::size,
		};
		wgpu::Buffer ub = wgpu::deviceCreateBuffer(self.device, &ub_desc);

		wgpu::TextureView bc_v = self.pick_tex_view(sm.base_color_tex, self.white_tex.view);
		wgpu::TextureView mr_v = self.pick_tex_view(sm.mr_tex, self.white_tex.view);
		wgpu::TextureView nm_v = self.pick_tex_view(sm.normal_tex, self.flat_normal_tex.view);
		wgpu::TextureView ao_v = self.pick_tex_view(sm.ao_tex, self.white_tex.view);
		wgpu::TextureView em_v = self.pick_tex_view(sm.emissive_tex, self.white_tex.view);
		wgpu::TextureView tr_v = self.pick_tex_view(sm.transmission_tex, self.white_tex.view);
		wgpu::TextureView cc_v = self.pick_tex_view(sm.clearcoat_tex, self.white_tex.view);

		wgpu::BindGroupEntry[9] entries = {
			{ .binding = 0, .buffer = ub, .offset = 0, .size = (ulong)ObjectMatUniforms::size },
			{ .binding = 1, .sampler = self.sampler },
			{ .binding = 2, .texture_view = bc_v },
			{ .binding = 3, .texture_view = mr_v },
			{ .binding = 4, .texture_view = nm_v },
			{ .binding = 5, .texture_view = ao_v },
			{ .binding = 6, .texture_view = em_v },
			{ .binding = 7, .texture_view = tr_v },
			{ .binding = 8, .texture_view = cc_v },
		};
		wgpu::BindGroupDescriptor bg_desc = {
			.layout = self.mat_bgl,
			.entries_count = 9,
			.entries = &entries,
		};
		wgpu::BindGroup bg = wgpu::deviceCreateBindGroup(self.device, &bg_desc);

		self.gpu_draws.push({
			.scene_draw_idx = di,
			.gpu_prim_idx = d.prim_idx,
			.material_idx = gp.material_idx,
			.transparent = sm.transparent,
			.double_sided = (sm.flags & MAT_FLAG_DOUBLE_SIDED) != 0,
			.ub = ub,
			.bg = bg,
		});
	}
}

fn wgpu::TextureView Renderer.pick_tex_view(&self, int idx, wgpu::TextureView fallback)
{
	if (idx < 0 || (sz)idx >= self.gpu_textures.len()) return fallback;
	wgpu::TextureView v = self.gpu_textures[(sz)idx].view;
	return v ? v : fallback;
}

// ----------------------------------------------------------------
// Line overlay builders
// ----------------------------------------------------------------

fn void Renderer.add_line(&self, float[<3>] a, float[<3>] b, float[4] col)
{
	uint base = (uint)self.line_verts.len();
	self.line_verts.push({ .pos = { a.x, a.y, a.z }, .color = col });
	self.line_verts.push({ .pos = { b.x, b.y, b.z }, .color = col });
	self.line_indices.push(base);
	self.line_indices.push(base + 1);
}

fn void Renderer.add_box_lines(&self, ColMat4 m, float[<3>] half, float[4] col)
{
	float[<3>][8] p = {
		mat4_mul_point(m, { -half.x, -half.y, -half.z }),
		mat4_mul_point(m, {  half.x, -half.y, -half.z }),
		mat4_mul_point(m, {  half.x,  half.y, -half.z }),
		mat4_mul_point(m, { -half.x,  half.y, -half.z }),
		mat4_mul_point(m, { -half.x, -half.y,  half.z }),
		mat4_mul_point(m, {  half.x, -half.y,  half.z }),
		mat4_mul_point(m, {  half.x,  half.y,  half.z }),
		mat4_mul_point(m, { -half.x,  half.y,  half.z }),
	};
	int[24] edges = { 0,1, 1,2, 2,3, 3,0, 4,5, 5,6, 6,7, 7,4, 0,4, 1,5, 2,6, 3,7 };
	for (sz i = 0; i < 24; i += 2) self.add_line(p[edges[i]], p[edges[i + 1]], col);
}

fn void Renderer.add_mesh_wire_lines(&self, ColMat4 m, float[<3>][] verts, uint[] wire_edges, float[4] col)
{
	for (sz i = 0; i + 1 < wire_edges.len; i += 2)
	{
		uint a = wire_edges[i];
		uint b = wire_edges[i + 1];
		if ((sz)a >= verts.len || (sz)b >= verts.len) continue;
		self.add_line(mat4_mul_point(m, verts[(sz)a]), mat4_mul_point(m, verts[(sz)b]), col);
	}
}

fn void Renderer.add_ring_lines(&self, ColMat4 m, float radius, float y_off, int axis, float[4] col)
{
	const int SEGS = 20;
	for (int i = 0; i < SEGS; i++)
	{
		float a0 = (float)(i) * (float)(math::PI * 2.0) / (float)SEGS;
		float a1 = (float)(i + 1) * (float)(math::PI * 2.0) / (float)SEGS;
		float c0 = math::cos(a0) * radius;
		float s0 = math::sin(a0) * radius;
		float c1 = math::cos(a1) * radius;
		float s1 = math::sin(a1) * radius;
		float[<3>] p0;
		float[<3>] p1;
		switch (axis)
		{
			case 0: p0 = { c0, y_off, s0 }; p1 = { c1, y_off, s1 }; // XZ
			case 1: p0 = { c0, s0 + y_off, 0 }; p1 = { c1, s1 + y_off, 0 }; // XY
			default: p0 = { 0, s0 + y_off, c0 }; p1 = { 0, s1 + y_off, c1 }; // YZ
		}
		self.add_line(mat4_mul_point(m, p0), mat4_mul_point(m, p1), col);
	}
}

fn void Renderer.build_overlays(&self, Scene* scene, PhysicsState* physics, uint flags)
{
	self.line_verts.clear();
	self.line_indices.clear();

	if ((flags & FLAG_GRID) != 0)
	{
		float y = scene.floor_y;
		int extent = 10;
		for (int i = -extent; i <= extent; i++)
		{
			float f = (float)i;
			bool major = (i % 5) == 0;
			float[4] c = major ? { 0.30f, 0.34f, 0.42f, 0.55f } : { 0.20f, 0.23f, 0.28f, 0.35f };
			if (i == 0) continue;
			self.add_line({ f, y, -(float)extent }, { f, y, (float)extent }, c);
			self.add_line({ -(float)extent, y, f }, { (float)extent, y, f }, c);
		}
		// Origin axes
		self.add_line({ -(float)extent, y, 0 }, { (float)extent, y, 0 }, { 0.85f, 0.28f, 0.28f, 0.65f });
		self.add_line({ 0, y, -(float)extent }, { 0, y, (float)extent }, { 0.28f, 0.52f, 0.90f, 0.65f });
		self.add_line({ 0, y, 0 }, { 0, y + 1.2f, 0 }, { 0.32f, 0.84f, 0.42f, 0.8f });
	}

	if ((flags & FLAG_COLLIDERS) != 0)
	{
		float[4] col_dyn = { 0.22f, 0.96f, 0.62f, 0.92f };
		float[4] col_stat = { 0.25f, 0.82f, 1.0f, 0.85f };
		float[4] col_trig = { 1.0f, 0.72f, 0.2f, 0.85f };

		if (physics.bodies.len() > 0)
		{
			foreach (&b : physics.bodies)
			{
				collision::Rigidbody*? rb = physics.world.find_body(b.body_id);
				if (catch rb) continue;
				float[<4>] q = quat_normalize(rb.collider.rotation.v);
				ColMat4 m = mat4_from_trs(rb.collider.translation, q, { 1, 1, 1 });
				float[4] c = b.is_trigger ? col_trig : (b.is_static ? col_stat : col_dyn);
				switch (b.shape)
				{
					case BOX:      self.add_box_lines(m, b.size * 0.5f, c);
					case SPHERE:
						self.add_ring_lines(m, b.radius, 0, 0, c);
						self.add_ring_lines(m, b.radius, 0, 1, c);
						self.add_ring_lines(m, b.radius, 0, 2, c);
					case CAPSULE:
						float hh = b.height * 0.5f;
						self.add_ring_lines(m, b.radius, hh, 0, c);
						self.add_ring_lines(m, b.radius, -hh, 0, c);
						self.add_ring_lines(m, b.radius, hh, 1, c);
						self.add_ring_lines(m, b.radius, -hh, 2, c);
						self.add_line(mat4_mul_point(m, { b.radius, -hh, 0 }), mat4_mul_point(m, { b.radius, hh, 0 }), c);
						self.add_line(mat4_mul_point(m, { -b.radius, -hh, 0 }), mat4_mul_point(m, { -b.radius, hh, 0 }), c);
						self.add_line(mat4_mul_point(m, { 0, -hh, b.radius }), mat4_mul_point(m, { 0, hh, b.radius }), c);
						self.add_line(mat4_mul_point(m, { 0, -hh, -b.radius }), mat4_mul_point(m, { 0, hh, -b.radius }), c);
					case CYLINDER:
						float hh = b.height * 0.5f;
						self.add_ring_lines(m, b.radius, hh, 0, c);
						self.add_ring_lines(m, b.radius, -hh, 0, c);
						self.add_line(mat4_mul_point(m, { b.radius, -hh, 0 }), mat4_mul_point(m, { b.radius, hh, 0 }), c);
						self.add_line(mat4_mul_point(m, { -b.radius, -hh, 0 }), mat4_mul_point(m, { -b.radius, hh, 0 }), c);
						self.add_line(mat4_mul_point(m, { 0, -hh, b.radius }), mat4_mul_point(m, { 0, hh, b.radius }), c);
						self.add_line(mat4_mul_point(m, { 0, -hh, -b.radius }), mat4_mul_point(m, { 0, hh, -b.radius }), c);
					case CONVEX:
					case MESH:
						if (b.collider_idx < scene.colliders.len() && scene.colliders[b.collider_idx].wire_edges.len >= 2)
						{
							self.add_mesh_wire_lines(m, scene.colliders[b.collider_idx].mesh_verts, scene.colliders[b.collider_idx].wire_edges, c);
						}
						else
						{
							self.add_box_lines(m, b.size * 0.5f, c);
						}
				}
			}
		}
		else
		{
			foreach (&col : scene.colliders)
			{
				ColMat4 nm = scene.nodes[col.physics_node_idx].world_mat;
				float[<3>] p = mat4_mul_point(nm, col.local_offset);
				float[<4>] r = quat_normalize(quat_mul(scene.nodes[col.physics_node_idx].base_r, col.local_rot));
				ColMat4 m = mat4_from_trs(p, r, { 1, 1, 1 });
				float[4] c = col.is_trigger ? col_trig : (col.has_motion && col.mass > 0.0f ? col_dyn : col_stat);
				switch (col.shape)
				{
					case BOX: self.add_box_lines(m, col.size * 0.5f, c);
					case SPHERE:
						self.add_ring_lines(m, col.radius, 0, 0, c);
						self.add_ring_lines(m, col.radius, 0, 1, c);
						self.add_ring_lines(m, col.radius, 0, 2, c);
					case CAPSULE:
					case CYLINDER:
						float hh = col.height * 0.5f;
						self.add_ring_lines(m, col.radius, hh, 0, c);
						self.add_ring_lines(m, col.radius, -hh, 0, c);
					case CONVEX:
					case MESH:
						if (col.wire_edges.len >= 2)
						{
							self.add_mesh_wire_lines(m, col.mesh_verts, col.wire_edges, c);
						}
						else
						{
							self.add_box_lines(m, col.size * 0.5f, c);
						}
				}
			}
		}
	}

	if ((flags & FLAG_LIGHTS) != 0)
	{
		foreach (&l : scene.lights)
		{
			ColMat4 wm = scene.nodes[l.node_idx].world_mat;
			float[<3>] pos = { wm.m[12], wm.m[13], wm.m[14] };
			float[4] c = { math::min(l.color[0] * 1.15f, 1.0f), math::min(l.color[1] * 1.15f, 1.0f), math::min(l.color[2] * 1.15f, 1.0f), 0.95f };
			float s = 0.14f;
			self.add_line(pos - (float[<3>]){ s, 0, 0 }, pos + (float[<3>]){ s, 0, 0 }, c);
			self.add_line(pos - (float[<3>]){ 0, s, 0 }, pos + (float[<3>]){ 0, s, 0 }, c);
			self.add_line(pos - (float[<3>]){ 0, 0, s }, pos + (float[<3>]){ 0, 0, s }, c);
			if (l.kind == DIRECTIONAL || l.kind == SPOT)
			{
				float[<3>] dir = mat4_mul_dir(wm, { 0, 0, -1 }).normalize();
				self.add_line(pos, pos + dir * 0.65f, c);
			}
			else
			{
				ColMat4 lm = mat4_from_trs(pos, { 0, 0, 0, 1 }, { 1, 1, 1 });
				self.add_ring_lines(lm, 0.12f, 0, 0, c);
				self.add_ring_lines(lm, 0.12f, 0, 1, c);
			}
		}
	}

	if ((flags & FLAG_WIREFRAME) != 0)
	{
		float[4] wc = { 0.85f, 0.92f, 1.0f, 0.25f };
		foreach (&d : scene.draws)
		{
			SceneMeshPrim* pr = &scene.prims[d.prim_idx];
			PbrVertex[] verts = pr.has_skin ? pr.skinned_verts : pr.base_verts;
			ColMat4 wm = d.has_inst_xform ? mat4_mul(scene.nodes[d.node_idx].world_mat, d.inst_mat) : scene.nodes[d.node_idx].world_mat;
			sz max_idx = pr.indices.len < 9000 ? pr.indices.len : 9000;
			for (sz i = 0; i + 2 < max_idx; i += 3)
			{
				float[<3>] p0 = mat4_mul_point(wm, { verts[pr.indices[i]].pos[0], verts[pr.indices[i]].pos[1], verts[pr.indices[i]].pos[2] });
				float[<3>] p1 = mat4_mul_point(wm, { verts[pr.indices[i + 1]].pos[0], verts[pr.indices[i + 1]].pos[1], verts[pr.indices[i + 1]].pos[2] });
				float[<3>] p2 = mat4_mul_point(wm, { verts[pr.indices[i + 2]].pos[0], verts[pr.indices[i + 2]].pos[1], verts[pr.indices[i + 2]].pos[2] });
				self.add_line(p0, p1, wc);
				self.add_line(p1, p2, wc);
				self.add_line(p2, p0, wc);
			}
		}
	}

	sz vc = self.line_verts.len();
	sz ic = self.line_indices.len();
	if (vc == 0 || ic == 0) return;

	if (vc > self.line_vert_cap)
	{
		if (self.line_vb) wgpu::bufferDestroy(self.line_vb);
		self.line_vert_cap = vc + 512;
		wgpu::BufferDescriptor desc = {
			.usage = wgpu::BUFFER_USAGE_VERTEX | wgpu::BUFFER_USAGE_COPY_DST,
			.size = (ulong)(self.line_vert_cap * LineVertex::size),
		};
		self.line_vb = wgpu::deviceCreateBuffer(self.device, &desc);
	}
	if (ic > self.line_idx_cap)
	{
		if (self.line_ib) wgpu::bufferDestroy(self.line_ib);
		self.line_idx_cap = ic + 1024;
		wgpu::BufferDescriptor desc = {
			.usage = wgpu::BUFFER_USAGE_INDEX | wgpu::BUFFER_USAGE_COPY_DST,
			.size = (ulong)(self.line_idx_cap * uint::size),
		};
		self.line_ib = wgpu::deviceCreateBuffer(self.device, &desc);
	}

	wgpu::queueWriteBuffer(self.queue, self.line_vb, 0, self.line_verts.entries, (usz)(vc * LineVertex::size));
	wgpu::queueWriteBuffer(self.queue, self.line_ib, 0, self.line_indices.entries, (usz)(ic * uint::size));
}

fn void Renderer.update_skins(&self, Scene* scene)
{
	if (scene.skins.len() == 0) return;
	foreach (&d : scene.draws)
	{
		SceneMeshPrim* pr = &scene.prims[d.prim_idx];
		if (!pr.has_skin) continue;
		int sk_idx = scene.nodes[d.node_idx].skin_idx;
		if (sk_idx < 0 || (sz)sk_idx >= scene.skins.len()) continue;
		SceneSkin* sk = &scene.skins[(sz)sk_idx];
		for (sz vi = 0; vi < pr.base_verts.len; vi++)
		{
			PbrVertex bv = pr.base_verts[vi];
			SkinVert sv = pr.skin_verts[vi];
			float[<3>] p_acc = { 0, 0, 0 };
			float[<3>] n_acc = { 0, 0, 0 };
			float w_sum = 0.0f;
			for (sz k = 0; k < 4; k++)
			{
				float w = sv.weights[k];
				if (w <= 0.0f || (sz)sv.joints[k] >= sk.joint_mats.len) continue;
				ColMat4 jm = sk.joint_mats[(sz)sv.joints[k]];
				p_acc += mat4_mul_point(jm, { bv.pos[0], bv.pos[1], bv.pos[2] }) * w;
				n_acc += mat4_mul_dir(jm, { bv.normal[0], bv.normal[1], bv.normal[2] }) * w;
				w_sum += w;
			}
			if (w_sum > 1e-4f)
			{
				pr.skinned_verts[vi].pos = { p_acc.x, p_acc.y, p_acc.z };
				float[<3>] nn = n_acc.normalize();
				pr.skinned_verts[vi].normal = { nn.x, nn.y, nn.z };
			}
			else
			{
				pr.skinned_verts[vi].pos = bv.pos;
				pr.skinned_verts[vi].normal = bv.normal;
			}
		}
		GpuPrim* gp = &self.gpu_prims[d.prim_idx];
		if (gp.vb)
		{
			wgpu::queueWriteBuffer(self.queue, gp.vb, 0, pr.skinned_verts.ptr, (usz)gp.vb_size);
		}
	}
}

fn void Renderer.render_frame(&self, Scene* scene, PhysicsState* physics, OrbitCamera* cam, uint shading_mode, uint flags, float time)
{
	if (!self.initialized) return;

	if ((flags & FLAG_ANIM_PLAY) != 0 && scene.anims.len() > 0)
	{
		self.update_skins(scene);
	}

	float aspect = (float)self.width / (float)(self.height > 0 ? self.height : 1);
	float[<3>] eye = cam.eye();
	ColMat4 view = mat4_look_at(eye, cam.target, { 0, 1, 0 });
	ColMat4 proj = mat4_perspective_wgpu(45.0f * (float)(math::PI / 180.0), aspect, 0.05f, 250.0f);
	ColMat4 vp = mat4_mul(proj, view);

	SceneUniforms su;
	su.view_proj = vp.m;
	su.camera_pos = { eye.x, eye.y, eye.z, 1.0f };
	float fill = (flags & FLAG_STUDIO_FILL) != 0 ? 0.58f : 0.14f;
	uint light_count = 0;

	bool has_dir_light = false;
	foreach (&l : scene.lights)
	{
		if (l.kind == DIRECTIONAL)
		{
			has_dir_light = true;
			break;
		}
	}

	if (!has_dir_light)
	{
		// Keep default 3-point studio directional rig unless the scene defines an explicit directional light,
		// so punctual point/spot accents layer cleanly on top of balanced studio lighting.
		float[<3>] d0 = ((float[<3>]){ -0.55f, -0.78f, -0.45f }).normalize();
		float[<3>] d1 = ((float[<3>]){  0.75f, -0.25f, -0.35f }).normalize();
		float[<3>] d2 = ((float[<3>]){  0.20f, -0.45f,  0.85f }).normalize();
		su.lights[0] = { .pos_type = { 0, 0, 0, 0 }, .dir_range = { d0.x, d0.y, d0.z, 0 }, .color_intensity = { 1.0f, 0.96f, 0.89f, 2.8f } };
		su.lights[1] = { .pos_type = { 0, 0, 0, 0 }, .dir_range = { d1.x, d1.y, d1.z, 0 }, .color_intensity = { 0.62f, 0.78f, 1.0f, 1.15f } };
		su.lights[2] = { .pos_type = { 0, 0, 0, 0 }, .dir_range = { d2.x, d2.y, d2.z, 0 }, .color_intensity = { 0.95f, 0.84f, 0.72f, 0.85f } };
		light_count = 3;
	}

	foreach (&l : scene.lights)
	{
		if (light_count >= 16) break;
		ColMat4 wm = scene.nodes[l.node_idx].world_mat;
		float[<3>] pos = { wm.m[12], wm.m[13], wm.m[14] };
		float[<3>] dir = mat4_mul_dir(wm, { 0, 0, -1 });
		if (dir.length_sq() < 1e-8f) { dir = { 0, -1, 0 }; } else { dir = dir.normalize(); }
		// Normalize glTF punctual candela/lux values mildly for balanced studio exposure.
		float intensity = l.kind == DIRECTIONAL ? l.intensity * 0.85f : l.intensity * 0.35f;
		su.lights[light_count] = {
			.pos_type = { pos.x, pos.y, pos.z, (float)l.kind },
			.dir_range = { dir.x, dir.y, dir.z, l.range },
			.color_intensity = { l.color[0], l.color[1], l.color[2], intensity },
			.cone_pad = { l.inner_cone_cos, l.outer_cone_cos, 0, 0 },
		};
		light_count++;
	}

	su.env_params = { fill, (float)shading_mode, (float)light_count, time };
	wgpu::queueWriteBuffer(self.queue, self.scene_ub, 0, &su, (usz)SceneUniforms::size);

	// Update per-draw model & material uniforms
	foreach (&gd : self.gpu_draws)
	{
		SceneDraw* sd = &scene.draws[gd.scene_draw_idx];
		SceneMeshPrim* pr = &scene.prims[gd.gpu_prim_idx];
		ColMat4 model;
		if (pr.has_skin)
		{
			model = mat4_identity();
		}
		else if (sd.has_inst_xform)
		{
			model = mat4_mul(scene.nodes[sd.node_idx].world_mat, sd.inst_mat);
		}
		else
		{
			model = scene.nodes[sd.node_idx].world_mat;
		}
		ColMat4 nmat = mat4_normal_matrix(model);
		SceneMaterial* sm = &scene.materials[(sz)gd.material_idx];

		ObjectMatUniforms ou = {
			.model = model.m,
			.normal_mat = nmat.m,
			.base_color = sm.base_color,
			.emissive_strength = { sm.emissive[0], sm.emissive[1], sm.emissive[2], sm.emissive_strength },
			.pbr_params = { sm.metallic, sm.roughness, sm.alpha_cutoff, (float)sm.flags },
			.ext_params = { sm.clearcoat_factor, sm.clearcoat_roughness, sm.transmission_factor, sm.ior },
			.sheen_params = { sm.sheen_color[0], sm.sheen_color[1], sm.sheen_color[2], sm.sheen_roughness },
			.pad0 = { sm.volume_attenuation[0], sm.volume_attenuation[1], sm.volume_attenuation[2], sm.volume_thickness },
			.pad1 = { sm.volume_attenuation_dist, sm.dispersion, 0.0f, 0.0f },
		};
		wgpu::queueWriteBuffer(self.queue, gd.ub, 0, &ou, (usz)ObjectMatUniforms::size);
	}

	self.build_overlays(scene, physics, flags);

	wgpu::SurfaceTexture surf_tex;
	wgpu::surfaceGetCurrentTexture(self.surface, &surf_tex);
	wgpu::TextureView frame_view = wgpu::textureCreateView(surf_tex.texture, null);

	wgpu::CommandEncoderDescriptor enc_desc;
	wgpu::CommandEncoder enc = wgpu::deviceCreateCommandEncoder(self.device, &enc_desc);

	wgpu::RenderPassColorAttachment color_att = {
		.view = frame_view,
		.depth_slice = wgpu::WGPU_DEPTH_SLICE_UNDEFINED,
		.load_op = wgpu::LOAD_OP_CLEAR,
		.store_op = wgpu::STORE_OP_STORE,
		.clear_value = { 0.055, 0.062, 0.082, 1.0 },
	};
	wgpu::RenderPassDepthStencilAttachment ds_att = {
		.view = self.depth_view,
		.depth_load_op = wgpu::LOAD_OP_CLEAR,
		.depth_store_op = wgpu::STORE_OP_STORE,
		.depth_clear_value = 1.0f,
	};
	wgpu::RenderPassDescriptor rp_desc = {
		.color_attachments_count = 1,
		.color_attachments = &color_att,
		.depth_stencil_attachment = &ds_att,
	};
	wgpu::RenderPassEncoder pass = wgpu::commandEncoderBeginRenderPass(enc, &rp_desc);
	wgpu::renderPassEncoderSetBindGroup(pass, 0, self.scene_bg, 0, null);

	// 1. Opaque pass
	foreach (&gd : self.gpu_draws)
	{
		if (gd.transparent) continue;
		GpuPrim* gp = &self.gpu_prims[gd.gpu_prim_idx];
		wgpu::renderPassEncoderSetPipeline(pass, gd.double_sided ? self.pipe_opaque_2s : self.pipe_opaque);
		wgpu::renderPassEncoderSetBindGroup(pass, 1, gd.bg, 0, null);
		wgpu::renderPassEncoderSetVertexBuffer(pass, 0, gp.vb, 0, gp.vb_size);
		wgpu::renderPassEncoderSetIndexBuffer(pass, gp.ib, wgpu::INDEX_FORMAT_UINT32, 0, gp.ib_size);
		wgpu::renderPassEncoderDrawIndexed(pass, gp.index_count, 1, 0, 0, 0);
	}

	// 2. Transparent / transmissive pass
	foreach (&gd : self.gpu_draws)
	{
		if (!gd.transparent) continue;
		GpuPrim* gp = &self.gpu_prims[gd.gpu_prim_idx];
		wgpu::renderPassEncoderSetPipeline(pass, gd.double_sided ? self.pipe_trans_2s : self.pipe_trans);
		wgpu::renderPassEncoderSetBindGroup(pass, 1, gd.bg, 0, null);
		wgpu::renderPassEncoderSetVertexBuffer(pass, 0, gp.vb, 0, gp.vb_size);
		wgpu::renderPassEncoderSetIndexBuffer(pass, gp.ib, wgpu::INDEX_FORMAT_UINT32, 0, gp.ib_size);
		wgpu::renderPassEncoderDrawIndexed(pass, gp.index_count, 1, 0, 0, 0);
	}

	// 3. Overlay line pass (grid, axes, colliders, lights, wireframe)
	if (self.line_indices.len() > 0 && self.line_vb && self.line_ib)
	{
		wgpu::renderPassEncoderSetPipeline(pass, self.pipe_line);
		wgpu::renderPassEncoderSetVertexBuffer(pass, 0, self.line_vb, 0, (ulong)(self.line_verts.len() * LineVertex::size));
		wgpu::renderPassEncoderSetIndexBuffer(pass, self.line_ib, wgpu::INDEX_FORMAT_UINT32, 0, (ulong)(self.line_indices.len() * uint::size));
		wgpu::renderPassEncoderDrawIndexed(pass, (uint)self.line_indices.len(), 1, 0, 0, 0);
	}

	wgpu::renderPassEncoderEnd(pass);
	wgpu::CommandBufferDescriptor cb_desc;
	wgpu::CommandBuffer cmd = wgpu::commandEncoderFinish(enc, &cb_desc);
	wgpu::queueSubmit(self.queue, 1, &cmd);
	wgpu::surfacePresent(self.surface);

	wgpu::renderPassEncoderRelease(pass);
	wgpu::commandBufferRelease(cmd);
	wgpu::commandEncoderRelease(enc);
	wgpu::textureViewRelease(frame_view);
	wgpu::textureRelease(surf_tex.texture);
}
