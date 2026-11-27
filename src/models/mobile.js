import { Schema, idField, baseOptions, centsField, immutablePlugin, model } from './common.js';

const SignaCorePackageSchema = new Schema({
  id: idField,
  roId: { type: String, required: true, index: true },
  estimateId: { type: String, required: true },
  estimateVersionId: { type: String, required: true },
  customerId: { type: String, required: true, index: true },
  locationId: { type: String, required: true },
  envelopeId: { type: String, required: true, unique: true },
  provider: { type: String, enum: ['signacore_remote', 'signacore_embedded'], default: 'signacore_embedded' },
  documentHash: { type: String, required: true },
  termsVersion: { type: String, default: 'ft-auth-2026.1' },
  authorizationTerms: { type: String, required: true },
  approvedLineIds: { type: [String], default: [] },
  approvedSummary: { type: [Schema.Types.Mixed], default: [] },
  totalCents: centsField(),
  depositRequiredCents: centsField(),
  status: { type: String, enum: ['pending', 'sent', 'signed', 'declined', 'expired'], default: 'pending', index: true },
  signerName: String,
  signerEmail: String,
  signatureDataUrl: String,
  signatureEvidenceId: String,
  signedPdfUrl: String,
  signedAt: Date,
  ipAddress: String,
  userAgent: String,
  approvalId: String,
  createdBy: String
}, baseOptions());

const CustomerReportLinkSchema = new Schema({
  id: idField,
  tokenHash: { type: String, required: true, unique: true },
  roId: { type: String, required: true, index: true },
  customerId: { type: String, required: true },
  locationId: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: true },
  status: { type: String, enum: ['active', 'revoked'], default: 'active' },
  createdBy: String,
  lastViewedAt: Date,
  viewCount: { type: Number, default: 0 }
}, baseOptions());

const SyncMutationLogSchema = new Schema({
  id: idField,
  clientMutationId: { type: String, required: true },
  userId: { type: String, required: true },
  deviceId: { type: String, required: true },
  aggregateType: { type: String, required: true },
  aggregateId: String,
  action: { type: String, required: true },
  status: { type: String, enum: ['applied', 'duplicate', 'conflict', 'error'], required: true },
  deviceTimestamp: Date,
  serverSyncedAt: { type: Date, default: Date.now },
  result: Schema.Types.Mixed,
  error: String
}, baseOptions());
SyncMutationLogSchema.index({ clientMutationId: 1, userId: 1 }, { unique: true });
SyncMutationLogSchema.plugin(immutablePlugin);

export const SignaCorePackage = model('SignaCorePackage', SignaCorePackageSchema, 'signacorepackages');
export const CustomerReportLink = model('CustomerReportLink', CustomerReportLinkSchema, 'customerreportlinks');
export const SyncMutationLog = model('SyncMutationLog', SyncMutationLogSchema, 'syncmutationlogs');
