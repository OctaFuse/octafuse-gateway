import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { handleCloudflareControl } from '@/lib/updates/cloudflare-control';
import { updateErrorResponse } from '@/lib/updates/error-response';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ action: string }> }) {
	try { return await handleCloudflareControl(request, (await resolveAdminRequestRuntime(request)).bindings, (await context.params).action); }
	catch (error) { return updateErrorResponse(error); }
}
