import { UpdateError } from './types';

/** Shared by browser routes and signed runner callbacks; independent of either route tree. */
export function updateErrorResponse(error: unknown) {
	const e = error instanceof UpdateError ? error : new UpdateError(503, 'UPDATE_RESULT_UNKNOWN', 'Update state cannot be confirmed. Inspect the host.');
	return Response.json({ success: false, code: e.code, message: e.message, ...(e.updateId ? { updateId: e.updateId } : {}) }, { status: e.status, headers: { 'Cache-Control': 'no-store' } });
}
