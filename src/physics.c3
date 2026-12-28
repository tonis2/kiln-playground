module viewer;

import std::collections::list;
import std::core::mem;
import std::math;
import collision;

struct PhysBodyRef
{
	sz body_id;
	sz node_idx;
	sz collider_idx;
	float[<3>] shape_offset;
	float[<4>] shape_rot;
	ColliderShapeKind shape;
	float[<3>] size;
	float radius;
	float height;
	bool is_static;
	bool is_trigger;
}

struct PhysicsState
{
	Allocator allocator;
	collision::PhysicsWorld world;
	List {collision::CollisionShape} shapes;
	List {PhysBodyRef} bodies;
	bool initialized;
	bool playing;
	bool drop_mode;
	float floor_y;
	float accum;
	sz next_id;
}

fn void PhysicsState.init(&self, Allocator allocator)
{
	self.allocator = allocator;
	self.shapes.init(allocator);
	self.bodies.init(allocator);
	self.initialized = false;
	self.playing = false;
	self.drop_mode = false;
	self.floor_y = 0.0f;
	self.accum = 0.0f;
	self.next_id = 1;
}

fn void PhysicsState.clear_world(&self)
{
	if (self.initialized)
	{
		self.world.free();
		self.initialized = false;
	}
	foreach (sh : self.shapes)
	{
		if (&sh.free) sh.free();
		mem::free(sh);
	}
	self.shapes.clear();
	self.bodies.clear();
	self.accum = 0.0f;
	self.next_id = 1;
}

fn void PhysicsState.free(&self)
{
	self.clear_world();
	self.shapes.free();
	self.bodies.free();
}

