import type postgres from 'postgres';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { rateLimitRetryAfterSeconds, type ApiKeyRateLimitStore } from './api-key-rate-limit';

/** Opt-in Node/Swarm store. The database clock and a row lock serialize all replicas. */
export function createPostgresRateLimitStore(sql: postgres.Sql): ApiKeyRateLimitStore {
	return {
		async consume(subject, _nowMs, rpm) {
			if (!Number.isSafeInteger(rpm) || rpm < 0 || subject.length > 256) throw new Error('Invalid rate limit subject or RPM');
			return sql.begin(async (tx) => {
				await tx`SET LOCAL lock_timeout = '2s'`;
				await tx`SET LOCAL statement_timeout = '5s'`;
				// Upsert acquires the row lock before returning, including races with expiry cleanup.
				const [row] = await tx`INSERT INTO octafuse_gateway.swarm_rate_windows (subject,times,touched_at) VALUES (${subject},'{}',clock_timestamp())
					ON CONFLICT (subject) DO UPDATE SET touched_at=clock_timestamp() RETURNING times`;
				const [clock] = await tx`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now`;
				const now = Number(clock.now);
				const times: number[] = (row.times as string[]).map(Number).filter((time) => time > now - 60_000);
				// Match the memory store: repeated rejected requests do not extend the window.
				if (times.length < rpm + 1) times.push(now);
				await tx`UPDATE octafuse_gateway.swarm_rate_windows SET times=${tx.array(times, 20)},touched_at=clock_timestamp() WHERE subject=${subject}`;
				return { count: times.length, retryAfterSeconds: rateLimitRetryAfterSeconds(times, rpm, now) };
			});
		},
	};
}

/** Bounded cleanup; never delete a live window or fall back to local counters. */
export async function prunePostgresRateWindows(sql: postgres.Sql) {
	await sql`DELETE FROM octafuse_gateway.swarm_rate_windows WHERE subject IN
		(SELECT subject FROM octafuse_gateway.swarm_rate_windows WHERE touched_at < clock_timestamp() - interval '2 minutes' ORDER BY touched_at LIMIT 1000 FOR UPDATE SKIP LOCKED)`;
}

export function createMySqlRateLimitStore(pool: Pool): ApiKeyRateLimitStore {
	return { async consume(subject, _nowMs, rpm) {
		if (!Number.isSafeInteger(rpm) || rpm < 0 || subject.length > 256 || !/^[\x20-\x7e]+$/.test(subject)) throw new Error('Invalid rate limit subject or RPM');
		const connection = await pool.getConnection();
		let previousLockTimeout: number | undefined;
		try {
			const [[settings]] = await connection.query<RowDataPacket[]>('SELECT @@SESSION.innodb_lock_wait_timeout AS value');
			previousLockTimeout = Number(settings.value);
			await connection.query('SET SESSION innodb_lock_wait_timeout=2'); await connection.beginTransaction();
			await connection.execute("INSERT INTO swarm_rate_windows(subject,times_json,touched_at) VALUES (?,'[]',CURRENT_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE touched_at=CURRENT_TIMESTAMP(3)", [subject]);
			const [[row]] = await connection.execute<RowDataPacket[]>('SELECT times_json FROM swarm_rate_windows WHERE subject=? FOR UPDATE', [subject]);
			const [[clock]] = await connection.query<RowDataPacket[]>('SELECT FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000) AS now_ms');
			const now = Number(clock.now_ms);
			const times: number[] = JSON.parse(String(row.times_json)).map(Number).filter((value: number) => value > now - 60_000);
			if (times.length < rpm + 1) times.push(now);
			await connection.execute('UPDATE swarm_rate_windows SET times_json=?,touched_at=CURRENT_TIMESTAMP(3) WHERE subject=?', [JSON.stringify(times), subject]);
			await connection.commit(); return { count: times.length, retryAfterSeconds: rateLimitRetryAfterSeconds(times, rpm, now) };
		} catch (error) { await connection.rollback().catch(() => {}); throw error; } finally {
			// This pool is shared with business repositories; restore session state before reuse.
			if (previousLockTimeout !== undefined) {
				try { await connection.query('SET SESSION innodb_lock_wait_timeout=?', [previousLockTimeout]); }
				catch { connection.destroy(); }
			}
			connection.release();
		}
	} };
}
export async function pruneMySqlRateWindows(pool: Pool) {
	// A conditional DELETE rechecks touched_at after waiting for any active consumer's row lock.
	await pool.query('DELETE FROM swarm_rate_windows WHERE touched_at < CURRENT_TIMESTAMP(3) - INTERVAL 2 MINUTE LIMIT 1000');
}
