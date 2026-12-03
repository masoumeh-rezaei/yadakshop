import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { asyncHandler } from '../utils/async-handler.js';
import { validWebSubscription, validWebPushEndpoint, webPushPublicKey, registerWebSubscription, unregisterWebSubscription, queueWebPushTest, WebPushError, wakeWebPushWorker } from '../services/web-push.service.js';
const router = Router();
router.use(authenticate, authorize('ADMIN'));
router.get('/config', asyncHandler(async (_req, res) => {
  res.json({ success: true, data: { publicKey: await webPushPublicKey() } });
}));
router.post('/subscription', asyncHandler(async (req, res) => {
  if (!validWebSubscription(req.body?.subscription)) { res.status(400).json({ success: false, message: 'اشتراک اعلان مرورگر معتبر نیست.' }); return; }
  await registerWebSubscription(req.user!.id, req.body.subscription);
  res.json({ success: true, data: null });
}));
router.delete('/subscription', asyncHandler(async (req, res) => {
  if (!validWebPushEndpoint(req.body?.endpoint)) { res.status(400).json({ success: false, message: 'اشتراک اعلان معتبر نیست.' }); return; }
  await unregisterWebSubscription(req.user!.id, req.body.endpoint);
  res.json({ success: true, data: null });
}));
router.post('/test', asyncHandler(async (req, res) => {
  if (!validWebPushEndpoint(req.body?.endpoint)) { res.status(400).json({ success: false, message: 'اشتراک اعلان معتبر نیست.' }); return; }
  try {
    await queueWebPushTest(req.user!.id, req.body.endpoint); void wakeWebPushWorker();
    res.json({ success: true, data: { queued: true, delaySeconds: 5 } });
  } catch (error) {
    if (error instanceof WebPushError) res.status(error.status).json({ success: false, message: error.message }); else throw error;
  }
}));
router.use((_error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.warn('Browser notification API unavailable; check database connectivity and migration 005.');
  res.status(503).json({ success: false, message: 'ارتباط با سرویس اعلان مرورگر برقرار نشد؛ دوباره تلاش کنید.' });
});
export default router;
