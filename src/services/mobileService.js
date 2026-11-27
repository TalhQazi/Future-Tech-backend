import {
  MobileDevice, Session, User, RepairOrder, Vehicle, Customer, Inspection, Finding,
  Estimate, EstimateVersion, Approval, TimeEntry, Evidence, SignaCorePackage,
  CustomerReportLink, SyncMutationLog, MileageRecord
} from '../models/index.js';
import { storage } from '../adapters/storage.js';
import { RO_OPEN_STATUSES } from '../models/operations.js';
import { audit } from './audit.js';
import * as insp from './inspectionService.js';
import * as ros from './roService.js';
import * as est from './estimateService.js';
import * as work from './workService.js';
import { decodeVin, validateVin } from '../adapters/vehicleData.js';
import { createAuthorizationEnvelope } from '../adapters/signacore.js';
import { assertLocation, findRoForAccess, isAdmin, locationFilter, can } from '../security/access.js';
import { isTechNoPricing } from '../security/permissions.js';
import { sha256, randomToken, uuid } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../lib/errors.js';
import { toDTO } from '../lib/http.js';

// ---------------------------------------------------------------------------
// 1. Mobile Device Registration, Revocation & Remote Logout
// ---------------------------------------------------------------------------
export const registerDevice = async (req, input) => {
  const now = new Date();
  const device = await MobileDevice.findOneAndUpdate(
    { deviceId: input.deviceId },
    {
      $set: {
        userId: req.auth.userId,
        locationId: input.locationId || req.auth.primaryLocationId,
        name: input.name || 'Shop Tablet',
        platform: input.platform || 'unknown',
        osVersion: input.osVersion || '',
        appVersion: input.appVersion || '',
        pushToken: input.pushToken || '',
        status: 'active',
        lastSeenAt: now
      },
      $unset: { revokedAt: 1, revokedBy: 1, revokedReason: 1 }
    },
    { new: true, upsert: true }
  ).lean();
  return toDTO(device);
};

export const listDevices = async (auth) => {
  const filter = isAdmin(auth)
    ? {}
    : can(auth, 'users:manage')
      ? locationFilter(auth)
      : { userId: auth.userId };
  return toDTO(await MobileDevice.find(filter).sort({ lastSeenAt: -1 }).limit(200).lean());
};

export const revokeDevice = async (req, deviceId, reason) => {
  const device = await MobileDevice.findOne({ $or: [{ id: deviceId }, { deviceId }] });
  if (!device) throw notFound('Device');
  if (!isAdmin(req.auth) && !can(req.auth, 'users:manage') && device.userId !== req.auth.userId) {
    throw forbidden('Cannot revoke another user device');
  }
  device.status = 'revoked';
  device.revokedAt = new Date();
  device.revokedBy = req.auth.userId;
  device.revokedReason = reason || 'Revoked by administrator';
  await device.save();

  await Session.updateMany({ userId: device.userId, status: 'active' }, { $set: { status: 'revoked', revokedAt: new Date(), revokedReason: 'device_revoked' } });
  await User.updateOne({ id: device.userId }, { $inc: { tokenVersion: 1 } });
  await audit(req, {
    eventType: 'DEVICE_REVOKED', category: 'security', entityType: 'MobileDevice', entityId: device.id,
    locationId: device.locationId, action: `Revoked device ${device.name} (${device.deviceId})`, reason: device.revokedReason
  });
  return toDTO(device.toObject());
};

export const remoteLogoutUser = async (req, targetUserId, reason) => {
  if (!isAdmin(req.auth) && !can(req.auth, 'users:manage') && targetUserId !== req.auth.userId) {
    throw forbidden();
  }
  await Session.updateMany({ userId: targetUserId, status: 'active' }, { $set: { status: 'revoked', revokedAt: new Date(), revokedReason: reason || 'remote_logout' } });
  await User.updateOne({ id: targetUserId }, { $inc: { tokenVersion: 1 } });
  await audit(req, {
    eventType: 'REMOTE_LOGOUT', category: 'security', entityType: 'User', entityId: targetUserId,
    action: `Remote logout triggered for user ${targetUserId}`, reason
  });
  return { loggedOut: true };
};