fn void PhysicsState.build_from_scene(&self, Scene* scene, bool force_dynamic)
{
	self.clear_world();
	self.floor_y = scene.floor_y;
	self.drop_mode = force_dynamic;

	collision::PhysicsWorld cfg = collision::DEFAULT_PHYSICS_WORLD;
	cfg.gravity = { 0.0f, -9.81f, 0.0f };
	cfg.ground_plane = { .normal = { 0.0f, 1.0f, 0.0f }, .offset = self.floor_y };
	cfg.ccd_enabled = true;
	self.world = collision::create_world(cfg, self.allocator);
	self.initialized = true;

	// Static floor slab (Y-up; PhysicsWorld.ground_plane only handles soft bodies).
	collision::Aabb3* floor_box = mem::new(collision::Aabb3);
	*floor_box = collision::aabb_from_half({ 200.0f, 1.0f, 200.0f });
	self.shapes.push(floor_box);
	collision::Rigidbody floor_body = {
		.id = self.next_id++,
		.collider = {
			.translation = { 0.0f, self.floor_y - 0.5f, 0.0f },
			.scale = { 1, 1, 1 },
			.rotation = { .v = { 0, 0, 0, 1 } },
			.shape = floor_box,
		},
		.mass = 0.0f,
		.is_static = true,
		.material = { .static_friction = 0.65f, .dynamic_friction = 0.5f, .restitution = 0.25f },
	};
	(void)self.world.add_body(floor_body);

	if (scene.colliders.len() > 0)
	{
		bool any_explicit_physics = false;
		foreach (&col : scene.colliders)
		{
			if (col.force_static || col.has_motion || col.is_kinematic)
			{
				any_explicit_physics = true;
				break;
			}
		}

		sz dyn_lift_idx = 0;
		foreach (idx, &col : scene.colliders)
		{
			if (col.is_trigger) continue;
			sz node_idx = col.physics_node_idx;
			if (node_idx >= scene.nodes.len()) continue;
			SceneNode* node = &scene.nodes[node_idx];

			float[<3>] pos = mat4_mul_point(node.world_mat, col.local_offset);
			float[<4>] rot = quat_normalize(quat_mul(node.base_r, col.local_rot));

			bool keep_static = col.force_static || col.is_kinematic;
			// Fallback heuristic: keep a wide floor-resting base plinth static when nothing is annotated.
			if (force_dynamic && !any_explicit_physics && !keep_static && col.shape == BOX)
			{
				float bottom_y = pos.y - col.size.y * 0.5f;
				float top_y = pos.y + col.size.y * 0.5f;
				float min_fp = math::min(col.size.x, col.size.z);
				if (math::abs(bottom_y - scene.floor_y) <= 0.06f && min_fp >= 2.5f * col.size.y)
				{
					foreach (other_i, &other : scene.colliders)
					{
						if (other_i == idx || other.is_trigger || other.physics_node_idx >= scene.nodes.len()) continue;
						float[<3>] opos = mat4_mul_point(scene.nodes[other.physics_node_idx].world_mat, other.local_offset);
						if (opos.y > top_y - 0.05f)
						{
							keep_static = true;
							break;
						}
					}
				}
			}

			float mass = 0.0f;
			if (keep_static)
			{
				mass = 0.0f;
			}
			else if (col.has_motion && col.mass > 0.0f)
			{
				mass = col.mass;
			}
			else if (force_dynamic)
			{
				mass = 1.0f;
			}

			bool is_static = mass <= 0.0f;
			if (force_dynamic && !is_static)
			{
				float lift = 0.85f + (float)dyn_lift_idx * 0.14f;
				pos.y += lift;
				dyn_lift_idx++;
			}

			float rest = col.has_custom_restitution ? col.restitution : 0.20f;
			float fric_s = col.has_custom_friction ? col.friction : 0.55f;
			float fric_d = col.has_custom_friction ? col.friction * 0.8f : 0.42f;

			float[<3>] init_lin = { 0, 0, 0 };
			float[<3>] init_ang = { 0, 0, 0 };
			if (!is_static)
			{
				if (force_dynamic)
				{
					init_lin = { ((float)(dyn_lift_idx % 3) - 1.0f) * 0.14f, 0.0f, ((float)(dyn_lift_idx % 2) - 0.5f) * 0.10f };
					init_ang = { 0.35f + (float)(dyn_lift_idx % 3) * 0.22f, 0.2f, -0.3f };
				}
				else
				{
					init_lin = col.init_vel;
					init_ang = col.init_ang_vel;
				}
			}

			collision::CollisionShape sh = self.alloc_shape(col);
			sz body_id = self.next_id++;
			collision::Rigidbody rb = {
				.id = body_id,
				.collider = {
					.translation = pos,
					.scale = { 1, 1, 1 },
					.rotation = { .v = { rot.x, rot.y, rot.z, rot.w } },
					.shape = sh,
				},
				.mass = mass,
				.is_static = is_static,
				.gravity_factor = 1.0f,
				.can_sleep = !force_dynamic || is_static,
				.linear_dampening = col.linear_dampening > 0.0f ? col.linear_dampening : 0.98f,
				.angular_dampening = col.angular_dampening > 0.0f ? col.angular_dampening : 0.96f,
				.linear_velocity = init_lin,
				.angular_velocity = init_ang,
				.material = { .static_friction = fric_s, .dynamic_friction = fric_d, .restitution = rest },
			};
			if (catch self.world.add_body(rb)) continue;

			self.bodies.push({
				.body_id = body_id,
				.node_idx = node_idx,
				.collider_idx = idx,
				.shape_offset = col.local_offset,
				.shape_rot = col.local_rot,
				.shape = col.shape,
				.size = col.size,
				.radius = col.radius,
				.height = col.height,
				.is_static = is_static,
				.is_trigger = false,
			});
		}
		return;
	}

	if (!force_dynamic) return;

	// Fallback for scenes with no authored colliders: create one dynamic box per root visual node.
	sz added = 0;
	for (sz ni = 0; ni < scene.nodes.len(); ni++)
	{
		if (scene.nodes[ni].parent >= 0) continue;
		float[<3>] bmin = { float::max, float::max, float::max };
		float[<3>] bmax = { -float::max, -float::max, -float::max };
		bool any_draw = false;
		foreach (&d : scene.draws)
		{
			if (!node_descends_from(scene, d.node_idx, ni)) continue;
			SceneMeshPrim* pr = &scene.prims[d.prim_idx];
			ColMat4 rel = mat4_mul(mat4_inverse(scene.nodes[ni].world_mat), scene.nodes[d.node_idx].world_mat);
			if (d.has_inst_xform) rel = mat4_mul(rel, d.inst_mat);
			for (int c = 0; c < 8; c++)
			{
				float[<3>] corner = {
					(c & 1) != 0 ? pr.aabb_max.x : pr.aabb_min.x,
					(c & 2) != 0 ? pr.aabb_max.y : pr.aabb_min.y,
					(c & 4) != 0 ? pr.aabb_max.z : pr.aabb_min.z,
				};
				float[<3>] lp = mat4_mul_point(rel, corner);
				if (lp.x < bmin.x) bmin.x = lp.x;
				if (lp.y < bmin.y) bmin.y = lp.y;
				if (lp.z < bmin.z) bmin.z = lp.z;
				if (lp.x > bmax.x) bmax.x = lp.x;
				if (lp.y > bmax.y) bmax.y = lp.y;
				if (lp.z > bmax.z) bmax.z = lp.z;
			}
			any_draw = true;
		}
		if (!any_draw) continue;

		float[<3>] sz_vec = bmax - bmin;
		sz_vec = { math::max(sz_vec.x, 0.08f), math::max(sz_vec.y, 0.08f), math::max(sz_vec.z, 0.08f) };
		float[<3>] offset = (bmin + bmax) * 0.5f;
		float[<3>] pos = mat4_mul_point(scene.nodes[ni].world_mat, offset);
		pos.y += 1.0f + (float)added * 0.3f;
		float[<4>] rot = quat_normalize(scene.nodes[ni].base_r);

		collision::Aabb3* box = mem::new(collision::Aabb3);
		*box = collision::aabb_from_half(sz_vec);
		self.shapes.push(box);

		sz body_id = self.next_id++;
		collision::Rigidbody rb = {
			.id = body_id,
			.collider = {
				.translation = pos,
				.scale = { 1, 1, 1 },
				.rotation = { .v = { rot.x, rot.y, rot.z, rot.w } },
				.shape = box,
			},
			.mass = 1.0f,
			.gravity_factor = 1.0f,
			.can_sleep = true,
			.linear_dampening = 0.92f,
			.angular_dampening = 0.9f,
			.angular_velocity = { 0.45f, 0.25f, -0.35f },
			.material = { .static_friction = 0.6f, .dynamic_friction = 0.45f, .restitution = 0.3f },
		};
		if (catch self.world.add_body(rb)) continue;

		self.bodies.push({
			.body_id = body_id,
			.node_idx = ni,
			.collider_idx = sz::max,
			.shape_offset = offset,
			.shape_rot = { 0, 0, 0, 1 },
			.shape = BOX,
			.size = sz_vec,
			.is_static = false,
		});
		added++;
	}
}

