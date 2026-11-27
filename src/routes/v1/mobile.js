import { Router } from 'express';
import { z, h, ok, id, cents, reqText, text } from './_helpers.js';
import { validate } from '../../middleware/validate.js';
import { requirePermission, requireStaff } from '../../middleware/auth.js';
import { idempotent } from '../../middleware/idempotency.js';
import * as mobile from '../../services/mobileService.js';

const r = Router();

// ---- Public expiring customer report endpoints (token-authenticated) --------------------
r.get('/public/customer-report/:token', h(async (req, res) => ok(res, await mobile.getCustomerReportByToken(req.params.token))));

// ---- Mobile Device Security & Remote Session Control -----------------------------------
r.post('/devices/register', requireStaff, validate({ body: z.object({
  deviceId: reqText(128), name: text(120).optional(), platform: z.enum(['ios', 'android', 'web', 'unknown']).optional(),
  osVersion: text(40).optional(), appVersion: text(40).optional(), pushToken: text(300).optional(), locationId: id.optional()
}) }), h(async (req, res) => ok(res, { device: await mobile.registerDevice(req, req.body) }, 201)));

r.get('/devices', requireStaff, h(async (req, res) => ok(res, { devices: await mobile.listDevices(req.auth) })));

r.post('/devices/:id/revoke', requireStaff, validate({ body: z.object({ reason: text(500).optional() }).optional() }),
  h(async (req, res) => ok(res, { device: await mobile.revokeDevice(req, req.params.id, req.body?.reason) })));

r.post('/users/:id/remote-logout', requireStaff, validate({ body: z.object({ reason: text(500).optional() }).optional() }),
  h(async (req, res) => ok(res, await mobile.remoteLogoutUser(req, req.params.id, req.body?.reason))));

// ---- Vehicle Intake & OCR Recognition --------------------------------------------------
r.post('/intake/recognize', requireStaff, validate({ body: z.object({
  vehicleId: id.optional(), vinText: text(40).optional(), plateText: text(20).optional(), odometerValue: z.number().min(0).max(5_000_000).optional()
}) }), h(async (req, res) => ok(res, { recognition: await mobile.recognizeIntake(req, req.body) })));

r.post('/repair-orders/:id/intake', requirePermission('ros:write'), validate({ body: z.object({
  platePhotoId: id.optional(), odometerPhotoId: id.optional(), vinPhotoId: id.optional(),
  vinBarcodeVerified: z.boolean().optional(), ocrConfidence: z.number().min(0).max(1).optional(),
  mileageWarning: text(500).optional(),
  exteriorPhotos: z.object({ front: id.optional(), rear: id.optional(), driver: id.optional(), passenger: id.optional() }).optional(),
  damagePhotoIds: z.array(id).optional(), walkaroundVideoId: id.optional(), completedSteps: z.array(text(60)).optional()
}) }), h(async (req, res) => ok(res, { repairOrder: await mobile.saveRoIntake(req, req.params.id, req.body) })));

// ---- SignaCore Authorizations ----------------------------------------------------------
r.get('/repair-orders/:id/signacore', requirePermission('estimates:read'), h(async (req, res) => ok(res, { packages: await mobile.listSignaCorePackages(req.auth, req.params.id) })));

r.post('/repair-orders/:id/signacore', requirePermission('estimates:present'), idempotent(), validate({ body: z.object({
  approvedLineIds: z.array(id).optional(), depositRequiredCents: cents.optional(), termsVersion: text(40).optional()
}) }), h(async (req, res) => ok(res, { package: await mobile.createSignaCorePackage(req, req.params.id, req.body) }, 201)));

r.post('/signacore/:packageId/sign', requirePermission('approvals:record'), idempotent({ required: true }), validate({ body: z.object({
  signerName: reqText(160), signerEmail: text(200).optional(), signatureDataUrl: text(200_000).optional(),
  signatureEvidenceId: id.optional(), declined: z.boolean().optional()
}) }), h(async (req, res) => ok(res, { package: await mobile.signSignaCorePackage(req, req.params.packageId, req.body) })));

// ---- Customer Reports & Expiring Links -------------------------------------------------
r.get('/repair-orders/:id/customer-report', requirePermission('estimates:read'), h(async (req, res) => ok(res, await mobile.getCustomerReportForStaff(req.auth, req.params.id))));

r.post('/repair-orders/:id/customer-report-link', requirePermission('estimates:present'), validate({ body: z.object({
  expiresInHours: z.number().int().min(1).max(720).optional()
}).optional() }), h(async (req, res) => ok(res, { link: await mobile.createCustomerReportLink(req, req.params.id, req.body || {}) }, 201)));

// ---- Offline Sync Engine ---------------------------------------------------------------
r.post('/sync/batch', requireStaff, validate({ body: z.object({
  deviceId: reqText(128),
  mutations: z.array(z.object({
    clientMutationId: reqText(128),
    aggregateType: reqText(60),
    aggregateId: text(128).optional(),
    action: text(60).optional(),
    expectedVersion: z.number().int().optional(),
    deviceTimestamp: z.string().datetime({ offset: true }).optional(),
    payload: z.record(z.any())
  })).max(200)
}) }), h(async (req, res) => ok(res, await mobile.processSyncBatch(req, req.body))));

r.get('/sync/pull', requireStaff, h(async (req, res) => ok(res, await mobile.pullSyncSnapshot(req.auth, req.query))));

// ---- Operational Analytics -------------------------------------------------------------
r.get('/analytics/operations', requirePermission('analytics:location'), h(async (req, res) => ok(res, { operations: await mobile.operationalAnalytics(req.auth, req.query) })));

export default r;
