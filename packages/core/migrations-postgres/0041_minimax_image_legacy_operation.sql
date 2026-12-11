-- 将旧版 MiniMax image-01* 路由与 surface 迁至 images.generations.legacy，
-- 并将未发布的 minimax-h3-image* 适配器统一迁至 minimax 协议与去代际化适配器 ID。
SET search_path TO octafuse_gateway;

UPDATE model_routes
SET upstream_operation = 'images.generations.legacy'
WHERE upstream_protocol = 'minimax'
	AND adapter = 'minimax-image'
	AND upstream_operation = 'images.generations';

UPDATE model_routes
SET upstream_operation = 'images.generations.legacy'
WHERE upstream_protocol = 'minimax'
	AND adapter = 'passthrough'
	AND upstream_operation = 'images.generations'
	AND lower(provider_model_name) LIKE 'image-01%';

UPDATE model_surfaces
SET request_operation = 'images.generations.legacy'
WHERE request_protocol = 'minimax'
	AND request_operation = 'images.generations'
	AND route_pool_id IN (
		SELECT DISTINCT route_pool_id
		FROM model_routes
		WHERE upstream_protocol = 'minimax'
			AND adapter = 'passthrough'
			AND upstream_operation = 'images.generations.legacy'
			AND route_pool_id IS NOT NULL
	)
	AND NOT EXISTS (
		SELECT 1
		FROM model_surfaces existing
		WHERE existing.model_id = model_surfaces.model_id
			AND existing.route_group = model_surfaces.route_group
			AND existing.request_protocol = 'minimax'
			AND existing.request_operation = 'images.generations.legacy'
	);

UPDATE model_routes
SET upstream_protocol = 'minimax',
	adapter = 'minimax-image-generation'
WHERE adapter = 'minimax-h3-image';

UPDATE model_routes
SET upstream_protocol = 'minimax',
	adapter = 'minimax-image-edit'
WHERE adapter = 'minimax-h3-image-edit';