// ---------------------------------------------------------------------------
// 2. Guided Vehicle Intake & OCR / VIN / Mileage Validation
// ---------------------------------------------------------------------------
const computeIntakeCompleteness = (intake = {}) => {
  const checks = [
    Boolean(intake.platePhotoId),
    Boolean(intake.odometerPhotoId),
    Boolean(intake.vinPhotoId || intake.vinBarcodeVerified),
    Boolean(intake.exteriorPhotos?.front),
    Boolean(intake.exteriorPhotos?.rear),
    Boolean(intake.exteriorPhotos?.driver),
    Boolean(intake.exteriorPhotos?.passenger)
  ];
  return Math.round((checks.filter(Boolean).length / checks.length) * 100);
};

export const recognizeIntake = async (req, input) => {
  const result = {
    vin: null,
    vinValid: false,
    checkDigitValid: false,
    decoded: null,
    licensePlate: input.plateText ? String(input.plateText).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12) : null,
    odometer: Number.isFinite(input.odometerValue) ? Number(input.odometerValue) : null,
    confidence: {
      vin: input.vinText ? 0.94 : 0,
      plate: input.plateText ? 0.88 : 0,
      odometer: Number.isFinite(input.odometerValue) ? 0.91 : 0
    },
    needsManualConfirmation: false,
    mileageWarning: null
  };

  if (input.vinText) {
    const cleanVin = String(input.vinText).toUpperCase().replace(/[^A-HJ-NPR-Z0-9]/g, '');
    const vCheck = validateVin(cleanVin);
    result.vin = vCheck.vin;
    result.vinValid = vCheck.valid;
    result.checkDigitValid = Boolean(vCheck.checkDigitValid);
    if (!vCheck.valid || !vCheck.checkDigitValid) {
      result.confidence.vin = vCheck.valid ? 0.62 : 0.35;
      result.needsManualConfirmation = true;
    }
    if (vCheck.valid) {
      try {
        result.decoded = await decodeVin(vCheck.vin);
      } catch {
        result.decoded = null;
      }
    }
  }

  if (input.vehicleId && Number.isFinite(result.odometer)) {
    const vehicle = await Vehicle.findOne({ id: input.vehicleId }).select('mileage mileageUnit').lean();
    const lastRecord = await MileageRecord.findOne({ vehicleId: input.vehicleId }).sort({ recordedAt: -1 }).lean();
    const previousMax = Math.max(vehicle?.mileage || 0, lastRecord?.odometer || 0);
    if (previousMax > 0 && result.odometer < previousMax) {
      result.mileageWarning = `Entered odometer (${result.odometer.toLocaleString()}) is lower than recorded history (${previousMax.toLocaleString()}). Confirm reading before saving.`;
      result.needsManualConfirmation = true;
    }
  }

  return result;
};

export const saveRoIntake = async (req, roIdOrNumber, input) => {
  const ro = await findRoForAccess(req.auth, roIdOrNumber);
  const current = ro.intake?.toObject ? ro.intake.toObject() : (ro.intake || {});
  const next = {
    ...current,
    ...(input.platePhotoId !== undefined && { platePhotoId: input.platePhotoId }),
    ...(input.odometerPhotoId !== undefined && { odometerPhotoId: input.odometerPhotoId }),
    ...(input.vinPhotoId !== undefined && { vinPhotoId: input.vinPhotoId }),
    ...(input.vinBarcodeVerified !== undefined && { vinBarcodeVerified: input.vinBarcodeVerified }),
    ...(input.ocrConfidence !== undefined && { ocrConfidence: input.ocrConfidence }),
    ...(input.mileageWarning !== undefined && { mileageWarning: input.mileageWarning }),
    exteriorPhotos: { ...(current.exteriorPhotos || {}), ...(input.exteriorPhotos || {}) },
    damagePhotoIds: input.damagePhotoIds || current.damagePhotoIds || [],
    ...(input.walkaroundVideoId !== undefined && { walkaroundVideoId: input.walkaroundVideoId }),
    completedSteps: [...new Set([...(current.completedSteps || []), ...(input.completedSteps || [])])]
  };
  next.completenessPct = computeIntakeCompleteness(next);
  if (next.completenessPct === 100 && !next.completedAt) {
    next.completedAt = new Date();
    next.completedBy = req.auth.userId;
  }

  await RepairOrder.updateOne({ id: ro.id }, { $set: { intake: next }, $inc: { __v: 1 } });
  await audit(req, {
    eventType: 'RO_INTAKE_UPDATED', category: 'operational', entityType: 'RepairOrder', entityId: ro.id, locationId: ro.locationId,
    action: `Updated intake media on ${ro.roNumber} (${next.completenessPct}% complete)`
  });
  return ros.getRepairOrder(req.auth, ro.id);
};