fn collision::CollisionShape PhysicsState.alloc_shape(&self, SceneCollider* col)
{
	switch (col.shape)
	{
		case BOX:
			collision::Aabb3* b = mem::new(collision::Aabb3);
			*b = collision::aabb_from_half(col.size);
			self.shapes.push(b);
			return b;
		case SPHERE:
			collision::Sphere* s = mem::new(collision::Sphere);
			*s = { .center = { 0, 0, 0 }, .radius = math::max(col.radius, 0.02f) };
			self.shapes.push(s);
			return s;
		case CAPSULE:
			collision::Capsule* c = mem::new(collision::Capsule);
			*c = { .height = math::max(col.height, 0.02f), .radius_top = math::max(col.radius, 0.02f), .radius_bottom = math::max(col.radius, 0.02f) };
			self.shapes.push(c);
			return c;
		case CYLINDER:
			collision::Cylinder* c = mem::new(collision::Cylinder);
			*c = { .height = math::max(col.height, 0.02f), .radius_top = math::max(col.radius, 0.02f), .radius_bottom = math::max(col.radius, 0.02f) };
			self.shapes.push(c);
			return c;
		case CONVEX:
			if (col.mesh_verts.len >= 4 && col.mesh_indices.len >= 3)
			{
				collision::Mesh* m = mem::new(collision::Mesh);
				// Leave bvh == null so collision.c3l routes convex hulls through GJK/EPA and manifold expansion.
				*m = collision::create_mesh(col.mesh_verts, col.mesh_indices, self.allocator);
				self.shapes.push(m);
				return m;
			}
			collision::Aabb3* fb = mem::new(collision::Aabb3);
			*fb = collision::aabb_from_half(col.size);
			self.shapes.push(fb);
			return fb;
		case MESH:
			if (col.mesh_verts.len >= 4 && col.mesh_indices.len >= 3)
			{
				collision::Mesh* m = mem::new(collision::Mesh);
				*m = collision::create_mesh(col.mesh_verts, col.mesh_indices, self.allocator);
				m.build_bvh();
				self.shapes.push(m);
				return m;
			}
			collision::Aabb3* fb = mem::new(collision::Aabb3);
			*fb = collision::aabb_from_half(col.size);
			self.shapes.push(fb);
			return fb;
	}
}

