import { Hono } from 'hono';
import { authRoutes } from './routes/auth';
import { adminRoutes } from './routes/admin';
import { oauthRoutes } from './routes/oauth';
import { keyRoutes } from './routes/keys';
import { userRoutes } from './routes/users';
import { modelRoutes } from './routes/models';
import { providerRoutes } from './routes/providers';
import { strategyRoutes } from './routes/admin/strategies';
import { catalogRoutes } from './routes/catalog';
import { healthRoutes } from './routes/health';
import { logsRoutes } from './routes/logs';
import { systemConfigRoutes } from './routes/system-config';
import { migrateRoutes } from './routes/migrate';

import type { Env } from './env';
import { resolveStorage } from './storage';
import { maintenanceGuard } from '../proxy/src/services/maintenance-guard';
import { corsMiddleware } from './middleware/cors';
import { errorHandler } from './middleware/error-handler';

const app = new Hono<Env>();

app.use('*', corsMiddleware);
app.use('*', maintenanceGuard);

app.route('/health', healthRoutes);
app.route('/auth', authRoutes);
app.route('/admin', adminRoutes);
app.route('/oauth', oauthRoutes);
app.route('/keys', keyRoutes);
app.route('/users', userRoutes);
app.route('/models', modelRoutes);
app.route('/providers', providerRoutes);
app.route('/admin/strategies', strategyRoutes);
app.route('/catalog', catalogRoutes);
app.route('/logs', logsRoutes);
app.route('/system-config', systemConfigRoutes);
app.route('/migrate', migrateRoutes);

app.onError(errorHandler);

export default app;