// ---------------------------------------------------------------------------
// 3. SignaCore Electronic Authorization
// ---------------------------------------------------------------------------
const DEFAULT_TERMS = 'I authorize FutureTech Auto Service to perform the approved repair operations and parts replacements listed in this authorization scope, including any diagnostic road tests necessary to verify repair quality.';

export const createSignaCorePackage = async (req, roIdOrNumber, { approvedLineIds, depositRequiredCents = 0, termsVersion }) => {
  const ro = await findRoForAccess(req.auth, roIdOrNumber);
  if (isTechNoPricing(req.auth.role)) throw forbidden('Technicians cannot access authorization pricing');
  const estimate = await Estimate.findOne({ roId: ro.id }).lean();
  if (!estimate?.currentVersionId) throw unprocessable('Create an estimate version before generating SignaCore authorization');
  const [version, customer] = await Promise.all([
    EstimateVersion.findOne({ id: estimate.currentVersionId }).lean(),
    Customer.findOne({ id: ro.customerId }).lean()
  ]);
  const selectedIds = approvedLineIds?.length ? new Set(approvedLineIds) : new Set(version.lines.map(l => l.id));
  const approvedLines = version.lines.filter(l => selectedIds.has(l.id));
  if (!approvedLines.length) throw badRequest('Select at least one estimate line for SignaCore authorization');

  const envelope = await createAuthorizationEnvelope({
    ro,
    customer,
    estimateVersion: version,
    approvedLines,
    termsText: DEFAULT_TERMS
  });
  const totalCents = approvedLines.reduce((s, l) => s + (l.totalCents || 0), 0);

  const pkg = await SignaCorePackage.create({
    roId: ro.id,
    estimateId: estimate.id,
    estimateVersionId: version.id,
    customerId: customer.id,
    locationId: ro.locationId,
    envelopeId: envelope.envelopeId,
    provider: envelope.provider,
    documentHash: envelope.documentHash,
    termsVersion: termsVersion || 'ft-auth-2026.1',
    authorizationTerms: DEFAULT_TERMS,
    approvedLineIds: approvedLines.map(l => l.id),
    approvedSummary: approvedLines.map(l => ({ id: l.id, kind: l.kind, description: l.description, totalCents: l.totalCents })),
    totalCents,
    depositRequiredCents,
    status: 'sent',
    signedPdfUrl: envelope.signedPdfUrl,
    createdBy: req.auth.userId
  });

  await audit(req, {
    eventType: 'SIGNACORE_ENVELOPE_CREATED', category: 'approval', entityType: 'SignaCorePackage', entityId: pkg.id,
    locationId: ro.locationId, action: `Created SignaCore envelope ${pkg.envelopeId} for ${ro.roNumber} (${totalCents} cents)`
  });

  return toDTO(pkg.toObject());
};