fn bool node_descends_from(Scene* scene, sz node_idx, sz ancestor_idx) @local
{
	sz cur = node_idx;
	for (sz step = 0; step < scene.nodes.len() + 1; step++)
	{
		if (cur == ancestor_idx) return true;
		int p = scene.nodes[cur].parent;
		if (p < 0 || (sz)p >= scene.nodes.len()) return false;
		cur = (sz)p;
	}
	return false;
}

fn void PhysicsState.reset(&self, Scene* scene)
{
	self.playing = false;
	self.drop_mode = false;
	foreach (&n : scene.nodes)
	{
		n.phys_override = false;
	}
	scene.update_transforms(0.0f, false);
	self.build_from_scene(scene, force_dynamic: false);
}

fn void PhysicsState.drop_test(&self, Scene* scene)
{
	foreach (&n : scene.nodes)
	{
		n.phys_override = false;
	}
	scene.update_transforms(0.0f, false);
	self.build_from_scene(scene, force_dynamic: true);
	self.playing = true;
	self.sync_to_scene(scene);
}

fn void PhysicsState.step(&self, Scene* scene, float dt)
{
	if (!self.playing || !self.initialized || self.bodies.len() == 0) return;

	float clamped = math::clamp(dt, 0.0f, 0.05f);
	const float FIXED_DT = 1.0f / 60.0f;
	self.accum += clamped;
	int steps = 0;
	while (self.accum >= FIXED_DT && steps < 4)
	{
		self.world.run_step(FIXED_DT, step_count: 4, sub_steps: 4);
		self.accum -= FIXED_DT;
		steps++;
	}
	self.sync_to_scene(scene);
}

fn void PhysicsState.sync_to_scene(&self, Scene* scene)
{
	if (!self.initialized) return;
	foreach (&bref : self.bodies)
	{
		if (bref.is_static || bref.node_idx >= scene.nodes.len()) continue;
		collision::Rigidbody*? rb = self.world.find_body(bref.body_id);
		if (catch rb) continue;
		float[<4>] q = quat_normalize(rb.collider.rotation.v);
		float[<4>] node_r = quat_normalize(quat_mul(q, quat_conj(bref.shape_rot)));
		float[<3>] t = rb.collider.translation;
		ColMat4 rot_mat = mat4_from_trs({ 0, 0, 0 }, node_r, { 1, 1, 1 });
		float[<3>] world_off = mat4_mul_dir(rot_mat, bref.shape_offset);
		SceneNode* n = &scene.nodes[bref.node_idx];
		n.phys_override = true;
		n.phys_r = node_r;
		n.phys_t = t - world_off;
	}
}
