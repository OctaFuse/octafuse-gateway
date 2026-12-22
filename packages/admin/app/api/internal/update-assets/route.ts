import { resolveAdminRequestRuntime } from '@/lib/admin-request-runtime';
import { handleArchiveUpload } from '@/lib/updates/cloudflare-archive';
import { updateErrorResponse } from '@/lib/updates/error-response';

export async function POST(request: Request) {
	try { return await handleArchiveUpload(request, (await resolveAdminRequestRuntime(request)).bindings); }
	catch (error) { return updateErrorResponse(error); }
}