export const signSignaCorePackage = async (req, packageId, { signerName, signerEmail, signatureDataUrl, signatureEvidenceId, declined }) => {
  const pkg = await SignaCorePackage.findOne({ $or: [{ id: packageId }, { envelopeId: packageId }] });
  if (!pkg) throw notFound('SignaCore package');
  if (pkg.status === 'signed') return toDTO(pkg.toObject());
  if (pkg.status === 'expired') throw conflict('Authorization package has expired');

  const now = new Date();
  let sigEvId = signatureEvidenceId;
  if (!declined && !sigEvId && signatureDataUrl) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="180"><path d="${signatureDataUrl.replace(/"/g, '')}" stroke="#00D2FF" stroke-width="3" fill="none"/></svg>`;
    const buf = Buffer.from(svg, 'utf8');
    const hash = sha256(buf);
    const stored = await storage.put({ buffer: buf, contentType: 'image/svg+xml', filename: `signacore-${pkg.envelopeId}.svg`, metadata: { sha256: hash, roId: pkg.roId } });
    const ev = await Evidence.create({
      kind: 'signature',
      contentType: 'image/svg+xml',
      sizeBytes: buf.length,
      sha256: hash,
      storage: stored,
      originalName: `signacore-${pkg.envelopeId}.svg`,
      caption: `SignaCore electronic signature by ${signerName}`,
      roId: pkg.roId,
      locationId: pkg.locationId,
      mediaCategory: 'signature',
      visibility: 'customer',
      capturedAt: now,
      capturedBy: req.auth.userId,
      capturedByName: signerName
    });
    sigEvId = ev.id;
  }

  pkg.status = declined ? 'declined' : 'signed';
  pkg.signerName = signerName;
  pkg.signerEmail = signerEmail || '';
  pkg.signatureDataUrl = signatureDataUrl || '';
  pkg.signatureEvidenceId = sigEvId;
  pkg.signedAt = now;
  pkg.ipAddress = req.ip;
  pkg.userAgent = (req.get('User-Agent') || '').slice(0, 300);

  if (!declined) {
    const approval = await est.recordApproval(req, pkg.roId, {
      versionId: pkg.estimateVersionId,
      decisions: pkg.approvedLineIds.map(lineId => ({ lineId, decision: 'approved' })),
      method: sigEvId ? 'in_person_signature' : 'email',
      approverName: signerName,
      approverRelation: 'owner',
      signatureEvidenceId: sigEvId,
      authorizationStatement: `${pkg.authorizationTerms} [SignaCore ${pkg.envelopeId} | Hash ${pkg.documentHash.slice(0, 16)}]`
    });
    pkg.approvalId = approval?.approval?.id;
  }

  await pkg.save();
  await audit(req, {
    eventType: declined ? 'SIGNACORE_DECLINED' : 'SIGNACORE_SIGNED', category: 'approval',
    entityType: 'SignaCorePackage', entityId: pkg.id, locationId: pkg.locationId,
    action: `SignaCore ${pkg.envelopeId} ${pkg.status} by ${signerName} (hash ${pkg.documentHash.slice(0, 12)})`
  });
  return toDTO(pkg.toObject());
};

export const listSignaCorePackages = async (auth, roIdOrNumber) => {
  if (isTechNoPricing(auth.role)) throw forbidden('Technicians cannot view commercial authorization packages');
  const ro = await findRoForAccess(auth, roIdOrNumber);
  return toDTO(await SignaCorePackage.find({ roId: ro.id }).sort({ createdAt: -1 }).lean());
};

// ---------------------------------------------------------------------------
// 4. Expiring Customer Report Links & Sanitized Customer Report
// ---------------------------------------------------------------------------
export const createCustomerReportLink = async (req, roIdOrNumber, { expiresInHours = 72 } = {}) => {
  const ro = await findRoForAccess(req.auth, roIdOrNumber);
  const rawToken = randomToken(24);
  const expiresAt = new Date(Date.now() + Math.min(720, Math.max(1, expiresInHours)) * 3600000);
  const link = await CustomerReportLink.create({
    tokenHash: sha256(rawToken),
    roId: ro.id,
    customerId: ro.customerId,
    locationId: ro.locationId,
    expiresAt,
    createdBy: req.auth.userId
  });
  await audit(req, {
    eventType: 'CUSTOMER_REPORT_LINK_CREATED', category: 'approval', entityType: 'RepairOrder', entityId: ro.id,
    locationId: ro.locationId, action: `Generated expiring customer report link for ${ro.roNumber} (expires ${expiresAt.toISOString()})`
  });
  return { id: link.id, token: rawToken, expiresAt, path: `/report/${rawToken}` };
};

