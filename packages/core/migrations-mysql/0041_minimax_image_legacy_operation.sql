-- 将旧版 MiniMax image-01* 路由与 surface 迁至 images.generations.legacy，
-- 并将未发布的 minimax-h3-image* 适配器统一迁至 minimax 协议与去代际化适配器 ID。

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

UPDATE model_surfaces ms
INNER JOIN (
	SELECT DISTINCT route_pool_id
	FROM model_routes
	WHERE upstream_protocol = 'minimax'
		AND adapter = 'passthrough'
		AND upstream_operation = 'images.generations.legacy'
		AND route_pool_id IS NOT NULL
) legacy_pools ON legacy_pools.route_pool_id = ms.route_pool_id
LEFT JOIN (
	SELECT model_id, route_group
	FROM model_surfaces
	WHERE request_protocol = 'minimax'
		AND request_operation = 'images.generations.legacy'
) existing ON existing.model_id = ms.model_id AND existing.route_group = ms.route_group
SET ms.request_operation = 'images.generations.legacy'
WHERE ms.request_protocol = 'minimax'
	AND ms.request_operation = 'images.generations'
	AND existing.model_id IS NULL;

UPDATE model_routes
SET upstream_protocol = 'minimax',
	adapter = 'minimax-image-generation'
WHERE adapter = 'minimax-h3-image';

UPDATE model_routes
SET upstream_protocol = 'minimax',
	adapter = 'minimax-image-edit'
WHERE adapter = 'minimax-h3-image-edit';
