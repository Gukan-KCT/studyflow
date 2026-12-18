import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { isPrivateNetworkOrigin } from './lib/network.js';
import { globalLimiter } from './middleware/rateLimit.js';
import { notFoundHandler, errorHandler } from './middleware/error.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { subjectsRouter } from './routes/subjects.js';
import { documentsRouter } from './routes/documents.js';
import { settingsRouter } from './routes/settings.js';
import { summariesRouter } from './routes/summaries.js';
import { decksRouter } from './routes/decks.js';
import { quizzesRouter } from './routes/quizzes.js';
import { sharedQuizzesRouter } from './routes/sharedQuizzes.js';
import { chatRouter } from './routes/chat.js';
import { progressRouter } from './routes/progress.js';
import { usageRouter } from './routes/usage.js';
import { jobsRouter } from './routes/jobs.js';
import { guidesRouter } from './routes/guides.js';
import { samplePapersRouter } from './routes/samplePapers.js';
import { modelPapersRouter } from './routes/modelPapers.js';
import { studyTasksRouter } from './routes/studyTasks.js';
import { journeyRouter } from './routes/journey.js';
import { gameRouter } from './routes/game.js';
import { assistantRouter } from './routes/assistant.js';
import { rewardSyncHook } from './services/game/activity.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' }, // allow PDF fetches from the client origin
      contentSecurityPolicy: config.isProd ? undefined : false,
    })
  );

  const allow = [
    config.appUrl.replace(/\/+$/, ''),
    ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
    ...(process.env.VERCEL_PROJECT_PRODUCTION_URL ? [`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`] : []),
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ];
  app.use(
    cors({
      origin(origin, cb) {
        // allow same-origin/no-origin (proxied dev, curl, tests), explicit allow-list,
        // and private LAN origins in non-production so devices on the same Wi-Fi work
        if (!origin || allow.includes(origin) || (!config.isProd && isPrivateNetworkOrigin(origin))) {
          return cb(null, true);
        }
        cb(null, false);
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '5mb' }));
  app.use(cookieParser());
  // API responses are per-user and dynamic — never cacheable by browsers
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(globalLimiter);
  app.use('/api', rewardSyncHook());

  app.use('/', healthRouter);
  app.use('/api', healthRouter);
  app.use('/api', authRouter);
  app.use('/api', sharedQuizzesRouter);
  app.use('/api', subjectsRouter);
  app.use('/api', documentsRouter);
  app.use('/api', settingsRouter);
  app.use('/api', summariesRouter);
  app.use('/api', decksRouter);
  app.use('/api', quizzesRouter);
  app.use('/api', chatRouter);
  app.use('/api', progressRouter);
  app.use('/api', usageRouter);
  app.use('/api', jobsRouter);
  app.use('/api', guidesRouter);
  app.use('/api', samplePapersRouter);
  app.use('/api', modelPapersRouter);
  app.use('/api', studyTasksRouter);
  app.use('/api', journeyRouter);
  app.use('/api', gameRouter);
  app.use('/api', assistantRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
//
