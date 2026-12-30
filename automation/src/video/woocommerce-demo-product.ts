import type { APIRequestContext } from 'playwright';

export type DemoProduct = { id: number; name: string };

export async function resolveWooDemoProduct(
	request: APIRequestContext, { storeUrl, productUrl }: { storeUrl: string; productUrl: string | undefined },
): Promise<DemoProduct> {
	const endpoint = new URL('/wp-json/wc/store/v1/products', storeUrl);
	endpoint.searchParams.set('type', 'simple');
	endpoint.searchParams.set('stock_status[]', 'instock');
	endpoint.searchParams.set('_fields', 'id,name,is_in_stock,is_purchasable,has_options,is_password_protected');
	if (productUrl) {
		const product = new URL(productUrl);
		const id = product.searchParams.get('p');
		const slug = product.pathname.split('/').filter(Boolean).pop();
		if (product.origin !== endpoint.origin || (!id && !slug)) {
			throw new Error('Set WOO_DEMO_PRODUCT_URL to a product permalink on the staging store.');
		}
		if (id) endpoint.searchParams.set('include', id);
		else if (slug) endpoint.searchParams.set('slug', decodeURIComponent(slug));
	}

	const response = await request.get(endpoint.href, {
		timeout: 30_000,
		maxRedirects: 0,
	});
	if (!response.ok() || !response.headers()['content-type']?.includes('application/json')) {
		throw new Error(`WooCommerce Store API did not return the staging product catalogue (HTTP ${response.status()}).`);
	}
	const products = await response.json();
	const product = Array.isArray(products) && products.find((item) =>
		item && Number.isSafeInteger(item.id) && item.id > 0 &&
		typeof item.name === 'string' && item.is_in_stock === true &&
		item.is_purchasable === true && item.has_options === false &&
		item.is_password_protected !== true
	);
	if (!product) {
		throw new Error('WooCommerce found no published, in-stock simple demo product without required options. Check the staging catalogue and WOO_DEMO_PRODUCT_URL.');
	}
	console.log(`Using WooCommerce demo product "${product.name}" (#${product.id}).`);
	return { id: product.id, name: product.name };
}