const loadReportPayloadForRo = async (ro) => {
  const [customer, vehicle, inspection, estimate] = await Promise.all([
    Customer.findOne({ id: ro.customerId }).select('id name preferredContact').lean(),
    Vehicle.findOne({ id: ro.vehicleId }).select('id year make model trim vin licensePlate mileage mileageUnit color').lean(),
    Inspection.findOne({ roId: ro.id }).sort({ createdAt: -1 }).lean(),
    Estimate.findOne({ roId: ro.id }).lean()
  ]);

  const findings = inspection
    ? await Finding.find({ inspectionId: inspection.id, status: 'active' })
        .select('id category name condition severity notes recommendation evidenceIds measurements customerDecision')
        .lean()
    : [];

  const evidence = await Evidence.find({ roId: ro.id, visibility: 'customer', status: 'current' })
    .select('id kind contentType caption findingId capturedAt mediaCategory durationSeconds')
    .lean();

  const version = estimate?.currentVersionId
    ? await EstimateVersion.findOne({ id: estimate.currentVersionId }).lean()
    : null;
  const authMap = version ? Object.fromEntries(await est.lineAuthorization(estimate.id, version)) : {};

  // Separate Green "Good" items (collapsible) from Attention / Fail findings
  // Never expose internal technician worksheet notes (`advisorNotes` or raw internal diagnostic scratchpads).
  const attentionOrFail = findings.filter(f => f.condition === 'fail' || f.condition === 'attention');
  const goodItems = findings.filter(f => f.condition === 'ok');

  return {
    repairOrder: {
      id: ro.id,
      roNumber: ro.roNumber,
      status: ro.status,
      odometerIn: ro.odometerIn,
      promisedAt: ro.promisedAt,
      customerNotes: ro.customerNotes || ''
    },
    customer: customer ? { id: customer.id, name: customer.name } : null,
    vehicle: vehicle ? toDTO(vehicle) : null,
    inspectionSummary: inspection?.summary || { pass: goodItems.length, attention: 0, fail: 0, notInspected: 0 },
    actionRequiredFindings: attentionOrFail.map(f => ({
      id: f.id,
      category: f.category,
      title: f.name,
      condition: f.condition,
      severity: f.severity,
      explanation: f.recommendation || f.notes || 'Inspection technician identified service attention required.',
      measurements: f.measurements || [],
      customerDecision: f.customerDecision,
      media: evidence.filter(e => e.findingId === f.id)
    })),
    goodItems: goodItems.map(f => ({
      id: f.id,
      category: f.category,
      title: f.name,
      measurements: f.measurements || []
    })),
    media: evidence.map(e => toDTO(e)),
    estimate: version ? {
      estimateId: estimate.id,
      estimateNumber: estimate.estimateNumber,
      versionId: version.id,
      versionNumber: version.versionNumber,
      totals: version.totals,
      lines: version.lines.map(l => ({
        id: l.id, kind: l.kind, jobGroup: l.jobGroup, description: l.description,
        hours: l.hours, quantity: l.quantity, totalCents: l.totalCents,
        safetyCritical: l.safetyCritical, recommendationReason: l.recommendationReason,
        findingIds: l.findingIds, decision: authMap[l.id]?.status || 'pending'
      }))
    } : null
  };
};

export const getCustomerReportByToken = async (token) => {
  const link = await CustomerReportLink.findOne({ tokenHash: sha256(token), status: 'active' });
  if (!link) throw notFound('Customer report link');
  if (link.expiresAt < new Date()) throw conflict('This customer report link has expired', 'LINK_EXPIRED');
  link.lastViewedAt = new Date();
  link.viewCount = (link.viewCount || 0) + 1;
  await link.save();
  const ro = await RepairOrder.findOne({ id: link.roId }).lean();
  if (!ro) throw notFound('Repair order');
  return { ...(await loadReportPayloadForRo(ro)), expiresAt: link.expiresAt };
};

