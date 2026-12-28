import { createBridge as createBaseBridge } from './webgpu.js';

export function createViewerBridge() {
	const base = createBaseBridge();
	let blendMode = 0;

	const env = {
		...base.env,
		js_set_blend_mode(mode) {
			blendMode = mode | 0;
		},
	};

	function wrapDevice(device) {
		return new Proxy(device, {
			get(target, prop) {
				if (prop === 'createRenderPipeline') {
					return (desc) => {
						let finalDesc = desc;
						if (blendMode === 1 && desc?.fragment?.targets?.length > 0) {
							const t0 = desc.fragment.targets[0];
							finalDesc = {
								...desc,
								fragment: {
									...desc.fragment,
									targets: [
										{
											...t0,
											blend: {
												color: {
													srcFactor: 'src-alpha',
													dstFactor: 'one-minus-src-alpha',
													operation: 'add',
												},
												alpha: {
													srcFactor: 'one',
													dstFactor: 'one-minus-src-alpha',
													operation: 'add',
												},
											},
										},
										...desc.fragment.targets.slice(1),
									],
								},
							};
						}
						return target.createRenderPipeline(finalDesc);
					};
				}
				const value = target[prop];
				return typeof value === 'function' ? value.bind(target) : value;
			},
		});
	}

	return {
		env,
		setMemory(mem) {
			base.setMemory(mem);
		},
		setPreInitialized(adapter, device, queue, canvasContext, canvasFormat) {
			base.setPreInitialized(adapter, wrapDevice(device), queue, canvasContext, canvasFormat);
		},
	};
}
