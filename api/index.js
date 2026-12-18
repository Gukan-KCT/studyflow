import { createApp } from '../server/src/app.js';

// Vercel Serverless Function entrypoint: exports the Express app directly
// without calling app.listen() or running startup reconciliation loops.
const app = createApp();

export default app;