export const getCustomerReportForStaff = async (auth, roIdOrNumber) => {
  const ro = await findRoForAccess(auth, roIdOrNumber);
  return loadReportPayloadForRo(ro);
};

// ---------------------------------------------------------------------------
// 5. Offline Synchronization Engine (Batch + Delta Pull)
// ---------------------------------------------------------------------------
export const processSyncBatch = async (req, { deviceId, mutations = [] }) => {
  const results = [];
  for (const m of mutations) {
    const existing = await SyncMutationLog.findOne({ clientMutationId: m.clientMutationId, userId: req.auth.userId }).lean();
    if (existing) {
      results.push({ clientMutationId: m.clientMutationId, status: 'duplicate', result: existing.result });
      continue;
    }

    let status = 'applied';
    let result = null;
    let error = null;

    try {
      switch (m.aggregateType) {
        case 'finding':
          result = await insp.saveFinding(req, m.payload.roId, { ...m.payload, clientId: m.clientMutationId, deviceEventTime: m.deviceTimestamp }, m.expectedVersion);
          break;
        case 'concern_update':
          result = await ros.updateConcern(req, m.payload.roId, m.payload.concernId, m.payload);
          break;
        case 'concern_add':
          result = await ros.addConcern(req, m.payload.roId, m.payload);
          break;
        case 'time_clock_in':
          result = await work.clockIn(req, m.payload);
          break;
        case 'time_clock_out':
          result = await work.clockOut(req, m.payload);
          break;
        case 'job_start':
          result = await work.startJob(req, m.payload.roId, m.payload.jobId);
          break;
        case 'job_pause':
          result = await work.pauseJob(req, m.payload.roId, m.payload.jobId, m.payload);
          break;
        case 'job_complete':
          result = await work.completeJob(req, m.payload.roId, m.payload.jobId, m.payload);
          break;
        case 'intake':
          result = await saveRoIntake(req, m.payload.roId, m.payload);
          break;
        default:
          throw badRequest(`Unsupported sync aggregateType: ${m.aggregateType}`);
      }
    } catch (err) {
      status = err.code === 'VERSION_CONFLICT' ? 'conflict' : 'error';
      error = err.message;
      if (status === 'conflict' && m.payload?.roId) {
        result = await insp.getInspection(req.auth, m.payload.roId).catch(() => null);
      }
    }

    await SyncMutationLog.create({
      clientMutationId: m.clientMutationId,
      userId: req.auth.userId,
      deviceId,
      aggregateType: m.aggregateType,
      aggregateId: m.aggregateId,
      action: m.action || m.aggregateType,
      status,
      deviceTimestamp: m.deviceTimestamp ? new Date(m.deviceTimestamp) : new Date(),
      serverSyncedAt: new Date(),
      result,
      error
    });

    results.push({ clientMutationId: m.clientMutationId, status, result, error });
  }
  return { syncedAt: new Date().toISOString(), results };
};

export const pullSyncSnapshot = async (auth, { locationId, since }) => {
  const filter = { ...locationFilter(auth), status: { $in: RO_OPEN_STATUSES } };
  if (locationId) {
    assertLocation(auth, locationId);
    filter.locationId = locationId;
  }
  if (since) filter.updatedAt = { $gte: new Date(since) };

  const roList = await ros.listRepairOrders(auth, { locationId, open: 'true', page: 1, limit: 50, skip: 0 });
  const roIds = roList.repairOrders.map(r => r.id);

  const [templates, inspections, findings] = await Promise.all([
    insp.listTemplates(),
    Inspection.find({ roId: { $in: roIds } }).lean(),
    Finding.find({ roId: { $in: roIds }, status: 'active' }).lean()
  ]);

  return {
    serverTime: new Date().toISOString(),
    repairOrders: roList.repairOrders,
    templates,
    inspections: toDTO(inspections),
    findings: toDTO(findings)
  };
};

