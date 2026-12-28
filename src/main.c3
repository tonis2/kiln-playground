module viewer;

import std::core::mem;
import std::math;

struct AppState
{
	Scene scene;
	PhysicsState physics;
	Renderer renderer;
	OrbitCamera cam;
	uint shading_mode;
	uint flags;
	float time;
	bool ready;
}

AppState g;

fn void ensure_app() @local
{
	if (g.ready) return;
	g.scene.init(mem);
	g.physics.init(mem);
	g.flags = FLAG_GRID | FLAG_COLLIDERS | FLAG_LIGHTS | FLAG_STUDIO_FILL | FLAG_ANIM_PLAY;
	g.shading_mode = 0;
	g.time = 0.0f;
	g.cam.default_target = { 0, 0.5f, 0 };
	g.cam.default_yaw = 0.62f;
	g.cam.default_pitch = 0.38f;
	g.cam.default_distance = 3.2f;
	g.cam.reset();
	g.ready = true;
}

fn void* viewer_alloc(sz size) @cname("viewer_alloc") @wasm
{
	if (size <= 0) return null;
	return mem::malloc(size);
}

fn void viewer_free(void* ptr) @cname("viewer_free") @wasm
{
	if (ptr != null) mem::free(ptr);
}

fn void viewer_init(uint width, uint height, uint format) @cname("viewer_init") @wasm
{
	ensure_app();
	g.renderer.init(mem, width, height, format);
}

fn void viewer_resize(uint width, uint height) @cname("viewer_resize") @wasm
{
	if (!g.ready) return;
	g.renderer.resize(width, height);
}

fn int viewer_load_glb(char* ptr, sz len) @cname("viewer_load_glb") @wasm
{
	ensure_app();
	if (ptr == null || len <= 0) return 1;

	Scene next;
	next.init(mem);
	if (catch next.load_glb((char[])ptr[:len]))
	{
		next.free();
		return 2;
	}

	g.physics.clear_world();
	g.scene.free();
	g.scene = next;
	g.time = 0.0f;
	g.physics.playing = false;
	g.physics.build_from_scene(&g.scene, force_dynamic: false);
	g.cam.fit_scene(&g.scene);
	g.renderer.upload_scene(&g.scene);
	g.scene.release_texture_pixels();
	return 0;
}

fn void viewer_render_frame(float dt) @cname("viewer_render_frame") @wasm
{
	if (!g.ready || !g.renderer.initialized) return;
	@pool()
	{
		float clamped = math::clamp(dt, 0.0f, 0.05f);
		if ((g.flags & FLAG_ANIM_PLAY) != 0)
		{
			g.time += clamped;
		}
		g.physics.step(&g.scene, clamped);
		g.scene.update_transforms(g.time, (g.flags & FLAG_ANIM_PLAY) != 0);
		g.renderer.render_frame(&g.scene, &g.physics, &g.cam, g.shading_mode, g.flags, g.time);
	};
}

fn void viewer_orbit(float dx, float dy) @cname("viewer_orbit") @wasm
{
	if (!g.ready) return;
	g.cam.yaw -= dx * 0.007f;
	g.cam.pitch = math::clamp(g.cam.pitch + dy * 0.007f, -1.45f, 1.45f);
}

fn void viewer_pan(float dx, float dy) @cname("viewer_pan") @wasm
{
	if (!g.ready) return;
	float[<3>] eye = g.cam.eye();
	float[<3>] fwd = (g.cam.target - eye).normalize();
	float[<3>] right = fwd.cross((float[<3>]){ 0, 1, 0 }).normalize();
	float[<3>] up = right.cross(fwd).normalize();
	float scale = g.cam.distance * 0.0018f;
	g.cam.target -= right * (dx * scale);
	g.cam.target += up * (dy * scale);
}

fn void viewer_zoom(float delta) @cname("viewer_zoom") @wasm
{
	if (!g.ready) return;
	float factor = math::exp(delta * 0.0015f);
	g.cam.distance = math::clamp(g.cam.distance * factor, 0.25f, 60.0f);
}

