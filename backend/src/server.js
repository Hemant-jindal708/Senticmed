const app = require('./app');
const config = require('./config/env');
const logger = require('./utils/logger');

const server = app.listen(config.port, () => {
  logger.info(`=======================================================`);
  logger.info(`✨ Sentience Backend API Server is running`);
  logger.info(`🌍 Environment: ${config.env}`);
  logger.info(`🚀 Listening on port: ${config.port}`);
  logger.info(`🔥 Firebase Project: ${config.firebase.projectId}`);
  logger.info(`📍 Database Location: ${config.firebase.databaseLocation}`);
  logger.info(`🤖 AI Model Adapter: ${config.modelApi.useMock ? 'Mock Model Adapter (Development)' : config.modelApi.baseUrl}`);
  logger.info(`💻 Frontend UI: http://localhost:${config.port}`);
  logger.info(`🩺 Health Check: http://localhost:${config.port}/api/health`);
  logger.info(`=======================================================`);
});

// Live sync: refresh every connected Google Fit account in the background (no-op if not configured)
require('./services/fitness/googleFitService').startAutoSync();

// Red zone: every hour, daily check-ins left unanswered for 24 h count as ignored (and can escalate),
// also for users who no longer open the app
const wellbeingService = require('./services/wellbeingService');
const runRedZoneSweep = () => wellbeingService.sweepMissedCheckIns()
  .then((r) => { if (r.users_checked) logger.info('Red-zone sweep', r); })
  .catch((err) => logger.error('Red-zone sweep failed', { error: err.message }));
setTimeout(runRedZoneSweep, 60 * 1000).unref();
setInterval(runRedZoneSweep, 60 * 60 * 1000).unref();

// Graceful shutdown handling
function gracefulShutdown(signal) {
  logger.info(`Received ${signal}. Gracefully shutting down HTTP server...`);
  server.close(() => {
    logger.info('HTTP server closed. Exiting process.');
    process.exit(0);
  });
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at Promise', { reason: reason?.message || reason });
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception thrown', { error: err.message, stack: err.stack });
  process.exit(1);
});