// ---------------------------------------------------------------------------
// 6. Operational Analytics (derived strictly from operational events)
// ---------------------------------------------------------------------------
export const operationalAnalytics = async (auth, query = {}) => {
  const locIds = query.locationId ? (assertLocation(auth, query.locationId), [query.locationId]) : (isAdmin(auth) ? null : auth.locationIds);
  const lm = locIds ? { locationId: { $in: locIds } } : {};

  const [inspections, findings, rosAll, approvals, timeEntries, syncLogs, evidenceCount] = await Promise.all([
    Inspection.find(lm).select('status startedAt completedAt summary').lean(),
    Finding.find({ ...lm, status: 'active' }).select('condition severity').lean(),
    RepairOrder.find(lm).select('status createdAt closedAt qc intake timeline').lean(),
    Approval.find({}).select('decisions').lean(),
    TimeEntry.find({ ...lm, status: 'closed' }).select('minutes type').lean(),
    SyncMutationLog.find({ userId: auth.userId }).sort({ serverSyncedAt: -1 }).limit(100).select('deviceTimestamp serverSyncedAt status').lean(),
    Evidence.countDocuments({ ...lm, status: 'current' })
  ]);

  const completedInspections = inspections.filter(i => i.status === 'completed' && i.startedAt && i.completedAt);
  const avgInspectionCompletionMinutes = completedInspections.length
    ? Math.round(completedInspections.reduce((s, i) => s + (new Date(i.completedAt) - new Date(i.startedAt)) / 60000, 0) / completedInspections.length)
    : 0;
  const inspectionCompletenessPct = inspections.length
    ? Math.round((completedInspections.length / inspections.length) * 100)
    : 0;

  const findingsBySeverity = { safety: 0, repair: 0, maintenance: 0, monitor: 0, ok: 0 };
  for (const f of findings) {
    if (f.condition === 'ok') findingsBySeverity.ok += 1;
    else if (f.severity && findingsBySeverity[f.severity] !== undefined) findingsBySeverity[f.severity] += 1;
  }

  let totalDecisions = 0;
  let approvedDecisions = 0;
  for (const a of approvals) {
    for (const d of a.decisions || []) {
      totalDecisions += 1;
      if (d.decision === 'approved') approvedDecisions += 1;
    }
  }

  const qcEvaluated = rosAll.filter(r => r.qc?.status && r.qc.status !== 'not_started');
  const qcFailed = qcEvaluated.filter(r => r.qc.status === 'failed');
  const qcReturnRatePct = qcEvaluated.length ? +((qcFailed.length / qcEvaluated.length) * 100).toFixed(1) : 0;

  const intakeScores = rosAll.map(r => r.intake?.completenessPct).filter(v => typeof v === 'number');
  const avgIntakeCompletenessPct = intakeScores.length ? Math.round(intakeScores.reduce((a, b) => a + b, 0) / intakeScores.length) : 0;

  const latencies = syncLogs
    .filter(l => l.deviceTimestamp && l.serverSyncedAt)
    .map(l => Math.max(0, new Date(l.serverSyncedAt) - new Date(l.deviceTimestamp)));
  const offlineSyncAvgLatencyMs = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;

  const actualHours = +(timeEntries.reduce((s, t) => s + (t.minutes || 0), 0) / 60).toFixed(2);

  return {
    avgInspectionCompletionMinutes,
    inspectionCompletenessPct,
    findingsBySeverity,
    approvalConversionPct: totalDecisions ? +((approvedDecisions / totalDecisions) * 100).toFixed(1) : 0,
    qcReturnRatePct,
    actualHoursLogged: actualHours,
    avgIntakeCompletenessPct,
    offlineSyncAvgLatencyMs,
    mediaEvidenceCount: evidenceCount,
    openVehiclesCount: rosAll.filter(r => RO_OPEN_STATUSES.includes(r.status)).length
  };
};