fn void viewer_reset_camera() @cname("viewer_reset_camera") @wasm
{
	if (!g.ready) return;
	g.cam.reset();
}

fn void viewer_set_camera(float yaw, float pitch, float dist, float tx, float ty, float tz) @cname("viewer_set_camera") @wasm
{
	if (!g.ready) return;
	g.cam.yaw = yaw;
	g.cam.pitch = math::clamp(pitch, -1.45f, 1.45f);
	g.cam.distance = math::clamp(dist, 0.25f, 60.0f);
	g.cam.target = { tx, ty, tz };
}

fn void viewer_get_camera(float* out6) @cname("viewer_get_camera") @wasm
{
	if (!g.ready || out6 == null) return;
	out6[0] = g.cam.yaw;
	out6[1] = g.cam.pitch;
	out6[2] = g.cam.distance;
	out6[3] = g.cam.target.x;
	out6[4] = g.cam.target.y;
	out6[5] = g.cam.target.z;
}

fn void viewer_get_bounds(float* out6) @cname("viewer_get_bounds") @wasm
{
	if (!g.ready || out6 == null) return;
	out6[0] = g.scene.bounds_min.x;
	out6[1] = g.scene.bounds_min.y;
	out6[2] = g.scene.bounds_min.z;
	out6[3] = g.scene.bounds_max.x;
	out6[4] = g.scene.bounds_max.y;
	out6[5] = g.scene.bounds_max.z;
}

fn void viewer_set_shading_mode(uint mode) @cname("viewer_set_shading_mode") @wasm
{
	ensure_app();
	g.shading_mode = mode;
}

fn void viewer_set_flags(uint flags) @cname("viewer_set_flags") @wasm
{
	ensure_app();
	g.flags = flags;
}

fn void viewer_set_physics_playing(uint playing) @cname("viewer_set_physics_playing") @wasm
{
	if (!g.ready) return;
	g.physics.playing = playing != 0;
}

fn void viewer_physics_reset() @cname("viewer_physics_reset") @wasm
{
	if (!g.ready) return;
	g.physics.reset(&g.scene);
}

fn void viewer_physics_drop_test() @cname("viewer_physics_drop_test") @wasm
{
	if (!g.ready) return;
	g.physics.drop_test(&g.scene);
}

fn void viewer_get_stats(uint* out_buf) @cname("viewer_get_stats") @wasm
{
	if (!g.ready || out_buf == null) return;
	out_buf[0] = (uint)g.scene.draws.len();
	out_buf[1] = g.scene.total_verts;
	out_buf[2] = g.scene.total_tris;
	out_buf[3] = (uint)g.scene.lights.len();
	out_buf[4] = (uint)g.scene.colliders.len();
	out_buf[5] = (uint)g.scene.anims.len();
	out_buf[6] = (uint)g.scene.skins.len();
	out_buf[7] = (uint)g.physics.bodies.len();
}

// Bridge missing C3 0.8.7 std::math::nolibc symbols on freestanding wasm32.
fn double wasm_fmin(double a, double b) @cname("fmin") @weak @nostrip
{
	if (a != a) return b;
	if (b != b) return a;
	return a < b ? a : b;
}

fn double wasm_fmax(double a, double b) @cname("fmax") @weak @nostrip
{
	if (a != a) return b;
	if (b != b) return a;
	return a > b ? a : b;
}

fn float wasm_fminf(float a, float b) @cname("fminf") @weak @nostrip
{
	if (a != a) return b;
	if (b != b) return a;
	return a < b ? a : b;
}

fn float wasm_fmaxf(float a, float b) @cname("fmaxf") @weak @nostrip
{
	if (a != a) return b;
	if (b != b) return a;
	return a > b ? a : b;
}

fn float wasm_tanhf(float x) @cname("tanhf") @weak @nostrip
{
	if (x != x) return x;
	if (x > 20.0f) return 1.0f;
	if (x < -20.0f) return -1.0f;
	double e = math::exp(2.0 * (double)x);
	return (float)((e - 1.0) / (e + 1.0));
}
