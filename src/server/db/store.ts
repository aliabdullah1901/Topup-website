import crypto from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env.ts';
import { blindIndex, encrypt, hashSecretSync, safeDecrypt } from '../utils/crypto.ts';
import {
  getInitialOrderStatusForApprovedPayment,
  resolvePackageRouting,
  type CategoryMode,
  type ProviderCode,
  type RoutingMode,
} from '../utils/routing.ts';
import mongoose from 'mongoose';
import {
  AdminUserModel,
  AuditLogModel,
  CategoryModel,
  connectMongoose,
  CustomerModel,
  DeviceAuditLogModel,
  InvitationCodeModel,
  isMongooseConnected,
  ManualOrderQueueModel,
  OrderMessageModel,
  OrderModel,
  PackageModel,
  PaymentMethodModel,
  PriceGroupModel,
  ProviderCatalogItemModel,
  ProviderMappingModel,
  ProviderSyncStatusModel,
  RegisteredDeviceModel,
  RevokedSessionModel,
  WalletBalanceIntegrityModel,
  WalletTransactionModel,
  WebhookEventModel,
} from './mongoose.ts';

export interface WalletIntegrityState {
  customerId: string;
  walletBalance: number;
  unpaidLedgerBalance: number;
  creditLimit: number;
  version: number;
}

export interface NormalizedProviderItemInput {
  provider: ProviderCode;
  externalSkuOrPid: string;
  title: string;
  categorySlug: string;
  priceUsdCents: number;
  effectiveCostUsdCents: number;
  costExactUsd?: string;
  inStock: boolean;
  stockCount: number | null;
  fulfillmentType: string;
  regionalPricing: boolean;
  requiredFields: Array<{ key: string; label: string; required: boolean }>;
  rawUpdatedAt: string;
}

export interface CandidateMapping {
  provider: ProviderCode;
  externalSkuOrPid: string;
  priority: number;
  costCents: number;
  inStock: boolean;
  regionalPricing: boolean;
}

export interface AuditEntry {
  actorType: 'ADMIN' | 'CUSTOMER' | 'SYSTEM';
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
}

export function getDbEngine(): 'mongoose' {
  return 'mongoose';
}

function computeBalanceHmac(state: WalletIntegrityState): string {
  const payload = `${state.customerId}:${state.walletBalance}:${state.unpaidLedgerBalance}:${state.creditLimit}:${state.version}`;
  return crypto.createHmac('sha256', env.blindIndexKey).update(payload, 'utf8').digest('hex');
}

export function computeTransactionHmac(
  txId: string,
  customerId: string,
  type: string,
  amount: number,
  status: string
): string {
  const payload = `tx:${txId}:${customerId}:${type}:${amount}:${status}`;
  return crypto.createHmac('sha256', env.blindIndexKey).update(payload, 'utf8').digest('hex');
}

function isUniqueConstraintError(err: any): boolean {
  const msg = String(err?.message || '');
  return err?.code === 11000 || msg.includes('duplicate key');
}

async function decrementUnpaidLedgerFloorZero(customerId: string, amount: number): Promise<void> {
  if (amount <= 0) return;
  // Standard atomic $inc avoids Mongoose updatePipeline compatibility issues across versions
  const dec = await CustomerModel.findOneAndUpdate(
    { _id: customerId, unpaidLedgerBalance: { $gte: amount } },
    { $inc: { unpaidLedgerBalance: -amount } },
    { returnDocument: 'after' }
  );
  if (!dec) {
    await CustomerModel.updateOne(
      { _id: customerId, unpaidLedgerBalance: { $gt: 0 } },
      { $set: { unpaidLedgerBalance: 0 } }
    );
  }
}

async function seedMongooseDefaults(): Promise<void> {
  const now = new Date().toISOString();
  // Store starts empty by default (0 categories, 0 products) until Admin creates them.
  if (env.adminUsername && env.adminPassword) {
    const uHash = blindIndex(env.adminUsername);
    const passHash = hashSecretSync(env.adminPassword);
    await AdminUserModel.findOneAndUpdate(
      { usernameHash: uHash },
      {
        $set: { passwordHash: passHash, usernameEnc: encrypt(env.adminUsername) },
        $setOnInsert: {
          _id: uuidv4(),
          usernameHash: uHash,
          role: 'ADMIN',
          createdAt: now,
        },
      },
      { upsert: true }
    );
  }
}

export const store = {
  async init(): Promise<void> {
    if (!env.mongodbUri) {
      throw new Error('MONGODB_URI is required. Set your MongoDB connection string in environment variables.');
    }
    await connectMongoose(env.mongodbUri);
    await seedMongooseDefaults();
    try {
      const fixed = await this.reconcileStuckCancelRefunds();
      if (fixed > 0) {
        console.info(`[db] Reconciled ${fixed} cancelled order refund(s) onto customer balances.`);
      }
    } catch (err: any) {
      console.warn('[db] Could not reconcile stuck refunds on startup:', err?.message || err);
    }
    console.info('[db] Connected to MongoDB via Mongoose.');
  },

  async checkHealth(): Promise<void> {
    if ((await AdminUserModel.collection.conn.db?.admin().ping()) === undefined) {
      throw new Error('Mongo ping failed');
    }
  },

  // -------------------------------------------------------------------------
  // AUDIT
  // -------------------------------------------------------------------------
  async logAudit(entry: AuditEntry): Promise<void> {
    const id = uuidv4();
    const createdAt = new Date().toISOString();
    const metadataJson = JSON.stringify(entry.metadata || {});
    await AuditLogModel.create({
      _id: id,
      actorType: entry.actorType,
      actorId: entry.actorId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      metadataJson,
      createdAt,
    });
  },

  async listAuditLogsPaginated(page: number, pageSize: number) {
    const [total, rows] = await Promise.all([
      AuditLogModel.countDocuments(),
      AuditLogModel.find().sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
    ]);
    return {
      total,
      logs: rows.map((r: any) => ({
        id: r._id,
        actorType: r.actorType,
        actorId: r.actorId,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        metadata: (() => {
          try {
            return JSON.parse(r.metadataJson);
          } catch {
            return {};
          }
        })(),
        createdAt: r.createdAt,
      })),
    };
  },

  async listAuditLogsForExport() {
    const rows = await AuditLogModel.find().sort({ createdAt: -1 }).limit(1000).lean();
    return rows.map((r: any) => ({
      createdAt: r.createdAt,
      actorType: r.actorType,
      actorId: r.actorId,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      metadataJson: r.metadataJson,
    }));
  },

  // -------------------------------------------------------------------------
  // ADMIN AUTH
  // -------------------------------------------------------------------------
  async findAdminByUsernameHash(usernameHash: string) {
    const doc = (await AdminUserModel.findOne({ usernameHash }).lean()) as any;
    if (!doc) return null;
    return { id: doc._id, usernameEnc: doc.usernameEnc, passwordHash: doc.passwordHash, role: doc.role };
  },

  async findAdminById(id: string) {
    const doc = (await AdminUserModel.findById(id).lean()) as any;
    if (!doc) return null;
    return { id: doc._id, usernameEnc: doc.usernameEnc, role: doc.role };
  },

  // -------------------------------------------------------------------------
  // WALLET INTEGRITY
  // -------------------------------------------------------------------------
  async writeWalletIntegrity(state: WalletIntegrityState): Promise<void> {
    const now = new Date().toISOString();
    const walletBalanceEnc = encrypt(String(state.walletBalance));
    const unpaidLedgerEnc = encrypt(String(state.unpaidLedgerBalance));
    const creditLimitEnc = encrypt(String(state.creditLimit));
    const integrityHmac = computeBalanceHmac(state);

    await WalletBalanceIntegrityModel.findByIdAndUpdate(
      state.customerId,
      {
        $set: {
          walletBalanceEnc,
          unpaidLedgerEnc,
          creditLimitEnc,
          integrityHmac,
          version: state.version,
          updatedAt: now,
        },
      },
      { upsert: true }
    );
  },

  async verifyAndReadWalletIntegrity(customerId: string): Promise<WalletIntegrityState> {
    const c = (await CustomerModel.findById(customerId).lean()) as any;
    if (!c) throw new Error('CUSTOMER_NOT_FOUND');

    const customer = {
      id: c._id,
      walletBalance: c.walletBalance,
      unpaidLedgerBalance: c.unpaidLedgerBalance,
      creditLimit: c.creditLimit,
    };

    const r = (await WalletBalanceIntegrityModel.findById(customerId).lean()) as any;
    const integrity = r
      ? {
          walletBalanceEnc: r.walletBalanceEnc,
          integrityHmac: r.integrityHmac,
          version: r.version,
        }
      : null;

    if (!integrity) {
      const initial: WalletIntegrityState = {
        customerId,
        walletBalance: customer.walletBalance,
        unpaidLedgerBalance: customer.unpaidLedgerBalance,
        creditLimit: customer.creditLimit,
        version: 1,
      };
      await this.writeWalletIntegrity(initial);
      return initial;
    }

    const expectedHmac = computeBalanceHmac({
      customerId,
      walletBalance: customer.walletBalance,
      unpaidLedgerBalance: customer.unpaidLedgerBalance,
      creditLimit: customer.creditLimit,
      version: integrity.version,
    });

    const a = Buffer.from(integrity.integrityHmac, 'utf8');
    const b = Buffer.from(expectedHmac, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      if (env.hasEphemeralCrypto) {
        const resealed: WalletIntegrityState = {
          customerId,
          walletBalance: customer.walletBalance,
          unpaidLedgerBalance: customer.unpaidLedgerBalance,
          creditLimit: customer.creditLimit,
          version: integrity.version + 1,
        };
        await this.writeWalletIntegrity(resealed);
        return resealed;
      }
      throw new Error('LEDGER_INTEGRITY_MISMATCH');
    }

    const decWallet = Number(safeDecrypt(integrity.walletBalanceEnc));
    if (Number.isFinite(decWallet) && decWallet !== customer.walletBalance && !env.hasEphemeralCrypto) {
      throw new Error('LEDGER_INTEGRITY_MISMATCH');
    }

    return {
      customerId,
      walletBalance: customer.walletBalance,
      unpaidLedgerBalance: customer.unpaidLedgerBalance,
      creditLimit: customer.creditLimit,
      version: integrity.version,
    };
  },

  async syncWalletIntegrityFromDb(customerId: string): Promise<void> {
    const c = (await CustomerModel.findById(customerId).lean()) as any;
    if (!c) return;
    const r = (await WalletBalanceIntegrityModel.findById(customerId).lean()) as any;
    await this.writeWalletIntegrity({
      customerId,
      walletBalance: c.walletBalance,
      unpaidLedgerBalance: c.unpaidLedgerBalance,
      creditLimit: c.creditLimit,
      version: (r?.version ?? 0) + 1,
    });
  },

  // -------------------------------------------------------------------------
  // CUSTOMERS
  // -------------------------------------------------------------------------
  async findCustomerById(id: string) {
    const r = (await CustomerModel.findById(id).lean()) as any;
    if (!r) return null;
    return {
      id: r._id,
      displayNameEnc: r.displayNameEnc,
      contactEnc: r.contactEnc,
      customerType: r.customerType as 'REGULAR' | 'NON_REGULAR',
      status: r.status as 'ACTIVE' | 'BLOCKED',
      walletBalance: r.walletBalance,
      creditLimit: r.creditLimit,
      unpaidLedgerBalance: r.unpaidLedgerBalance,
      accessCodeHash: r.accessCodeHash,
      inviteTokenHash: r.inviteTokenHash,
      inviteExpiresAt: r.inviteExpiresAt,
      inviteVerified: r.inviteVerified !== false,
      createdAt: r.createdAt,
    };
  },

  async findCustomerByBlindIndex(contactBlindIndex: string) {
    const r = (await CustomerModel.findOne({ contactBlindIndex }).lean()) as any;
    if (!r) return null;
    return {
      id: r._id,
      displayNameEnc: r.displayNameEnc,
      contactEnc: r.contactEnc,
      customerType: r.customerType as 'REGULAR' | 'NON_REGULAR',
      status: r.status as 'ACTIVE' | 'BLOCKED',
      walletBalance: r.walletBalance,
      creditLimit: r.creditLimit,
      unpaidLedgerBalance: r.unpaidLedgerBalance,
      accessCodeHash: r.accessCodeHash,
      inviteTokenHash: r.inviteTokenHash,
      inviteExpiresAt: r.inviteExpiresAt,
      inviteVerified: r.inviteVerified !== false,
    };
  },

  async findCustomerByInviteHash(inviteTokenHash: string) {
    const r = (await CustomerModel.findOne({ inviteTokenHash }).lean()) as any;
    if (!r) return null;
    return {
      id: r._id,
      displayNameEnc: r.displayNameEnc,
      contactEnc: r.contactEnc,
      customerType: r.customerType as 'REGULAR' | 'NON_REGULAR',
      status: r.status as 'ACTIVE' | 'BLOCKED',
      walletBalance: r.walletBalance,
      creditLimit: r.creditLimit,
      unpaidLedgerBalance: r.unpaidLedgerBalance,
      inviteExpiresAt: r.inviteExpiresAt,
    };
  },

  async consumeCustomerInvite(customerId: string, inviteTokenHash: string): Promise<boolean> {
    const updated = await CustomerModel.findOneAndUpdate(
      { _id: customerId, inviteTokenHash, status: 'ACTIVE' },
      { $set: { inviteTokenHash: null, inviteExpiresAt: null, inviteVerified: true } }
    );
    return Boolean(updated);
  },

  async listCustomers() {
    const nowIso = new Date().toISOString();
    const rows = (await CustomerModel.find().sort({ createdAt: -1 }).lean()) as any[];
    return rows.map((r) => ({
      id: r._id,
      displayName: safeDecrypt(r.displayNameEnc),
      contact: safeDecrypt(r.contactEnc),
      customerType: r.customerType,
      status: r.status,
      walletBalance: r.walletBalance,
      creditLimit: r.creditLimit,
      unpaidLedgerBalance: r.unpaidLedgerBalance,
      hasActiveInvite: false,
      inviteVerified: true,
      inviteExpiresAt: null,
      createdAt: r.createdAt,
    }));
  },

  async createCustomer(input: {
    id: string;
    displayNameEnc: string;
    contactEnc: string;
    contactBlindIndex: string;
    accessCodeHash: string;
    customerType: 'REGULAR' | 'NON_REGULAR';
    walletBalance: number;
    creditLimit: number;
    inviteTokenHash: string | null;
    inviteExpiresAt: string | null;
    inviteVerified?: boolean;
    createdAt: string;
  }): Promise<void> {
    const verified = input.inviteVerified !== undefined ? input.inviteVerified : !input.inviteTokenHash;
    await CustomerModel.create({
      _id: input.id,
      displayNameEnc: input.displayNameEnc,
      contactEnc: input.contactEnc,
      contactBlindIndex: input.contactBlindIndex,
      accessCodeHash: input.accessCodeHash,
      customerType: input.customerType,
      status: 'ACTIVE',
      walletBalance: input.walletBalance,
      creditLimit: input.creditLimit,
      unpaidLedgerBalance: 0,
      inviteTokenHash: input.inviteTokenHash,
      inviteExpiresAt: input.inviteExpiresAt,
      inviteVerified: verified,
      createdAt: input.createdAt,
    });
    await this.writeWalletIntegrity({
      customerId: input.id,
      walletBalance: input.walletBalance,
      unpaidLedgerBalance: 0,
      creditLimit: input.creditLimit,
      version: 1,
    });
  },

  async updateCustomer(
    customerId: string,
    patch: { customerType: 'REGULAR' | 'NON_REGULAR'; creditLimit: number; accessCodeHash: string }
  ): Promise<void> {
    await this.verifyAndReadWalletIntegrity(customerId);
    await CustomerModel.updateOne(
      { _id: customerId },
      {
        $set: {
          customerType: patch.customerType,
          creditLimit: patch.creditLimit,
          accessCodeHash: patch.accessCodeHash,
        },
      }
    );
    await this.syncWalletIntegrityFromDb(customerId);
  },

  async updateCustomerPassword(customerId: string, accessCodeHash: string): Promise<void> {
    await CustomerModel.updateOne({ _id: customerId }, { $set: { accessCodeHash } });
  },

  async toggleCustomerStatus(customerId: string) {
    const existing = await this.findCustomerById(customerId);
    if (!existing) return null;
    const nextStatus: 'ACTIVE' | 'BLOCKED' = existing.status === 'ACTIVE' ? 'BLOCKED' : 'ACTIVE';
    await CustomerModel.updateOne({ _id: customerId }, { $set: { status: nextStatus } });
    return { previousStatus: existing.status, nextStatus };
  },

  async setCustomerInvite(customerId: string, inviteTokenHash: string, inviteExpiresAt: string): Promise<boolean> {
    const r = await CustomerModel.updateOne(
      { _id: customerId },
      { $set: { inviteTokenHash, inviteExpiresAt, inviteVerified: false } }
    );
    return r.matchedCount > 0;
  },

  async settleCustomerLedger(customerId: string, requestedAmount?: number) {
    const c = await this.findCustomerById(customerId);
    if (!c) throw new Error('NOT_FOUND');
    if (c.customerType !== 'REGULAR') throw new Error('NOT_REGULAR');
    if (c.unpaidLedgerBalance <= 0) throw new Error('NOTHING_TO_SETTLE');

    await this.verifyAndReadWalletIntegrity(customerId);
    const settleAmount =
      requestedAmount !== undefined ? Math.min(requestedAmount, c.unpaidLedgerBalance) : c.unpaidLedgerBalance;

    const updated = (await CustomerModel.findOneAndUpdate(
      { _id: customerId, unpaidLedgerBalance: { $gte: settleAmount } },
      { $inc: { unpaidLedgerBalance: -settleAmount } },
      { returnDocument: 'after' }
    ).lean()) as any;
    if (!updated) throw new Error('NOTHING_TO_SETTLE');
    await this.syncWalletIntegrityFromDb(customerId);
    return { settledAmount: settleAmount, remainingUnpaid: updated.unpaidLedgerBalance };
  },

  async adjustCustomerBalanceAtomic(
    customerId: string,
    input: { action: 'ADD' | 'REMOVE'; amount: number; reason: string; adminId: string }
  ) {
    const c = await this.findCustomerById(customerId);
    if (!c) throw new Error('NOT_FOUND');
    await this.verifyAndReadWalletIntegrity(customerId);

    const now = new Date().toISOString();
    const txId = uuidv4();
    const signedDelta = input.action === 'ADD' ? input.amount : -input.amount;
    let updated: any;
    let targetField: 'walletBalance' | 'unpaidLedgerBalance';

    if (c.customerType === 'NON_REGULAR') {
      targetField = 'walletBalance';
      if (input.action === 'REMOVE') {
        updated = await CustomerModel.findOneAndUpdate(
          { _id: customerId, walletBalance: { $gte: input.amount } },
          { $inc: { walletBalance: -input.amount } },
          { returnDocument: 'after' }
        ).lean();
        if (!updated) throw new Error('INSUFFICIENT_BALANCE');
      } else {
        updated = await CustomerModel.findOneAndUpdate(
          { _id: customerId },
          { $inc: { walletBalance: input.amount } },
          { returnDocument: 'after' }
        ).lean();
      }
    } else {
      targetField = 'unpaidLedgerBalance';
      if (input.action === 'REMOVE') {
        updated = await CustomerModel.findOneAndUpdate(
          { _id: customerId, unpaidLedgerBalance: { $gte: input.amount } },
          { $inc: { unpaidLedgerBalance: -input.amount } },
          { returnDocument: 'after' }
        ).lean();
        if (!updated) throw new Error('INSUFFICIENT_BALANCE');
      } else {
        updated = await CustomerModel.findOneAndUpdate(
          { _id: customerId },
          { $inc: { unpaidLedgerBalance: input.amount } },
          { returnDocument: 'after' }
        ).lean();
      }
    }

    const hmac = computeTransactionHmac(txId, customerId, 'ADMIN_ADJUST', input.amount, 'APPROVED');
    await WalletTransactionModel.create({
      _id: txId,
      clientRequestId: `admin_adj_${txId}`,
      customerId,
      type: 'ADMIN_ADJUST',
      amount: input.amount,
      amountEnc: encrypt(String(signedDelta)),
      paymentRefEnc: encrypt(`${input.action}: ${input.reason}`),
      integrityHmac: hmac,
      status: 'APPROVED',
      reviewedBy: input.adminId,
      createdAt: now,
      updatedAt: now,
    });

    await this.syncWalletIntegrityFromDb(customerId);
    return {
      customerId,
      customerType: c.customerType,
      field: targetField,
      action: input.action,
      amount: input.amount,
      walletBalance: updated.walletBalance,
      unpaidLedgerBalance: updated.unpaidLedgerBalance,
      txId,
    };
  },

  // -------------------------------------------------------------------------
  // CATEGORIES
  // -------------------------------------------------------------------------
  async listCategories(activeOnly = false) {
    const filter = activeOnly ? { isActive: true } : {};
    const [cats, pkgs] = await Promise.all([
      CategoryModel.find(filter).sort({ sortOrder: 1, name: 1 }).lean(),
      PackageModel.find({}, { categoryId: 1 }).lean(),
    ]);
    const counts = new Map<string, number>();
    for (const p of pkgs as any[]) {
      if (p.categoryId) counts.set(p.categoryId, (counts.get(p.categoryId) || 0) + 1);
    }
    return (cats as any[]).map((c) => ({
      id: c._id,
      name: c.name,
      slug: c.slug,
      sortOrder: c.sortOrder,
      mode: c.mode as CategoryMode,
      isActive: Boolean(c.isActive),
      productCount: counts.get(c._id) || 0,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }));
  },

  async findCategoryById(id: string) {
    const c = (await CategoryModel.findById(id).lean()) as any;
    if (!c) return null;
    return {
      id: c._id,
      name: c.name,
      slug: c.slug,
      sortOrder: c.sortOrder,
      mode: c.mode as CategoryMode,
      isActive: Boolean(c.isActive),
    };
  },

  async createCategory(input: {
    id: string;
    name: string;
    slug: string;
    sortOrder: number;
    mode: CategoryMode;
    isActive: boolean;
    now: string;
  }) {
    try {
      await CategoryModel.create({
        _id: input.id,
        name: input.name,
        slug: input.slug,
        sortOrder: input.sortOrder,
        mode: input.mode,
        isActive: input.isActive,
        createdAt: input.now,
        updatedAt: input.now,
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) throw new Error('SLUG_EXISTS');
      throw err;
    }
  },

  async updateCategory(
    id: string,
    patch: { name: string; slug: string; sortOrder: number; mode: CategoryMode; isActive: boolean; previousName: string }
  ) {
    const now = new Date().toISOString();
    try {
      await CategoryModel.updateOne(
        { _id: id },
        {
          $set: {
            name: patch.name,
            slug: patch.slug,
            sortOrder: patch.sortOrder,
            mode: patch.mode,
            isActive: patch.isActive,
            updatedAt: now,
          },
        }
      );
      if (patch.name !== patch.previousName) {
        await PackageModel.updateMany({ categoryId: id }, { $set: { category: patch.name } });
      }
    } catch (err) {
      if (isUniqueConstraintError(err)) throw new Error('SLUG_EXISTS');
      throw err;
    }
  },

  async deleteCategory(id: string): Promise<{ ok: boolean; reason?: 'NOT_FOUND' | 'IN_USE'; count?: number }> {
    const existing = await this.findCategoryById(id);
    if (!existing) return { ok: false, reason: 'NOT_FOUND' };
    const cnt = await PackageModel.countDocuments({ categoryId: id });
    if (cnt > 0) return { ok: false, reason: 'IN_USE', count: cnt };
    await CategoryModel.deleteOne({ _id: id });
    return { ok: true };
  },

  // -------------------------------------------------------------------------
  // PACKAGES & PROVIDER SYNC / COMPARISON
  // -------------------------------------------------------------------------
  async listCustomerPackagesGrouped() {
    const [categories, pkgs, mappings, catalogItems] = await Promise.all([
      CategoryModel.find({ isActive: true }).sort({ sortOrder: 1, name: 1 }).lean(),
      PackageModel.find().sort({ price: 1 }).lean(),
      ProviderMappingModel.find({ provider: 'RAGNER' }).lean(),
      ProviderCatalogItemModel.find({ provider: 'RAGNER' }).lean(),
    ]);

    const catById = new Map<string, any>((categories as any[]).map((c) => [c._id, c]));
    const catItemMap = new Map<string, any>(
      (catalogItems as any[]).map((pci) => [`${pci.provider}:${pci.externalSkuOrPid}`, pci])
    );
    const ragnerValSet = new Set<string>();
    for (const m of mappings as any[]) {
      const pci = catItemMap.get(`${m.provider}:${m.externalSkuOrPid}`);
      const regional = Boolean(pci?.regionalPricing ?? m.regionalPricing);
      if (!regional) ragnerValSet.add(m.catalogItemId);
    }

    const grouped = new Map<string, any[]>();
    for (const c of categories as any[]) grouped.set(c._id, []);

    const activePkgs = (pkgs as any[])
      .filter((p) => !p.categoryId || catById.has(p.categoryId))
      .sort((a, b) => {
        const sa = catById.get(a.categoryId)?.sortOrder ?? 999;
        const sb = catById.get(b.categoryId)?.sortOrder ?? 999;
        return sa - sb || a.price - b.price;
      });

    const formattedPackages = activePkgs.map((r) => {
      const verifyEnabled = r.enableNameVerification !== false;
      const item = {
        id: r._id,
        name: r.name,
        slug: r.slug,
        category: catById.get(r.categoryId)?.name || r.category,
        categoryId: r.categoryId || '',
        price: r.price,
        isAvailable: Boolean(r.isAvailable),
        supportsValidation: verifyEnabled && (ragnerValSet.has(r._id) || Boolean(env.ragnerApiKey)),
        imageUrl: r.imageUrl || '',
        subtitle: r.subtitle || '',
        allowBulkIds: Boolean(r.allowBulkIds),
        enableNameVerification: verifyEnabled,
        requiresPlayerId: r.requiresPlayerId !== false,
        notes: r.notes || '',
        updatedAt: r.updatedAt,
      };
      if (r.categoryId && grouped.has(r.categoryId)) {
        grouped.get(r.categoryId)!.push(item);
      }
      return item;
    });

    return {
      categories: (categories as any[]).map((c) => ({
        id: c._id,
        name: c.name,
        slug: c.slug,
        sortOrder: c.sortOrder,
        mode: c.mode,
        items: grouped.get(c._id) || [],
      })),
      packages: formattedPackages,
    };
  },

  async findPackageById(id: string) {
    const p = (await PackageModel.findById(id).lean()) as any;
    if (!p) return null;
    let catActive = true;
    if (p.categoryId) {
      const cat = (await CategoryModel.findById(p.categoryId).lean()) as any;
      catActive = cat ? Boolean(cat.isActive) : true;
    }
    return {
      id: p._id,
      name: p.name,
      slug: p.slug,
      category: p.category,
      categoryId: p.categoryId || '',
      price: p.price,
      isAvailable: Boolean(p.isAvailable),
      routingMode: p.routingMode as RoutingMode,
      preferredProvider: (p.preferredProvider || null) as ProviderCode | null,
      minMarginCents: p.minMarginCents || 0,
      providerRef: p.providerRef || '',
      imageUrl: p.imageUrl || '',
      subtitle: p.subtitle || '',
      allowBulkIds: Boolean(p.allowBulkIds),
      enableNameVerification: p.enableNameVerification !== false,
      requiresPlayerId: p.requiresPlayerId !== false,
      notes: p.notes || '',
      catActive,
    };
  },

  async listAdminPackages() {
    const [pkgs, cats, groups] = await Promise.all([
      PackageModel.find().sort({ price: 1 }).lean(),
      CategoryModel.find().lean(),
      PriceGroupModel.find({ linkedPackageId: { $ne: null } })
        .select({ _id: 1, name: 1, linkedPackageId: 1 })
        .lean(),
    ]);
    const catMap = new Map<string, any>((cats as any[]).map((c) => [c._id, c]));
    const groupByPkg = new Map<string, { id: string; name: string }>();
    for (const g of groups as any[]) {
      if (g.linkedPackageId) {
        groupByPkg.set(String(g.linkedPackageId), { id: String(g._id), name: String(g.name) });
      }
    }
    return (pkgs as any[])
      .sort((a, b) => {
        const sa = catMap.get(a.categoryId)?.sortOrder ?? 999;
        const sb = catMap.get(b.categoryId)?.sortOrder ?? 999;
        return sa - sb || a.price - b.price;
      })
      .map((r) => {
        const grp = groupByPkg.get(String(r._id));
        const resolvedGroupId = r.priceGroupId || grp?.id || null;
        return {
          id: r._id,
          name: r.name,
          slug: r.slug,
          category: catMap.get(r.categoryId)?.name || r.category,
          categoryId: r.categoryId || '',
          price: r.price,
          isAvailable: Boolean(r.isAvailable),
          routingMode: r.routingMode,
          preferredProvider: r.preferredProvider || null,
          minMarginCents: r.minMarginCents || 0,
          providerRef: r.providerRef || '',
          imageUrl: r.imageUrl || '',
          subtitle: r.subtitle || '',
          allowBulkIds: Boolean(r.allowBulkIds),
          enableNameVerification: r.enableNameVerification !== false,
          requiresPlayerId: r.requiresPlayerId !== false,
          priceGroupId: resolvedGroupId,
          priceGroupName: grp?.name || null,
          notes: r.notes || '',
          updatedAt: r.updatedAt,
        };
      });
  },

  async createPackage(input: {
    id: string;
    name: string;
    slug: string;
    categoryName: string;
    categoryId: string;
    price: number;
    isAvailable: boolean;
    routingMode: RoutingMode;
    preferredProvider: ProviderCode | null;
    minMarginCents: number;
    providerRef: string | null;
    imageUrl?: string | null;
    subtitle?: string | null;
    allowBulkIds?: boolean;
    enableNameVerification?: boolean;
    requiresPlayerId?: boolean;
    notes: string | null;
    now: string;
  }) {
    try {
      await PackageModel.create({
        _id: input.id,
        name: input.name,
        slug: input.slug,
        category: input.categoryName,
        categoryId: input.categoryId,
        price: input.price,
        isAvailable: input.isAvailable,
        routingMode: input.routingMode,
        preferredProvider: input.preferredProvider,
        minMarginCents: input.minMarginCents,
        providerRef: input.providerRef || '',
        imageUrl: input.imageUrl || '',
        subtitle: input.subtitle || '',
        allowBulkIds: Boolean(input.allowBulkIds),
        enableNameVerification: input.enableNameVerification !== false,
        requiresPlayerId: input.requiresPlayerId !== false,
        notes: input.notes || '',
        updatedAt: input.now,
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) throw new Error('SLUG_EXISTS');
      throw err;
    }
  },

  async updatePackage(
    id: string,
    patch: {
      name: string;
      categoryName: string;
      categoryId: string;
      price: number;
      isAvailable: boolean;
      routingMode: RoutingMode;
      preferredProvider: ProviderCode | null;
      minMarginCents: number;
      providerRef: string;
      imageUrl?: string;
      subtitle?: string;
      allowBulkIds?: boolean;
      enableNameVerification?: boolean;
      requiresPlayerId?: boolean;
      notes: string;
      now: string;
    }
  ) {
    await PackageModel.updateOne(
      { _id: id },
      {
        $set: {
          name: patch.name,
          category: patch.categoryName,
          categoryId: patch.categoryId || null,
          price: patch.price,
          isAvailable: patch.isAvailable,
          routingMode: patch.routingMode,
          preferredProvider: patch.preferredProvider,
          minMarginCents: patch.minMarginCents,
          providerRef: patch.providerRef,
          imageUrl: patch.imageUrl ?? '',
          subtitle: patch.subtitle ?? '',
          allowBulkIds: Boolean(patch.allowBulkIds),
          enableNameVerification: patch.enableNameVerification !== false,
          requiresPlayerId: patch.requiresPlayerId !== false,
          notes: patch.notes,
          updatedAt: patch.now,
        },
      }
    );
  },

  async deletePackage(
    id: string
  ): Promise<{ ok: boolean; reason?: 'NOT_FOUND' | 'ACTIVE_ORDERS'; count?: number; archivedOrders?: number }> {
    const existing = await this.findPackageById(id);
    if (!existing) return { ok: false, reason: 'NOT_FOUND' };

    // Only block deletion if there are still in-flight orders actively being processed
    const activeCount = await OrderModel.countDocuments({
      packageId: id,
      orderStatus: { $in: ['PENDING_PAYMENT', 'QUEUED', 'MANUAL_PROCESSING'] },
    });
    if (activeCount > 0) {
      return { ok: false, reason: 'ACTIVE_ORDERS', count: activeCount };
    }

    // Preserve historical order display forever by snapshotting name & category before deleting
    const pastOrdersCount = await OrderModel.countDocuments({ packageId: id });
    if (pastOrdersCount > 0) {
      await OrderModel.updateMany(
        {
          packageId: id,
          $or: [{ packageNameSnapshot: null }, { packageNameSnapshot: { $exists: false } }],
        },
        {
          $set: {
            packageNameSnapshot: existing.name,
            packageCategorySnapshot: existing.category || 'Archived',
          },
        }
      );
    }

    await PriceGroupModel.updateMany(
      { linkedPackageId: id },
      { $set: { linkedPackageId: null, updatedAt: new Date().toISOString() } }
    );
    await ProviderMappingModel.deleteMany({ catalogItemId: id });
    await PackageModel.deleteOne({ _id: id });
    return { ok: true, archivedOrders: pastOrdersCount };
  },

  async publishSyncedItem(input: {
    pkgId: string;
    provider: ProviderCode;
    externalSkuOrPid: string;
    name: string;
    slug: string;
    categoryId: string;
    categoryName: string;
    price: number;
    isAvailable: boolean;
    routingMode: RoutingMode;
    preferredProvider: ProviderCode;
    minMarginCents: number;
    imageUrl?: string | null;
    subtitle?: string | null;
    allowBulkIds?: boolean;
    enableNameVerification?: boolean;
    requiresPlayerId?: boolean;
    notes: string | null;
    now: string;
  }) {
    const synced = (await ProviderCatalogItemModel.findOne({
      provider: input.provider,
      externalSkuOrPid: input.externalSkuOrPid,
    }).lean()) as any;
    await PackageModel.create({
      _id: input.pkgId,
      name: input.name,
      slug: input.slug,
      category: input.categoryName,
      categoryId: input.categoryId,
      price: input.price,
      isAvailable: input.isAvailable,
      routingMode: input.routingMode,
      preferredProvider: input.preferredProvider,
      minMarginCents: input.minMarginCents,
      providerRef: input.externalSkuOrPid,
      imageUrl: input.imageUrl || '',
      subtitle: input.subtitle || '',
      allowBulkIds: Boolean(input.allowBulkIds),
      enableNameVerification: input.enableNameVerification !== false,
      requiresPlayerId: input.requiresPlayerId !== false,
      notes: input.notes || '',
      updatedAt: input.now,
    });
    await ProviderMappingModel.create({
      _id: uuidv4(),
      catalogItemId: input.pkgId,
      provider: input.provider,
      externalSkuOrPid: input.externalSkuOrPid,
      priority: 1,
      lastCostUsd: synced?.effectiveCostUsd ?? null,
      inStock: synced ? Boolean(synced.inStock) : true,
      regionalPricing: synced ? Boolean(synced.regionalPricing) : false,
      createdAt: input.now,
    });
  },

  async listProviderSyncStatus() {
    const rows = (await ProviderSyncStatusModel.find().lean()) as any[];
    return rows.map((r) => ({
      provider: r._id,
      last_sync_at: r.lastSyncAt,
      last_success_at: r.lastSuccessAt,
      item_count: r.itemCount,
      last_error: r.lastError,
    }));
  },

  async saveProviderSyncSuccess(provider: ProviderCode, items: NormalizedProviderItemInput[], syncedAt: string) {
    const keepSkus = items.map((i) => i.externalSkuOrPid);
    await ProviderCatalogItemModel.deleteMany({
      provider,
      ...(keepSkus.length > 0 ? { externalSkuOrPid: { $nin: keepSkus } } : {}),
    });
    for (const item of items) {
      await ProviderCatalogItemModel.findOneAndUpdate(
        { provider: item.provider, externalSkuOrPid: item.externalSkuOrPid },
        {
          $set: {
            title: item.title,
            categorySlug: item.categorySlug,
            priceUsd: item.priceUsdCents,
            effectiveCostUsd: item.effectiveCostUsdCents,
            costExactUsd: item.costExactUsd || '',
            inStock: item.inStock,
            stockCount: item.stockCount,
            fulfillmentType: item.fulfillmentType,
            regionalPricing: item.regionalPricing,
            requiredFieldsJson: JSON.stringify(item.requiredFields),
            rawUpdatedAt: item.rawUpdatedAt,
            syncedAt,
          },
          $setOnInsert: { _id: uuidv4() },
        },
        { upsert: true }
      );
      await ProviderMappingModel.updateMany(
        { provider: item.provider, externalSkuOrPid: item.externalSkuOrPid },
        {
          $set: {
            lastCostUsd: item.effectiveCostUsdCents,
            inStock: item.inStock,
            regionalPricing: item.regionalPricing,
          },
        }
      );
    }

    // Track price updates in saved Price Groups
    const itemBySku = new Map<string, NormalizedProviderItemInput>(
      items.map((it) => [it.externalSkuOrPid, it])
    );
    const groups = (await PriceGroupModel.find({ 'items.provider': provider }).lean()) as any[];
    for (const group of groups) {
      let dirty = false;
      const nextItems = (group.items || []).map((gi: any) => {
        if (gi.provider !== provider) return gi;
        const fresh = itemBySku.get(gi.externalSkuOrPid);
        if (!fresh) {
          if (gi.inStock !== false) {
            dirty = true;
            return { ...gi, inStock: false, stockCount: 0 };
          }
          return gi;
        }
        const nextCost = Number(fresh.effectiveCostUsdCents);
        const nextExact = String(fresh.costExactUsd || '');
        const prevCost = Number(gi.lastCostUsd);
        const prevExact = String(gi.lastExactUsd || '');
        const priceChanged =
          nextCost !== prevCost || (Boolean(nextExact) && Boolean(prevExact) && nextExact !== prevExact);
        if (
          priceChanged ||
          gi.inStock !== Boolean(fresh.inStock) ||
          (gi.stockCount ?? null) !== (fresh.stockCount ?? null) ||
          gi.title !== fresh.title
        ) {
          dirty = true;
          return {
            ...gi,
            title: fresh.title,
            inStock: Boolean(fresh.inStock),
            stockCount: fresh.stockCount ?? null,
            previousCostUsd: priceChanged ? prevCost : gi.previousCostUsd ?? null,
            previousExactUsd: priceChanged ? prevExact : gi.previousExactUsd || '',
            lastCostUsd: priceChanged ? nextCost : gi.lastCostUsd,
            lastExactUsd: priceChanged ? nextExact : gi.lastExactUsd || nextExact,
            lastChangedAt: priceChanged ? syncedAt : gi.lastChangedAt || null,
          };
        }
        return gi;
      });
      if (dirty) {
        await PriceGroupModel.updateOne(
          { _id: group._id },
          { $set: { items: nextItems, updatedAt: syncedAt } }
        );
      }
    }

    await ProviderSyncStatusModel.findByIdAndUpdate(
      provider,
      {
        $set: {
          lastSyncAt: syncedAt,
          lastSuccessAt: syncedAt,
          itemCount: items.length,
          lastError: null,
        },
      },
      { upsert: true }
    );
  },

  async saveProviderSyncFailure(provider: ProviderCode, error: string, syncedAt: string) {
    await ProviderSyncStatusModel.findByIdAndUpdate(
      provider,
      { $set: { lastSyncAt: syncedAt, lastError: error } },
      { upsert: true }
    );
  },

  async listProviderCatalog(provider: string, q: string) {
    const syncStatus = await this.listProviderSyncStatus();
    const filter: any = {};
    if (provider !== 'ALL') filter.provider = provider;
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ title: rx }, { externalSkuOrPid: rx }, { categorySlug: rx }];
    }
    const rows = (await ProviderCatalogItemModel.find(filter).sort({ provider: 1, priceUsd: 1 }).lean()) as any[];
    return {
      items: rows.map((i) => ({
        id: i._id,
        provider: i.provider,
        externalSkuOrPid: i.externalSkuOrPid,
        title: i.title,
        categorySlug: i.categorySlug,
        priceUsd: i.priceUsd,
        effectiveCostUsd: i.effectiveCostUsd,
        costExactUsd: i.costExactUsd || '',
        inStock: Boolean(i.inStock),
        stockCount: i.stockCount,
        fulfillmentType: i.fulfillmentType,
        regionalPricing: Boolean(i.regionalPricing),
        rawUpdatedAt: i.rawUpdatedAt,
        syncedAt: i.syncedAt,
      })),
      syncStatus,
    };
  },

  async listCatalogComparison() {
    const [pkgs, cats, mappings, catalogItems] = await Promise.all([
      PackageModel.find().sort({ price: 1 }).lean(),
      CategoryModel.find().lean(),
      ProviderMappingModel.find().sort({ priority: 1 }).lean(),
      ProviderCatalogItemModel.find().lean(),
    ]);
    const catMap = new Map<string, any>((cats as any[]).map((c) => [c._id, c]));
    const pciMap = new Map<string, any>(
      (catalogItems as any[]).map((x) => [`${x.provider}:${x.externalSkuOrPid}`, x])
    );
    const mapByPkg = new Map<string, any[]>();
    for (const m of mappings as any[]) {
      const pci = pciMap.get(`${m.provider}:${m.externalSkuOrPid}`);
      if (!mapByPkg.has(m.catalogItemId)) mapByPkg.set(m.catalogItemId, []);
      mapByPkg.get(m.catalogItemId)!.push({
        id: m._id,
        provider: m.provider,
        externalSkuOrPid: m.externalSkuOrPid,
        priority: m.priority,
        costUsd: pci?.effectiveCostUsd ?? m.lastCostUsd ?? null,
        inStock: pci ? Boolean(pci.inStock) : Boolean(m.inStock),
        regionalPricing: Boolean(pci?.regionalPricing ?? m.regionalPricing),
        syncedTitle: pci?.title || null,
        lastSyncedAt: pci?.syncedAt || null,
      });
    }

    return (pkgs as any[])
      .sort((a, b) => {
        const sa = catMap.get(a.categoryId)?.sortOrder ?? 999;
        const sb = catMap.get(b.categoryId)?.sortOrder ?? 999;
        return sa - sb || a.price - b.price;
      })
      .map((p) => {
        const pkgMappings = mapByPkg.get(p._id) || [];
        const available = pkgMappings.filter((m) => m.inStock && typeof m.costUsd === 'number' && m.costUsd > 0);
        available.sort((a, b) => a.costUsd - b.costUsd);
        const cheapest = available[0] || null;
        return {
          id: p._id,
          name: p.name,
          slug: p.slug,
          categoryId: p.categoryId || '',
          categoryName: catMap.get(p.categoryId)?.name || p.category,
          sellingPrice: p.price,
          isAvailable: Boolean(p.isAvailable),
          routingMode: p.routingMode,
          preferredProvider: p.preferredProvider || null,
          minMarginCents: p.minMarginCents || 0,
          mappings: pkgMappings,
          cheapestProvider: cheapest ? cheapest.provider : null,
          cheapestCostUsd: cheapest ? cheapest.costUsd : null,
          marginCents: cheapest ? p.price - cheapest.costUsd : null,
        };
      });
  },

  async addProviderMapping(input: {
    id: string;
    packageId: string;
    provider: ProviderCode;
    externalSkuOrPid: string;
    priority: number;
    now: string;
  }) {
    try {
      const synced = (await ProviderCatalogItemModel.findOne({
        provider: input.provider,
        externalSkuOrPid: input.externalSkuOrPid,
      }).lean()) as any;
      await ProviderMappingModel.create({
        _id: input.id,
        catalogItemId: input.packageId,
        provider: input.provider,
        externalSkuOrPid: input.externalSkuOrPid,
        priority: input.priority,
        lastCostUsd: synced?.effectiveCostUsd ?? null,
        inStock: synced ? Boolean(synced.inStock) : true,
        regionalPricing: synced ? Boolean(synced.regionalPricing) : false,
        createdAt: input.now,
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) throw new Error('MAPPING_EXISTS');
      throw err;
    }
  },

  async deleteProviderMapping(packageId: string, mappingId: string): Promise<boolean> {
    const del = await ProviderMappingModel.deleteOne({ _id: mappingId, catalogItemId: packageId });
    return del.deletedCount > 0;
  },

  async getRagnerMappingForPackage(packageId: string) {
    const m = (await ProviderMappingModel.findOne({ catalogItemId: packageId, provider: 'RAGNER' })
      .sort({ priority: 1 })
      .lean()) as any;
    if (!m) return null;
    const pci = (await ProviderCatalogItemModel.findOne({
      provider: 'RAGNER',
      externalSkuOrPid: m.externalSkuOrPid,
    }).lean()) as any;
    return {
      externalSkuOrPid: m.externalSkuOrPid,
      regionalPricing: Boolean(pci?.regionalPricing ?? m.regionalPricing),
      fulfillmentType: String(pci?.fulfillmentType || '').toUpperCase(),
    };
  },

  async findRagnerValidationProductIds(): Promise<number[]> {
    const items = (await ProviderCatalogItemModel.find({
      provider: 'RAGNER',
      regionalPricing: { $ne: true },
    })
      .select({ externalSkuOrPid: 1, title: 1, fulfillmentType: 1, inStock: 1 })
      .limit(100)
      .lean()) as any[];

    const scored = items
      .map((item) => {
        const pid = Number(item.externalSkuOrPid);
        const title = String(item.title || '').toLowerCase();
        const ft = String(item.fulfillmentType || 'STANDARD').toUpperCase();
        if (!Number.isInteger(pid) || pid <= 0) return null;
        if (ft === 'QR_LOGIN' || ft === 'VOUCHER') return null;
        let score = 0;
        if (ft === 'STANDARD' || ft === 'TOPUP') score += 5;
        if (title.includes('pubg')) score += 10;
        if (title.includes('uc') || title.includes('unknown cash')) score += 4;
        if (title.includes('global')) score += 2;
        if (item.inStock) score += 1;
        return { pid, score };
      })
      .filter((x): x is { pid: number; score: number } => x !== null)
      .sort((a, b) => b.score - a.score || a.pid - b.pid);

    return scored.map((x) => x.pid);
  },

  async findAnyNonRegionalRagnerProductId(): Promise<number | null> {
    const ids = await this.findRagnerValidationProductIds();
    return ids.length > 0 ? ids[0] : null;
  },

  async getDispatchCandidates(packageId: string): Promise<CandidateMapping[]> {
    const mappings = (await ProviderMappingModel.find({ catalogItemId: packageId }).sort({ priority: 1 }).lean()) as any[];
    const pcis = (await ProviderCatalogItemModel.find().lean()) as any[];
    const pciMap = new Map<string, any>(pcis.map((x) => [`${x.provider}:${x.externalSkuOrPid}`, x]));
    return mappings.map((m) => {
      const pci = pciMap.get(`${m.provider}:${m.externalSkuOrPid}`);
      return {
        provider: m.provider as ProviderCode,
        externalSkuOrPid: String(m.externalSkuOrPid),
        priority: Number(m.priority),
        costCents: Number(pci?.effectiveCostUsd ?? m.lastCostUsd ?? 0),
        inStock: Boolean(pci?.inStock ?? m.inStock ?? true),
        regionalPricing: Boolean(pci?.regionalPricing ?? m.regionalPricing ?? false),
      };
    });
  },

  // -------------------------------------------------------------------------
  // WALLET TRANSACTIONS & VERIFICATIONS
  // -------------------------------------------------------------------------
  async listCustomerTransactions(customerId: string) {
    const rows = (await WalletTransactionModel.find({ customerId }).sort({ createdAt: -1 }).limit(100).lean()) as any[];
    return rows.map((r) => ({
      id: r._id,
      type: r.type,
      amount: r.amountEnc ? Number(safeDecrypt(r.amountEnc)) || r.amount : r.amount,
      paymentMethodName: r.paymentMethodName || null,
      paymentRef: r.paymentRefEnc ? safeDecrypt(r.paymentRefEnc) : null,
      screenshotUrl: r.screenshotUrl || null,
      status: r.status,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  },

  async findTransactionByClientRequestId(clientRequestId: string) {
    const r = (await WalletTransactionModel.findOne({ clientRequestId }).lean()) as any;
    if (!r) return null;
    return {
      id: r._id,
      customerId: r.customerId,
      type: r.type,
      amount: r.amount,
      paymentRefEnc: r.paymentRefEnc,
      status: r.status,
      createdAt: r.createdAt,
    };
  },

  async createDepositTransaction(input: {
    id: string;
    clientRequestId: string;
    customerId: string;
    amount: number;
    amountEnc: string;
    paymentMethodName?: string | null;
    paymentRefEnc?: string | null;
    screenshotUrl?: string | null;
    integrityHmac: string;
    now: string;
  }) {
    await WalletTransactionModel.create({
      _id: input.id,
      clientRequestId: input.clientRequestId,
      customerId: input.customerId,
      type: 'DEPOSIT',
      amount: input.amount,
      amountEnc: input.amountEnc,
      paymentMethodName: input.paymentMethodName || null,
      paymentRefEnc: input.paymentRefEnc || null,
      screenshotUrl: input.screenshotUrl || null,
      integrityHmac: input.integrityHmac,
      status: 'PENDING_VERIFICATION',
      createdAt: input.now,
      updatedAt: input.now,
    });
  },

  async createPaymentClearTransaction(input: {
    id: string;
    clientRequestId: string;
    customerId: string;
    amount: number;
    amountEnc: string;
    paymentMethodName?: string | null;
    paymentRefEnc?: string | null;
    screenshotUrl?: string | null;
    integrityHmac: string;
    now: string;
  }) {
    await WalletTransactionModel.create({
      _id: input.id,
      clientRequestId: input.clientRequestId,
      customerId: input.customerId,
      type: 'PAYMENT_CLEAR',
      amount: input.amount,
      amountEnc: input.amountEnc,
      paymentMethodName: input.paymentMethodName || null,
      paymentRefEnc: input.paymentRefEnc || null,
      screenshotUrl: input.screenshotUrl || null,
      integrityHmac: input.integrityHmac,
      status: 'PENDING_VERIFICATION',
      createdAt: input.now,
      updatedAt: input.now,
    });
  },

  async approveTopupDeposit(txId: string, adminId: string) {
    const now = new Date().toISOString();
    const tx = (await WalletTransactionModel.findOne({
      _id: txId,
      type: { $in: ['DEPOSIT', 'PAYMENT_CLEAR'] },
    }).lean()) as any;
    if (!tx) throw new Error('NOT_FOUND');
    if (tx.status !== 'PENDING_VERIFICATION') throw new Error('ALREADY_REVIEWED');
    await this.verifyAndReadWalletIntegrity(tx.customerId);
    const newHmac = computeTransactionHmac(tx._id, tx.customerId, tx.type, tx.amount, 'APPROVED');
    const prevHmac = tx.integrityHmac ?? computeTransactionHmac(tx._id, tx.customerId, tx.type, tx.amount, 'PENDING_VERIFICATION');
    const upd = await WalletTransactionModel.findOneAndUpdate(
      { _id: tx._id, status: 'PENDING_VERIFICATION' },
      { $set: { status: 'APPROVED', integrityHmac: newHmac, reviewedBy: adminId, updatedAt: now } }
    );
    if (!upd) throw new Error('ALREADY_REVIEWED');
    try {
      if (tx.type === 'PAYMENT_CLEAR') {
        await decrementUnpaidLedgerFloorZero(tx.customerId, tx.amount);
      } else {
        await CustomerModel.updateOne({ _id: tx.customerId }, { $inc: { walletBalance: tx.amount } });
      }
      await this.syncWalletIntegrityFromDb(tx.customerId);
    } catch (err) {
      await WalletTransactionModel.updateOne(
        { _id: tx._id },
        { $set: { status: 'PENDING_VERIFICATION', integrityHmac: prevHmac, reviewedBy: null, updatedAt: new Date().toISOString() } }
      );
      throw err;
    }
    return { customerId: tx.customerId, amount: tx.amount, type: tx.type as 'DEPOSIT' | 'PAYMENT_CLEAR' };
  },

  async rejectTopupDeposit(txId: string, adminId: string): Promise<boolean> {
    const now = new Date().toISOString();
    const tx = (await WalletTransactionModel.findOne({
      _id: txId,
      type: { $in: ['DEPOSIT', 'PAYMENT_CLEAR'] },
    }).lean()) as any;
    if (!tx || tx.status !== 'PENDING_VERIFICATION') return false;
    const newHmac = computeTransactionHmac(tx._id, tx.customerId, tx.type, tx.amount, 'REJECTED');
    const upd = await WalletTransactionModel.findOneAndUpdate(
      { _id: txId, type: { $in: ['DEPOSIT', 'PAYMENT_CLEAR'] }, status: 'PENDING_VERIFICATION' },
      { $set: { status: 'REJECTED', integrityHmac: newHmac, reviewedBy: adminId, updatedAt: now } }
    );
    return Boolean(upd);
  },

  // -------------------------------------------------------------------------
  // ORDERS
  // -------------------------------------------------------------------------
  async _hydrateMongoOrders(orderDocs: any[]) {
    if (orderDocs.length === 0) return [];
    const pkgIds = Array.from(new Set(orderDocs.map((o) => o.packageId)));
    const custIds = Array.from(new Set(orderDocs.map((o) => o.customerId)));
    const [pkgs, custs] = await Promise.all([
      PackageModel.find({ _id: { $in: pkgIds } }).lean(),
      CustomerModel.find({ _id: { $in: custIds } }).lean(),
    ]);
    const pkgMap = new Map<string, any>((pkgs as any[]).map((p) => [p._id, p]));
    const custMap = new Map<string, any>((custs as any[]).map((c) => [c._id, c]));

    return orderDocs.map((o) => {
      const p = pkgMap.get(o.packageId) || {};
      const c = custMap.get(o.customerId) || {};
      return {
        id: o._id,
        order_code: o.orderCode,
        client_request_id: o.clientRequestId,
        customer_id: o.customerId,
        display_name_enc: c.displayNameEnc || '',
        contact_enc: c.contactEnc || '',
        customer_type: c.customerType || 'NON_REGULAR',
        package_id: o.packageId,
        package_name: p.name || o.packageNameSnapshot || 'Deleted Product',
        package_category: p.category || o.packageCategorySnapshot || 'Archived',
        provider_ref: p.providerRef || '',
        preferred_provider: p.preferredProvider || null,
        min_margin_cents: p.minMarginCents || 0,
        routing_mode: p.routingMode || o.routingTarget,
        enable_name_verification: p.enableNameVerification !== false,
        requires_player_id: p.requiresPlayerId !== false,
        player_id_enc: o.playerIdEnc,
        player_nickname_enc: o.playerNicknameEnc || null,
        unit_price_snapshot: o.unitPriceSnapshot,
        payment_method: o.paymentMethod,
        payment_method_name: o.paymentMethodName || null,
        payment_ref_enc: o.paymentRefEnc,
        screenshot_url: o.screenshotUrl || null,
        payment_status: o.paymentStatus,
        order_status: o.orderStatus,
        routing_target: o.routingTarget,
        provider_used: o.providerUsed,
        provider_order_id: o.providerOrderId,
        provider_status: o.providerStatus,
        provider_cost_usd: o.providerCostUsd,
        refunded_usd: o.refundedUsd || 0,
        failover_attempts_json: o.failoverAttemptsJson,
        delivery_codes_enc: o.deliveryCodesEnc,
        admin_notes_enc: o.adminNotesEnc,
        created_at: o.createdAt,
        updated_at: o.updatedAt,
      };
    });
  },

  async findOrderByClientRequestId(clientRequestId: string) {
    const doc = (await OrderModel.findOne({ clientRequestId }).lean()) as any;
    if (!doc) return null;
    const [hydrated] = await this._hydrateMongoOrders([doc]);
    return hydrated;
  },

  async listCustomerOrders(customerId: string) {
    const docs = (await OrderModel.find({ customerId }).sort({ createdAt: -1 }).limit(100).lean()) as any[];
    return this._hydrateMongoOrders(docs);
  },

  async findCustomerOrderByCode(orderCode: string, customerId: string) {
    const doc = (await OrderModel.findOne({ orderCode, customerId }).lean()) as any;
    if (!doc) return null;
    const [hydrated] = await this._hydrateMongoOrders([doc]);
    return hydrated;
  },

  async createOrderAtomic(input: {
    orderId: string;
    orderCode: string;
    clientRequestId: string;
    customerId: string;
    customerType: 'REGULAR' | 'NON_REGULAR';
    packageId: string;
    packagePrice: number;
    playerIdEnc: string;
    playerNicknameEnc?: string | null;
    paymentMethod: 'CREDIT_LEDGER' | 'WALLET_BALANCE' | 'DIRECT_PAYMENT_VERIFY';
    paymentMethodName?: string | null;
    paymentRefEnc: string | null;
    screenshotUrl?: string | null;
    routingTarget: RoutingMode;
    allowShortfallFallback?: boolean;
    now: string;
  }): Promise<{ order: any; insufficientFallback: boolean; shortfallCents: number }> {
    const integrity = await this.verifyAndReadWalletIntegrity(input.customerId);
    let paymentStatus: 'APPROVED' | 'PENDING_VERIFICATION' = 'APPROVED';
    let orderStatus: 'PENDING_PAYMENT' | 'QUEUED' | 'MANUAL_PROCESSING' =
      getInitialOrderStatusForApprovedPayment(input.routingTarget);
    let routingTarget: RoutingMode = input.routingTarget;
    let insufficientFallback = false;
    let shortfallCents = 0;

    let debitedLedger = false;
    let debitedWallet = false;
    let debitTxId: string | null = null;

    if (input.customerType === 'REGULAR') {
      const upd = await CustomerModel.findOneAndUpdate(
        {
          _id: input.customerId,
          status: 'ACTIVE',
          $expr: { $lte: [{ $add: ['$unpaidLedgerBalance', input.packagePrice] }, '$creditLimit'] },
        },
        { $inc: { unpaidLedgerBalance: input.packagePrice } }
      );
      if (!upd) {
        if (!input.allowShortfallFallback) throw new Error('CREDIT_LIMIT_EXCEEDED');
        insufficientFallback = true;
        const avail = Math.max(0, integrity.creditLimit - integrity.unpaidLedgerBalance);
        shortfallCents = Math.max(0, input.packagePrice - avail);
        paymentStatus = 'PENDING_VERIFICATION';
        orderStatus = 'MANUAL_PROCESSING';
        routingTarget = 'MANUAL_DASHBOARD';
      } else {
        debitedLedger = true;
      }
    } else if (input.paymentMethod === 'WALLET_BALANCE') {
      const upd = await CustomerModel.findOneAndUpdate(
        { _id: input.customerId, status: 'ACTIVE', walletBalance: { $gte: input.packagePrice } },
        { $inc: { walletBalance: -input.packagePrice } }
      );
      if (!upd) {
        if (!input.allowShortfallFallback) throw new Error('INSUFFICIENT_WALLET_BALANCE');
        insufficientFallback = true;
        shortfallCents = Math.max(0, input.packagePrice - integrity.walletBalance);
        paymentStatus = 'PENDING_VERIFICATION';
        orderStatus = 'MANUAL_PROCESSING';
        routingTarget = 'MANUAL_DASHBOARD';
      } else {
        debitedWallet = true;
        debitTxId = uuidv4();
        const debitHmac = computeTransactionHmac(debitTxId, input.customerId, 'ORDER_DEBIT', input.packagePrice, 'APPROVED');
        try {
          await WalletTransactionModel.create({
            _id: debitTxId,
            clientRequestId: `debit_${input.clientRequestId}`,
            customerId: input.customerId,
            type: 'ORDER_DEBIT',
            amount: input.packagePrice,
            amountEnc: encrypt(String(input.packagePrice)),
            paymentRefEnc: encrypt(input.orderCode),
            integrityHmac: debitHmac,
            status: 'APPROVED',
            createdAt: input.now,
            updatedAt: input.now,
          });
        } catch (txErr) {
          // Roll back wallet debit if the idempotency debit record already exists or fails
          await CustomerModel.updateOne(
            { _id: input.customerId },
            { $inc: { walletBalance: input.packagePrice } }
          );
          await this.syncWalletIntegrityFromDb(input.customerId);
          throw txErr;
        }
      }
    } else {
      paymentStatus = 'PENDING_VERIFICATION';
      orderStatus = 'PENDING_PAYMENT';
    }

    const pkgSnap = (await PackageModel.findById(input.packageId).select({ name: 1, category: 1 }).lean()) as any;
    let doc: any;
    try {
      await this.syncWalletIntegrityFromDb(input.customerId);
      doc = await OrderModel.create({
        _id: input.orderId,
        orderCode: input.orderCode,
        clientRequestId: input.clientRequestId,
        customerId: input.customerId,
        packageId: input.packageId,
        packageNameSnapshot: pkgSnap?.name || null,
        packageCategorySnapshot: pkgSnap?.category || null,
        playerIdEnc: input.playerIdEnc,
        playerNicknameEnc: input.playerNicknameEnc || null,
        unitPriceSnapshot: input.packagePrice,
        paymentMethod: input.paymentMethod,
        paymentMethodName: input.paymentMethodName || null,
        paymentRefEnc: input.paymentRefEnc,
        screenshotUrl: input.screenshotUrl || null,
        paymentStatus,
        orderStatus,
        routingTarget,
        createdAt: input.now,
        updatedAt: input.now,
      });
    } catch (createErr) {
      // Compensating rollback so concurrent duplicate clientRequestId or DB error never double-debits
      if (debitedWallet) {
        await CustomerModel.updateOne(
          { _id: input.customerId },
          { $inc: { walletBalance: input.packagePrice } }
        );
        if (debitTxId) {
          await WalletTransactionModel.deleteOne({ _id: debitTxId });
        }
        await this.syncWalletIntegrityFromDb(input.customerId);
      } else if (debitedLedger) {
        await decrementUnpaidLedgerFloorZero(input.customerId, input.packagePrice);
        await this.syncWalletIntegrityFromDb(input.customerId);
      }
      throw createErr;
    }
    const [hydrated] = await this._hydrateMongoOrders([doc.toObject()]);
    return { order: hydrated, insufficientFallback, shortfallCents };
  },

  async updateOrderPlayerNickname(orderId: string, playerNicknameEnc: string): Promise<void> {
    await OrderModel.updateOne(
      { _id: orderId },
      { $set: { playerNicknameEnc, updatedAt: new Date().toISOString() } }
    );
  },

  async listPendingVerifications() {
    const [orders, txs] = await Promise.all([
      OrderModel.find({ paymentStatus: 'PENDING_VERIFICATION' }).sort({ createdAt: 1 }).lean(),
      WalletTransactionModel.find({
        status: 'PENDING_VERIFICATION',
        type: { $in: ['DEPOSIT', 'PAYMENT_CLEAR'] },
      })
        .sort({ createdAt: 1 })
        .lean(),
    ]);
    const hydratedOrders = await this._hydrateMongoOrders(orders as any[]);
    const custIds = Array.from(new Set((txs as any[]).map((t) => t.customerId)));
    const custs = custIds.length > 0 ? ((await CustomerModel.find({ _id: { $in: custIds } }).lean()) as any[]) : [];
    const custMap = new Map(custs.map((c) => [c._id, c]));

    const pendingTopups = (txs as any[]).map((tx) => {
      const c = custMap.get(tx.customerId) || {};
      return {
        id: tx._id,
        customerId: tx.customerId,
        customerName: c.displayNameEnc ? safeDecrypt(c.displayNameEnc) : '',
        customerContact: c.contactEnc ? safeDecrypt(c.contactEnc) : '',
        customerType: c.customerType || 'NON_REGULAR',
        type: tx.type as 'DEPOSIT' | 'PAYMENT_CLEAR',
        amount: tx.amountEnc ? Number(safeDecrypt(tx.amountEnc)) || tx.amount : tx.amount,
        paymentMethodName: tx.paymentMethodName || null,
        paymentRef: tx.paymentRefEnc ? safeDecrypt(tx.paymentRefEnc) : '',
        screenshotUrl: tx.screenshotUrl || null,
        status: tx.status,
        createdAt: tx.createdAt,
      };
    });
    return { pendingOrders: hydratedOrders, pendingTopups };
  },

  async approveOrderPayment(orderId: string, notes?: string) {
    const now = new Date().toISOString();
    const order = (await OrderModel.findById(orderId).lean()) as any;
    if (!order) throw new Error('NOT_FOUND');
    if (order.paymentStatus !== 'PENDING_VERIFICATION') throw new Error('ALREADY_REVIEWED');
    const pkg = (await PackageModel.findById(order.packageId).lean()) as any;
    const routingTarget = resolvePackageRouting(pkg?.name || '', pkg?.routingMode || order.routingTarget);
    const nextOrderStatus = getInitialOrderStatusForApprovedPayment(routingTarget);
    const notesEnc = notes ? encrypt(notes) : order.adminNotesEnc;
    const upd = await OrderModel.findOneAndUpdate(
      { _id: orderId, paymentStatus: 'PENDING_VERIFICATION' },
      { $set: { paymentStatus: 'APPROVED', orderStatus: nextOrderStatus, routingTarget, adminNotesEnc: notesEnc, updatedAt: now } }
    );
    if (!upd) throw new Error('ALREADY_REVIEWED');
    return { orderCode: order.orderCode, nextOrderStatus, routingTarget };
  },

  async rejectOrderPayment(orderId: string, notes?: string): Promise<boolean> {
    const now = new Date().toISOString();
    const notesEnc = notes ? encrypt(notes) : null;
    const update: any = { paymentStatus: 'REJECTED', orderStatus: 'CANCELLED', updatedAt: now };
    if (notesEnc) update.adminNotesEnc = notesEnc;
    const upd = await OrderModel.findOneAndUpdate(
      { _id: orderId, paymentStatus: 'PENDING_VERIFICATION' },
      { $set: update }
    );
    return Boolean(upd);
  },

  async listAdminOrders(filters: { routingTarget?: string; orderStatus?: string; paymentStatus?: string }) {
    const q: any = {};
    if (filters.routingTarget && filters.routingTarget !== 'ALL') q.routingTarget = filters.routingTarget;
    if (filters.orderStatus && filters.orderStatus !== 'ALL') q.orderStatus = filters.orderStatus;
    if (filters.paymentStatus && filters.paymentStatus !== 'ALL') q.paymentStatus = filters.paymentStatus;
    const docs = (await OrderModel.find(q).sort({ createdAt: -1 }).limit(200).lean()) as any[];
    return this._hydrateMongoOrders(docs);
  },

  async claimOrderForDispatch(orderId: string): Promise<boolean> {
    const claimed = await OrderModel.findOneAndUpdate(
      {
        _id: orderId,
        paymentStatus: 'APPROVED',
        orderStatus: { $nin: ['COMPLETED', 'CANCELLED'] },
        providerOrderId: null,
        providerStatus: { $ne: 'DISPATCHING' },
      },
      { $set: { providerStatus: 'DISPATCHING', updatedAt: new Date().toISOString() } }
    );
    return Boolean(claimed);
  },

  async releaseOrderDispatchClaim(orderId: string): Promise<void> {
    await OrderModel.updateOne(
      { _id: orderId, providerOrderId: null, providerStatus: 'DISPATCHING' },
      { $set: { providerStatus: null, updatedAt: new Date().toISOString() } }
    );
  },

  async listPendingAutoDispatchOrders(): Promise<Array<{ id: string }>> {
    const docs = (await OrderModel.find({
      paymentStatus: 'APPROVED',
      orderStatus: 'QUEUED',
      routingTarget: { $ne: 'MANUAL_DASHBOARD' },
      providerOrderId: null,
      providerStatus: { $ne: 'DISPATCHING' },
    })
      .sort({ createdAt: 1 })
      .limit(50)
      .select({ _id: 1 })
      .lean()) as any[];
    return docs.map((d) => ({ id: String(d._id) }));
  },

  async listActiveDispatchedOrders(): Promise<Array<{ id: string }>> {
    const docs = (await OrderModel.find({
      providerOrderId: { $nin: [null, ''] },
      orderStatus: { $nin: ['COMPLETED', 'CANCELLED'] },
      providerStatus: { $ne: 'DISPATCHING' },
    })
      .sort({ updatedAt: 1 })
      .limit(100)
      .select({ _id: 1 })
      .lean()) as any[];
    return docs.map((d) => ({ id: String(d._id) }));
  },

  async reconcileStuckCancelRefunds(): Promise<number> {
    // Repairs orders cancelled during the previous updatePipeline crash where the
    // REFUND WalletTransaction row was written, but refundedUsd remained 0 and the
    // customer's credit/wallet balance was never updated.
    const stuckOrders = (await OrderModel.find({
      orderStatus: 'CANCELLED',
      paymentStatus: 'APPROVED',
      $or: [{ refundedUsd: 0 }, { refundedUsd: null }, { refundedUsd: { $exists: false } }],
    })
      .limit(200)
      .lean()) as any[];

    let repaired = 0;
    const now = new Date().toISOString();
    for (const order of stuckOrders) {
      const refundKey = `refund_${order._id}`;
      const existingTx = (await WalletTransactionModel.findOne({
        clientRequestId: refundKey,
        type: 'REFUND',
        status: 'APPROVED',
      }).lean()) as any;
      if (!existingTx) continue;

      const refundAmount = Number(existingTx.amount || order.unitPriceSnapshot || 0);
      if (refundAmount <= 0) continue;

      const claimedFix = await OrderModel.findOneAndUpdate(
        {
          _id: order._id,
          orderStatus: 'CANCELLED',
          $or: [{ refundedUsd: 0 }, { refundedUsd: null }, { refundedUsd: { $exists: false } }],
        },
        { $set: { refundedUsd: refundAmount, updatedAt: now } }
      );
      if (!claimedFix) continue;

      if (order.paymentMethod === 'WALLET_BALANCE') {
        await CustomerModel.updateOne(
          { _id: order.customerId },
          { $inc: { walletBalance: refundAmount } }
        );
      } else if (order.paymentMethod === 'CREDIT_LEDGER') {
        await decrementUnpaidLedgerFloorZero(order.customerId, refundAmount);
      }
      await this.syncWalletIntegrityFromDb(order.customerId);
      repaired += 1;
    }
    return repaired;
  },

  async updateOrderStatusAtomic(
    orderId: string,
    orderStatus: string,
    notes: string | undefined,
    adminId: string,
    deliveryCodesEnc?: string | null
  ) {
    const now = new Date().toISOString();
    const order = (await OrderModel.findById(orderId).lean()) as any;
    if (!order) throw new Error('NOT_FOUND');
    if (orderStatus === 'COMPLETED' && order.paymentStatus !== 'APPROVED') {
      throw new Error('PAYMENT_NOT_APPROVED');
    }
    if (order.orderStatus === 'CANCELLED' && orderStatus !== 'CANCELLED') {
      throw new Error('ORDER_ALREADY_CANCELLED');
    }

    const notesEnc = notes !== undefined ? encrypt(notes) : order.adminNotesEnc;

    if (orderStatus === 'CANCELLED') {
      // Claim the CANCELLED transition atomically FIRST so concurrent cancel requests cannot double-refund
      const claimed = (await OrderModel.findOneAndUpdate(
        { _id: orderId, orderStatus: { $ne: 'CANCELLED' } },
        { $set: { orderStatus: 'CANCELLED', adminNotesEnc: notesEnc, updatedAt: now } },
        { returnDocument: 'after' }
      ).lean()) as any;

      if (!claimed) {
        // Already cancelled by another request — return current order without refunding again
        const current = (await OrderModel.findById(orderId).lean()) as any;
        const [hydrated] = await this._hydrateMongoOrders([current || order]);
        return hydrated;
      }

      if (claimed.paymentStatus === 'APPROVED') {
        const refundAmount = Math.max(0, claimed.unitPriceSnapshot - (claimed.refundedUsd || 0));
        if (refundAmount > 0) {
          await this.verifyAndReadWalletIntegrity(claimed.customerId);
          const txId = uuidv4();
          const refundKey = `refund_${claimed._id}`;
          const hmac = computeTransactionHmac(txId, claimed.customerId, 'REFUND', refundAmount, 'APPROVED');

          let refundClaimed = false;
          try {
            await WalletTransactionModel.create({
              _id: txId,
              clientRequestId: refundKey,
              customerId: claimed.customerId,
              type: 'REFUND',
              amount: refundAmount,
              amountEnc: encrypt(String(refundAmount)),
              paymentRefEnc: encrypt(
                claimed.paymentMethod === 'DIRECT_PAYMENT_VERIFY'
                  ? `${claimed.orderCode} (manual refund due)`
                  : `${claimed.orderCode} (${claimed.paymentMethod})`
              ),
              integrityHmac: hmac,
              status: 'APPROVED',
              reviewedBy: adminId,
              createdAt: now,
              updatedAt: now,
            });
            refundClaimed = true;
          } catch (err) {
            if (!isUniqueConstraintError(err)) throw err;
          }

          if (refundClaimed) {
            try {
              if (claimed.paymentMethod === 'WALLET_BALANCE') {
                await CustomerModel.updateOne(
                  { _id: claimed.customerId },
                  { $inc: { walletBalance: refundAmount } }
                );
              } else if (claimed.paymentMethod === 'CREDIT_LEDGER') {
                await decrementUnpaidLedgerFloorZero(claimed.customerId, refundAmount);
              }
              await OrderModel.updateOne(
                { _id: claimed._id },
                { $set: { refundedUsd: (claimed.refundedUsd || 0) + refundAmount, updatedAt: now } }
              );
              await this.syncWalletIntegrityFromDb(claimed.customerId);
            } catch (refundApplyErr) {
              // Remove the claimed refund ledger row so a retry can cleanly apply the balance update
              await WalletTransactionModel.deleteOne({ _id: txId }).catch(() => {});
              throw refundApplyErr;
            }

            await OrderMessageModel.create({
              _id: uuidv4(),
              orderId: claimed._id,
              senderRole: 'SYSTEM',
              senderId: 'SYSTEM',
              message:
                claimed.paymentMethod === 'WALLET_BALANCE'
                  ? `Order could not be processed. Rs. ${(refundAmount / 100).toLocaleString('en-US')} has been refunded to your wallet.`
                  : claimed.paymentMethod === 'CREDIT_LEDGER'
                    ? `Order could not be processed. Rs. ${(refundAmount / 100).toLocaleString('en-US')} has been removed from your unpaid balance.`
                    : `Order could not be processed. A refund record of Rs. ${(refundAmount / 100).toLocaleString('en-US')} has been created — our team will send it back shortly.`,
              requestedAmount: null,
              qrImageUrl: null,
              createdAt: now,
            });
          }
        }
      }

      const finalDoc = (await OrderModel.findById(orderId).lean()) as any;
      const [hydrated] = await this._hydrateMongoOrders([finalDoc]);
      return hydrated;
    }

    const updateFields: Record<string, unknown> = {
      orderStatus,
      adminNotesEnc: notesEnc,
      updatedAt: now,
    };
    if (deliveryCodesEnc !== undefined) {
      updateFields.deliveryCodesEnc = deliveryCodesEnc;
    }

    const updatedDoc = (await OrderModel.findByIdAndUpdate(
      orderId,
      { $set: updateFields },
      { returnDocument: 'after' }
    ).lean()) as any;
    const [hydrated] = await this._hydrateMongoOrders([updatedDoc]);
    return hydrated;
  },

  async findOrderById(orderId: string) {
    const doc = (await OrderModel.findById(orderId).lean()) as any;
    if (!doc) return null;
    const [hydrated] = await this._hydrateMongoOrders([doc]);
    return hydrated;
  },

  async recordOrderDispatchSuccess(input: {
    orderId: string;
    providerUsed: ProviderCode;
    providerOrderId: string | null;
    providerStatus: string | null;
    providerCostUsd: number;
    refundedUsd: number;
    orderStatus: string;
    deliveryCodesEnc: string | null;
    failoverAttemptsJson: string | null;
    now: string;
  }) {
    const setObj: any = {
      providerUsed: input.providerUsed,
      providerOrderId: input.providerOrderId,
      providerStatus: input.providerStatus,
      providerCostUsd: input.providerCostUsd,
      refundedUsd: input.refundedUsd,
      orderStatus: input.orderStatus,
      failoverAttemptsJson: input.failoverAttemptsJson,
      updatedAt: input.now,
    };
    if (input.deliveryCodesEnc) setObj.deliveryCodesEnc = input.deliveryCodesEnc;
    await OrderModel.updateOne({ _id: input.orderId }, { $set: setObj });
  },

  async recordOrderMoveToManual(orderId: string, attemptsJson: string, adminNotesEnc: string, now: string) {
    await OrderModel.updateOne(
      { _id: orderId },
      {
        $set: {
          routingTarget: 'MANUAL_DASHBOARD',
          orderStatus: 'MANUAL_PROCESSING',
          failoverAttemptsJson: attemptsJson,
          adminNotesEnc,
          updatedAt: now,
        },
      }
    );
  },

  async recordOrderSyncUpdate(input: {
    orderId: string;
    providerStatus: string;
    orderStatus: string;
    refundedUsd?: number;
    deliveryCodesEnc: string | null;
    now: string;
  }) {
    const setObj: any = {
      providerStatus: input.providerStatus,
      orderStatus: input.orderStatus,
      updatedAt: input.now,
    };
    if (input.refundedUsd !== undefined) setObj.refundedUsd = input.refundedUsd;
    if (input.deliveryCodesEnc) setObj.deliveryCodesEnc = input.deliveryCodesEnc;
    await OrderModel.updateOne({ _id: input.orderId }, { $set: setObj });
  },

  async applyPartialRefund(order: any, refundedCents: number, actorId: string) {
    if (refundedCents <= 0) return;
    const cappedRefund = Math.min(refundedCents, order.unit_price_snapshot);
    const now = new Date().toISOString();
    await this.verifyAndReadWalletIntegrity(order.customer_id);

    // Claim the unique partial refund transaction FIRST to prevent concurrent double-credits
    const txId = uuidv4();
    const hmac = computeTransactionHmac(txId, order.customer_id, 'REFUND', cappedRefund, 'APPROVED');
    try {
      await WalletTransactionModel.create({
        _id: txId,
        clientRequestId: `partial_refund_${order.id}`,
        customerId: order.customer_id,
        type: 'REFUND',
        amount: cappedRefund,
        amountEnc: encrypt(String(cappedRefund)),
        paymentRefEnc: encrypt(`${order.order_code} partial (${order.payment_method})`),
        integrityHmac: hmac,
        status: 'APPROVED',
        reviewedBy: actorId,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) return;
      throw err;
    }

    if (order.payment_method === 'WALLET_BALANCE') {
      await CustomerModel.updateOne({ _id: order.customer_id }, { $inc: { walletBalance: cappedRefund } });
    } else if (order.payment_method === 'CREDIT_LEDGER') {
      await decrementUnpaidLedgerFloorZero(order.customer_id, cappedRefund);
    }
    await OrderModel.updateOne(
      { _id: order.id },
      { $set: { refundedUsd: cappedRefund, updatedAt: now } }
    );
    await this.syncWalletIntegrityFromDb(order.customer_id);
  },

  async listOrdersForExport() {
    return this.listAdminOrders({});
  },

  // -------------------------------------------------------------------------
  // WEBHOOKS
  // -------------------------------------------------------------------------
  async hasWebhookEvent(eventId: string): Promise<boolean> {
    const seen = await WebhookEventModel.findById(eventId).lean();
    return Boolean(seen);
  },

  async processRagnerWebhookEvent(input: {
    eventId: string;
    providerOrderId: string;
    rawStatus: string;
    deliveryEnc: string | null;
    now: string;
  }): Promise<{ duplicate: boolean }> {
    if (!input.eventId) {
      throw new Error('MISSING_EVENT_ID');
    }
    // Atomic deduplication: insert eventId first; if duplicate key, abort immediately
    try {
      await WebhookEventModel.create({
        _id: input.eventId,
        provider: 'RAGNER',
        processedAt: input.now,
      });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return { duplicate: true };
      }
      throw err;
    }

    if (input.providerOrderId) {
      const order = (await OrderModel.findOne({
        providerOrderId: input.providerOrderId,
        $or: [
          { providerUsed: 'RAGNER' },
          { routingTarget: { $in: ['RAGNER_QUEUE', 'PRICE_CHECK_DEFAULT_RAGNER'] } },
        ],
      }).lean()) as any;
      if (order) {
        // Do not let stale webhooks regress already-terminal orders
        if (order.orderStatus === 'COMPLETED' || order.orderStatus === 'CANCELLED') {
          return { duplicate: false };
        }
        const nextStatus =
          input.rawStatus === 'COMPLETED'
            ? 'COMPLETED'
            : input.rawStatus === 'FAILED' || input.rawStatus === 'CANCELED'
              ? 'CANCELLED'
              : order.orderStatus;

        if (nextStatus === 'CANCELLED') {
          await OrderModel.updateOne(
            { _id: order._id },
            { $set: { providerStatus: input.rawStatus || null, updatedAt: input.now } }
          );
          await this.updateOrderStatusAtomic(
            order._id,
            'CANCELLED',
            `Cancelled by supplier webhook (${input.rawStatus})`,
            'RAGNER_WEBHOOK'
          );
        } else {
          const setObj: any = {
            providerStatus: input.rawStatus || null,
            orderStatus: nextStatus,
            updatedAt: input.now,
          };
          if (input.deliveryEnc) setObj.deliveryCodesEnc = input.deliveryEnc;
          await OrderModel.updateOne({ _id: order._id }, { $set: setObj });
        }

        await this.logAudit({
          actorType: 'SYSTEM',
          actorId: 'RAGNER_WEBHOOK',
          action: 'WEBHOOK_ORDER_UPDATED',
          entityType: 'Order',
          entityId: order._id,
          metadata: {
            eventId: input.eventId,
            providerOrderId: input.providerOrderId,
            rawStatus: input.rawStatus,
            nextStatus,
          },
        });
      }
    }
    return { duplicate: false };
  },

  // -------------------------------------------------------------------------
  // PAYMENT METHODS (ADMIN-CONFIGURED, SHOWN TO CUSTOMERS)
  // -------------------------------------------------------------------------
  async listPaymentMethods(activeOnly = false) {
    const filter = activeOnly ? { isActive: true } : {};
    const rows = (await PaymentMethodModel.find(filter).sort({ sortOrder: 1, name: 1 }).lean()) as any[];
    return rows.map((r) => ({
      id: r._id,
      name: r.name,
      accountTitle: r.accountTitle,
      accountNumber: r.accountNumber,
      instructions: r.instructions || '',
      qrImageUrl: r.qrImageUrl || '',
      isActive: Boolean(r.isActive),
      sortOrder: r.sortOrder,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  },

  async findPaymentMethodById(id: string) {
    const r = (await PaymentMethodModel.findById(id).lean()) as any;
    if (!r) return null;
    return {
      id: r._id,
      name: r.name,
      accountTitle: r.accountTitle,
      accountNumber: r.accountNumber,
      instructions: r.instructions || '',
      qrImageUrl: r.qrImageUrl || '',
      isActive: Boolean(r.isActive),
      sortOrder: r.sortOrder,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  },

  async createPaymentMethod(input: {
    id: string;
    name: string;
    accountTitle: string;
    accountNumber: string;
    instructions: string;
    qrImageUrl: string;
    isActive: boolean;
    sortOrder: number;
    now: string;
  }) {
    await PaymentMethodModel.create({
      _id: input.id,
      name: input.name,
      accountTitle: input.accountTitle,
      accountNumber: input.accountNumber,
      instructions: input.instructions,
      qrImageUrl: input.qrImageUrl,
      isActive: input.isActive,
      sortOrder: input.sortOrder,
      createdAt: input.now,
      updatedAt: input.now,
    });
  },

  async updatePaymentMethod(
    id: string,
    patch: {
      name: string;
      accountTitle: string;
      accountNumber: string;
      instructions: string;
      qrImageUrl: string;
      isActive: boolean;
      sortOrder: number;
      now: string;
    }
  ) {
    await PaymentMethodModel.updateOne(
      { _id: id },
      {
        $set: {
          name: patch.name,
          accountTitle: patch.accountTitle,
          accountNumber: patch.accountNumber,
          instructions: patch.instructions,
          qrImageUrl: patch.qrImageUrl,
          isActive: patch.isActive,
          sortOrder: patch.sortOrder,
          updatedAt: patch.now,
        },
      }
    );
  },

  async deletePaymentMethod(id: string): Promise<boolean> {
    const del = await PaymentMethodModel.deleteOne({ _id: id });
    return del.deletedCount > 0;
  },

  // -------------------------------------------------------------------------
  // ORDER CHAT / MESSAGES & QR DELIVERY
  // -------------------------------------------------------------------------
  async listOrderMessages(orderId: string) {
    const rows = (await OrderMessageModel.find({ orderId }).sort({ createdAt: 1 }).lean()) as any[];
    return rows.map((r) => ({
      id: r._id,
      orderId: r.orderId,
      senderRole: r.senderRole as 'ADMIN' | 'CUSTOMER' | 'SYSTEM',
      senderId: r.senderId,
      message: r.message,
      requestedAmount: r.requestedAmount ?? null,
      qrImageUrl: r.qrImageUrl || null,
      createdAt: r.createdAt,
    }));
  },

  async createOrderMessage(input: {
    id: string;
    orderId: string;
    senderRole: 'ADMIN' | 'CUSTOMER' | 'SYSTEM';
    senderId: string;
    message: string;
    requestedAmount?: number | null;
    qrImageUrl?: string | null;
    now: string;
  }) {
    await OrderMessageModel.create({
      _id: input.id,
      orderId: input.orderId,
      senderRole: input.senderRole,
      senderId: input.senderId,
      message: input.message,
      requestedAmount: input.requestedAmount ?? null,
      qrImageUrl: input.qrImageUrl || null,
      createdAt: input.now,
    });
    return {
      id: input.id,
      orderId: input.orderId,
      senderRole: input.senderRole,
      senderId: input.senderId,
      message: input.message,
      requestedAmount: input.requestedAmount ?? null,
      qrImageUrl: input.qrImageUrl || null,
      createdAt: input.now,
    };
  },

  // -------------------------------------------------------------------------
  // PRICE COMPARISON GROUPS & BEST-PRICE ROUTING
  // -------------------------------------------------------------------------
  async listPriceGroups() {
    const groups = (await PriceGroupModel.find().sort({ updatedAt: -1 }).lean()) as any[];
    const pkgIds = groups.map((g) => g.linkedPackageId).filter(Boolean);
    const pkgs = pkgIds.length
      ? ((await PackageModel.find({ _id: { $in: pkgIds } }).select({ name: 1 }).lean()) as any[])
      : [];
    const pkgNameMap = new Map<string, string>(pkgs.map((p) => [p._id, p.name]));

    return groups.map((g) => {
      const items = Array.isArray(g.items) ? g.items : [];
      const inStockItems = items.filter((it: any) => Boolean(it.inStock));
      const pool = inStockItems.length > 0 ? inStockItems : items;
      const cheapest = pool.length
        ? [...pool].sort((a: any, b: any) => Number(a.lastCostUsd) - Number(b.lastCostUsd))[0]
        : null;
      const updatedCount = items.filter((it: any) => Boolean(it.lastChangedAt)).length;
      return {
        id: g._id,
        name: g.name,
        linkedPackageId: g.linkedPackageId || null,
        linkedPackageName: g.linkedPackageId ? pkgNameMap.get(g.linkedPackageId) || null : null,
        items: items.map((it: any) => ({
          provider: it.provider as ProviderCode,
          externalSkuOrPid: String(it.externalSkuOrPid),
          title: String(it.title),
          baselineCostUsd: Number(it.baselineCostUsd),
          baselineExactUsd: String(it.baselineExactUsd || ''),
          previousCostUsd: it.previousCostUsd !== null && it.previousCostUsd !== undefined ? Number(it.previousCostUsd) : null,
          previousExactUsd: String(it.previousExactUsd || ''),
          lastCostUsd: Number(it.lastCostUsd),
          lastExactUsd: String(it.lastExactUsd || ''),
          lastChangedAt: it.lastChangedAt || null,
          inStock: Boolean(it.inStock),
          stockCount: typeof it.stockCount === 'number' ? it.stockCount : null,
        })),
        cheapestProvider: cheapest ? (cheapest.provider as ProviderCode) : null,
        cheapestCostUsd: cheapest ? Number(cheapest.lastCostUsd) : null,
        cheapestExactUsd: cheapest ? String(cheapest.lastExactUsd || '') : '',
        updatedCount,
        createdAt: g.createdAt,
        updatedAt: g.updatedAt,
      };
    });
  },

  async createPriceGroup(input: {
    id: string;
    name: string;
    items: Array<{ provider: ProviderCode; externalSkuOrPid: string }>;
    now: string;
  }) {
    const dedup = new Map<string, { provider: ProviderCode; externalSkuOrPid: string }>();
    for (const ref of input.items) {
      dedup.set(`${ref.provider}:${ref.externalSkuOrPid}`, ref);
    }
    const refs = Array.from(dedup.values());
    const catalogRows = (await ProviderCatalogItemModel.find({
      $or: refs.map((r) => ({ provider: r.provider, externalSkuOrPid: r.externalSkuOrPid })),
    }).lean()) as any[];
    const catalogMap = new Map<string, any>(
      catalogRows.map((row) => [`${row.provider}:${row.externalSkuOrPid}`, row])
    );

    const items = refs
      .map((r) => {
        const c = catalogMap.get(`${r.provider}:${r.externalSkuOrPid}`);
        if (!c) return null;
        const cost = Number(c.effectiveCostUsd);
        const exact = String(c.costExactUsd || '');
        return {
          provider: r.provider,
          externalSkuOrPid: r.externalSkuOrPid,
          title: String(c.title),
          baselineCostUsd: cost,
          baselineExactUsd: exact,
          previousCostUsd: null,
          previousExactUsd: '',
          lastCostUsd: cost,
          lastExactUsd: exact,
          lastChangedAt: null,
          inStock: Boolean(c.inStock),
          stockCount: typeof c.stockCount === 'number' ? c.stockCount : null,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (items.length === 0) throw new Error('NO_VALID_ITEMS');

    await PriceGroupModel.create({
      _id: input.id,
      name: input.name,
      linkedPackageId: null,
      items,
      createdAt: input.now,
      updatedAt: input.now,
    });
    const list = await this.listPriceGroups();
    return list.find((g) => g.id === input.id)!;
  },

  async updatePriceGroup(
    id: string,
    input: {
      name?: string;
      items?: Array<{ provider: ProviderCode; externalSkuOrPid: string }>;
      now: string;
    }
  ) {
    const existing = (await PriceGroupModel.findById(id).lean()) as any;
    if (!existing) throw new Error('NOT_FOUND');

    let nextItems = existing.items || [];
    if (input.items) {
      const existingMap = new Map<string, any>(
        nextItems.map((it: any) => [`${it.provider}:${it.externalSkuOrPid}`, it])
      );
      const dedup = new Map<string, { provider: ProviderCode; externalSkuOrPid: string }>();
      for (const ref of input.items) {
        dedup.set(`${ref.provider}:${ref.externalSkuOrPid}`, ref);
      }
      const refs = Array.from(dedup.values());
      const catalogRows = (await ProviderCatalogItemModel.find({
        $or: refs.map((r) => ({ provider: r.provider, externalSkuOrPid: r.externalSkuOrPid })),
      }).lean()) as any[];
      const catalogMap = new Map<string, any>(
        catalogRows.map((row) => [`${row.provider}:${row.externalSkuOrPid}`, row])
      );
      nextItems = refs
        .map((r) => {
          const prev = existingMap.get(`${r.provider}:${r.externalSkuOrPid}`);
          if (prev) return prev;
          const c = catalogMap.get(`${r.provider}:${r.externalSkuOrPid}`);
          if (!c) return null;
          const cost = Number(c.effectiveCostUsd);
          const exact = String(c.costExactUsd || '');
          return {
            provider: r.provider,
            externalSkuOrPid: r.externalSkuOrPid,
            title: String(c.title),
            baselineCostUsd: cost,
            baselineExactUsd: exact,
            previousCostUsd: null,
            previousExactUsd: '',
            lastCostUsd: cost,
            lastExactUsd: exact,
            lastChangedAt: null,
            inStock: Boolean(c.inStock),
            stockCount: typeof c.stockCount === 'number' ? c.stockCount : null,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      if (nextItems.length === 0) throw new Error('NO_VALID_ITEMS');
    }

    await PriceGroupModel.updateOne(
      { _id: id },
      { $set: { name: input.name ?? existing.name, items: nextItems, updatedAt: input.now } }
    );
    const list = await this.listPriceGroups();
    return list.find((g) => g.id === id)!;
  },

  async deletePriceGroup(id: string): Promise<boolean> {
    const res = await PriceGroupModel.deleteOne({ _id: id });
    return res.deletedCount > 0;
  },

  async applyPriceGroupBestPrice(
    groupId: string,
    payload:
      | { mode: 'EXISTING'; packageId: string }
      | {
          mode: 'NEW';
          name: string;
          categoryId: string;
          price: number;
          subtitle?: string;
          imageUrl?: string;
          minMarginCents: number;
          allowBulkIds: boolean;
          enableNameVerification: boolean;
          isAvailable: boolean;
        },
    now: string
  ) {
    const group = (await PriceGroupModel.findById(groupId).lean()) as any;
    if (!group) throw new Error('GROUP_NOT_FOUND');
    const items = Array.isArray(group.items) ? group.items : [];
    if (items.length === 0) throw new Error('NO_VALID_ITEMS');

    const sorted = [...items].sort((a: any, b: any) => {
      if (Boolean(a.inStock) !== Boolean(b.inStock)) return a.inStock ? -1 : 1;
      return Number(a.lastCostUsd) - Number(b.lastCostUsd);
    });
    const best = sorted[0];
    let targetPackageId: string;

    if (payload.mode === 'EXISTING') {
      const pkg = (await PackageModel.findById(payload.packageId).lean()) as any;
      if (!pkg) throw new Error('PACKAGE_NOT_FOUND');
      targetPackageId = pkg._id;
      await PackageModel.updateOne(
        { _id: targetPackageId },
        {
          $set: {
            routingMode: 'AUTO_BEST_PRICE',
            preferredProvider: best.provider,
            providerRef: String(best.externalSkuOrPid),
            priceGroupId: groupId,
            updatedAt: now,
          },
        }
      );
    } else {
      const cat = (await CategoryModel.findById(payload.categoryId).lean()) as any;
      if (!cat) throw new Error('CATEGORY_NOT_FOUND');
      targetPackageId = uuidv4();
      const baseSlug = payload.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'bundle';
      const slug = `${baseSlug}-${targetPackageId.slice(0, 6)}`;
      await PackageModel.create({
        _id: targetPackageId,
        name: payload.name,
        slug,
        category: cat.name,
        categoryId: cat._id,
        price: payload.price,
        isAvailable: payload.isAvailable,
        routingMode: 'AUTO_BEST_PRICE',
        preferredProvider: best.provider,
        minMarginCents: payload.minMarginCents,
        providerRef: String(best.externalSkuOrPid),
        imageUrl: payload.imageUrl || '',
        subtitle: payload.subtitle || '',
        allowBulkIds: Boolean(payload.allowBulkIds),
        enableNameVerification: payload.enableNameVerification !== false,
        priceGroupId: groupId,
        notes: `Best price group: ${group.name}`,
        updatedAt: now,
      });
    }

    // Replace mappings on targetPackageId with all items in this price group sorted by cheapest in-stock
    await ProviderMappingModel.deleteMany({ catalogItemId: targetPackageId });
    for (let i = 0; i < sorted.length; i++) {
      const gi = sorted[i];
      const pci = (await ProviderCatalogItemModel.findOne({
        provider: gi.provider,
        externalSkuOrPid: gi.externalSkuOrPid,
      }).lean()) as any;
      await ProviderMappingModel.create({
        _id: uuidv4(),
        catalogItemId: targetPackageId,
        provider: gi.provider,
        externalSkuOrPid: gi.externalSkuOrPid,
        priority: i + 1,
        lastCostUsd: pci ? Number(pci.effectiveCostUsd) : Number(gi.lastCostUsd),
        inStock: pci ? Boolean(pci.inStock) : Boolean(gi.inStock),
        regionalPricing: pci ? Boolean(pci.regionalPricing) : false,
        createdAt: now,
      });
    }

    // Ensure only one active Price Group links to this package
    await PriceGroupModel.updateMany(
      { linkedPackageId: targetPackageId, _id: { $ne: groupId } },
      { $set: { linkedPackageId: null, updatedAt: now } }
    );
    await PriceGroupModel.updateOne(
      { _id: groupId },
      { $set: { linkedPackageId: targetPackageId, updatedAt: now } }
    );

    const groups = await this.listPriceGroups();
    return {
      packageId: targetPackageId,
      group: groups.find((g) => g.id === groupId)!,
    };
  },

  async unlinkPriceGroupFromPackage(packageId: string, now: string): Promise<void> {
    await Promise.all([
      PackageModel.updateOne({ _id: packageId }, { $set: { priceGroupId: null, updatedAt: now } }),
      PriceGroupModel.updateMany(
        { linkedPackageId: packageId },
        { $set: { linkedPackageId: null, updatedAt: now } }
      ),
    ]);
  },

  // -------------------------------------------------------------------------
  // DEVICE INVITATION CODES & REGISTERED DEVICES
  // -------------------------------------------------------------------------
  async logDeviceAudit(input: {
    action: string;
    userId?: string | null;
    adminId?: string | null;
    deviceId?: string | null;
    inviteCodeId?: string | null;
    reason?: string;
  }): Promise<void> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000); // 60-day TTL
    await DeviceAuditLogModel.create({
      _id: uuidv4(),
      action: input.action,
      userId: input.userId || null,
      adminId: input.adminId || null,
      deviceId: input.deviceId || null,
      inviteCodeId: input.inviteCodeId || null,
      reason: (input.reason || '').slice(0, 240),
      createdAt: now.toISOString(),
      expiresAt,
    });
  },

  async createInvitationCode(input: {
    id: string;
    codeHash: string;
    codeHint: string;
    label: string;
    maxDevices: number;
    expiresAt: string | null;
    createdBy: string;
  }) {
    const now = new Date().toISOString();
    const doc = await InvitationCodeModel.create({
      _id: input.id,
      codeHash: input.codeHash,
      codeHint: input.codeHint,
      label: input.label,
      maxDevices: input.maxDevices,
      usedCount: 0,
      isActive: true,
      expiresAt: input.expiresAt,
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    });
    return {
      id: doc._id,
      codeHint: doc.codeHint,
      label: doc.label,
      maxDevices: doc.maxDevices,
      usedCount: doc.usedCount,
      isActive: doc.isActive,
      expiresAt: doc.expiresAt,
      createdBy: doc.createdBy,
      createdAt: doc.createdAt,
    };
  },

  async listInvitationCodes() {
    const rows = (await InvitationCodeModel.find({}).sort({ createdAt: -1 }).limit(200).lean()) as any[];
    return rows.map((r) => ({
      id: r._id,
      codeHint: r.codeHint || '',
      label: r.label || '',
      maxDevices: Number(r.maxDevices || 1),
      usedCount: Number(r.usedCount || 0),
      isActive: Boolean(r.isActive),
      expiresAt: r.expiresAt || null,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  },

  async revokeInvitationCode(id: string, adminId: string): Promise<boolean> {
    const res = await InvitationCodeModel.findOneAndUpdate(
      { _id: id },
      { $set: { isActive: false, updatedAt: new Date().toISOString() } },
      { returnDocument: 'after' }
    );
    if (!res) return false;
    await this.logDeviceAudit({
      action: 'INVITE_CODE_REVOKED',
      adminId,
      inviteCodeId: id,
      reason: 'Revoked by admin',
    });
    return true;
  },

  async deleteInvitationCode(id: string, adminId: string): Promise<boolean> {
    const deleted = (await InvitationCodeModel.findOneAndDelete({ _id: id }).lean()) as any;
    if (!deleted) return false;
    await this.logDeviceAudit({
      action: 'INVITE_CODE_DELETED',
      adminId,
      inviteCodeId: id,
      reason: `Deleted by admin (${deleted.label || 'Invite'} ••••${deleted.codeHint || ''}, used ${Number(deleted.usedCount || 0)}/${Number(deleted.maxDevices || 1)})`,
    });
    return true;
  },

  async findDeviceForUser(userId: string, deviceId: string) {
    const row = (await RegisteredDeviceModel.findOne({ userId, deviceId }).lean()) as any;
    if (!row) return null;
    return {
      id: row._id,
      userId: row.userId,
      deviceId: row.deviceId,
      deviceLabel: row.deviceLabel || 'Browser Device',
      inviteCodeId: row.inviteCodeId || null,
      status: row.status as 'ACTIVE' | 'REVOKED',
      tokenVersion: Number(row.tokenVersion || 1),
      lastSeenAt: row.lastSeenAt,
      revokedAt: row.revokedAt || null,
      revokedBy: row.revokedBy || null,
      revokeReason: row.revokeReason || null,
      createdAt: row.createdAt,
    };
  },

  async touchDeviceLastSeen(userId: string, deviceId: string): Promise<void> {
    await RegisteredDeviceModel.updateOne(
      { userId, deviceId, status: 'ACTIVE' },
      { $set: { lastSeenAt: new Date().toISOString() } }
    );
  },

  async isSessionJtiRevoked(jti: string): Promise<boolean> {
    if (!jti || !isMongooseConnected()) return false;
    const found = await RevokedSessionModel.findById(jti).select({ _id: 1 }).lean();
    return Boolean(found);
  },

  async revokeSessionJti(jti: string, userId: string, deviceId: string | null, reason: string): Promise<void> {
    if (!jti || !isMongooseConnected()) return;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 13 * 60 * 60 * 1000); // Slightly longer than 12h JWT TTL
    await RevokedSessionModel.updateOne(
      { _id: jti },
      {
        $setOnInsert: {
          _id: jti,
          userId,
          deviceId,
          reason,
          createdAt: now.toISOString(),
          expiresAt,
        },
      },
      { upsert: true }
    );
  },

  async registerDeviceWithInvite(input: {
    userId: string;
    deviceId: string;
    deviceLabel: string;
    codeHash: string;
  }): Promise<
    | { ok: true; alreadyRegistered: boolean; device: { id: string; deviceId: string; tokenVersion: number; status: 'ACTIVE' } }
    | { ok: false; code: 'INVALID_INVITE' | 'INVITE_REVOKED' | 'INVITE_EXPIRED' | 'INVITE_EXHAUSTED' | 'DEVICE_REVOKED'; message: string }
  > {
    const nowIso = new Date().toISOString();

    // Idempotent check: same userId + deviceId already active -> do NOT consume quota again
    const existing = (await RegisteredDeviceModel.findOne({
      userId: input.userId,
      deviceId: input.deviceId,
    }).lean()) as any;
    if (existing) {
      if (existing.status === 'ACTIVE') {
        await RegisteredDeviceModel.updateOne(
          { _id: existing._id },
          { $set: { lastSeenAt: nowIso, updatedAt: nowIso } }
        );
        return {
          ok: true,
          alreadyRegistered: true,
          device: {
            id: existing._id,
            deviceId: existing.deviceId,
            tokenVersion: Number(existing.tokenVersion || 1),
            status: 'ACTIVE',
          },
        };
      }
      // If previously revoked, require a valid fresh invite code to re-activate below
    }

    const invite = (await InvitationCodeModel.findOne({ codeHash: input.codeHash }).lean()) as any;
    if (!invite) {
      return { ok: false, code: 'INVALID_INVITE', message: 'Invalid invitation code.' };
    }
    if (!invite.isActive) {
      return { ok: false, code: 'INVITE_REVOKED', message: 'This invitation code has been revoked.' };
    }
    if (invite.expiresAt && invite.expiresAt < nowIso) {
      return { ok: false, code: 'INVITE_EXPIRED', message: 'This invitation code has expired.' };
    }

    // Atomic quota consumption using conditional $inc (works across standalone & replica sets)
    const consumed = (await InvitationCodeModel.findOneAndUpdate(
      {
        _id: invite._id,
        isActive: true,
        $expr: { $lt: ['$usedCount', '$maxDevices'] },
      },
      { $inc: { usedCount: 1 }, $set: { updatedAt: nowIso } },
      { returnDocument: 'after' }
    ).lean()) as any;

    if (!consumed) {
      return {
        ok: false,
        code: 'INVITE_EXHAUSTED',
        message: 'This invitation code has reached its device limit.',
      };
    }

    try {
      let deviceRecord: any;
      if (existing) {
        deviceRecord = await RegisteredDeviceModel.findOneAndUpdate(
          { _id: existing._id },
          {
            $set: {
              status: 'ACTIVE',
              inviteCodeId: invite._id,
              deviceLabel: input.deviceLabel,
              lastSeenAt: nowIso,
              revokedAt: null,
              revokedBy: null,
              revokeReason: null,
              updatedAt: nowIso,
            },
            $inc: { tokenVersion: 1 },
          },
          { returnDocument: 'after' }
        );
      } else {
        deviceRecord = await RegisteredDeviceModel.create({
          _id: uuidv4(),
          userId: input.userId,
          deviceId: input.deviceId,
          deviceLabel: input.deviceLabel,
          inviteCodeId: invite._id,
          status: 'ACTIVE',
          tokenVersion: 1,
          lastSeenAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }

      await this.logDeviceAudit({
        action: existing ? 'DEVICE_REACTIVATED' : 'DEVICE_REGISTERED',
        userId: input.userId,
        deviceId: input.deviceId,
        inviteCodeId: invite._id,
        reason: input.deviceLabel,
      });

      return {
        ok: true,
        alreadyRegistered: false,
        device: {
          id: deviceRecord._id,
          deviceId: deviceRecord.deviceId,
          tokenVersion: Number(deviceRecord.tokenVersion || 1),
          status: 'ACTIVE',
        },
      };
    } catch (err) {
      // Roll back quota consumption on duplicate race or unexpected write failure
      await InvitationCodeModel.updateOne(
        { _id: invite._id, usedCount: { $gt: 0 } },
        { $inc: { usedCount: -1 } }
      );
      if (isUniqueConstraintError(err)) {
        const racer = (await RegisteredDeviceModel.findOne({
          userId: input.userId,
          deviceId: input.deviceId,
          status: 'ACTIVE',
        }).lean()) as any;
        if (racer) {
          return {
            ok: true,
            alreadyRegistered: true,
            device: {
              id: racer._id,
              deviceId: racer.deviceId,
              tokenVersion: Number(racer.tokenVersion || 1),
              status: 'ACTIVE',
            },
          };
        }
      }
      throw err;
    }
  },

  async listRegisteredDevices(query?: { search?: string; status?: string }) {
    const filter: Record<string, any> = {};
    if (query?.status === 'ACTIVE' || query?.status === 'REVOKED') {
      filter.status = query.status;
    }
    const rows = (await RegisteredDeviceModel.find(filter).sort({ createdAt: -1 }).limit(300).lean()) as any[];
    const userIds = Array.from(new Set(rows.map((r) => r.userId)));
    const users = (await CustomerModel.find({ _id: { $in: userIds } })
      .select({ _id: 1, displayNameEnc: 1, contactEnc: 1 })
      .lean()) as any[];
    const userMap = new Map(
      users.map((u) => [
        u._id,
        {
          displayName: safeDecrypt(u.displayNameEnc),
          contact: safeDecrypt(u.contactEnc),
        },
      ])
    );

    const search = (query?.search || '').trim().toLowerCase();
    return rows
      .map((r) => {
        const u = userMap.get(r.userId);
        return {
          id: r._id,
          userId: r.userId,
          customerName: u?.displayName || 'Unknown',
          customerContact: u?.contact || '',
          deviceId: r.deviceId,
          deviceLabel: r.deviceLabel || 'Browser Device',
          inviteCodeId: r.inviteCodeId || null,
          status: r.status as 'ACTIVE' | 'REVOKED',
          tokenVersion: Number(r.tokenVersion || 1),
          lastSeenAt: r.lastSeenAt,
          revokedAt: r.revokedAt || null,
          revokedBy: r.revokedBy || null,
          revokeReason: r.revokeReason || null,
          createdAt: r.createdAt,
        };
      })
      .filter((item) => {
        if (!search) return true;
        return (
          item.customerName.toLowerCase().includes(search) ||
          item.customerContact.toLowerCase().includes(search) ||
          item.deviceId.toLowerCase().includes(search) ||
          item.deviceLabel.toLowerCase().includes(search)
        );
      });
  },

  async revokeRegisteredDevice(input: {
    id: string;
    adminId: string;
    reason: string;
    releaseQuota: boolean;
  }): Promise<{ ok: true; deviceId: string; userId: string } | { ok: false; error: string }> {
    const nowIso = new Date().toISOString();
    const device = (await RegisteredDeviceModel.findById(input.id).lean()) as any;
    if (!device) {
      return { ok: false, error: 'DEVICE_NOT_FOUND' };
    }

    const updated = (await RegisteredDeviceModel.findOneAndUpdate(
      { _id: input.id, status: 'ACTIVE' },
      {
        $set: {
          status: 'REVOKED',
          revokedAt: nowIso,
          revokedBy: input.adminId,
          revokeReason: input.reason,
          updatedAt: nowIso,
        },
        $inc: { tokenVersion: 1 },
      },
      { returnDocument: 'after' }
    ).lean()) as any;

    if (!updated) {
      return { ok: true, deviceId: device.deviceId, userId: device.userId };
    }

    if (input.releaseQuota && device.inviteCodeId) {
      await InvitationCodeModel.updateOne(
        { _id: device.inviteCodeId, usedCount: { $gt: 0 } },
        { $inc: { usedCount: -1 }, $set: { updatedAt: nowIso } }
      );
    }

    await this.logDeviceAudit({
      action: input.releaseQuota ? 'DEVICE_REVOKED_QUOTA_RELEASED' : 'DEVICE_REVOKED',
      userId: device.userId,
      adminId: input.adminId,
      deviceId: device.deviceId,
      inviteCodeId: device.inviteCodeId || null,
      reason: input.reason,
    });

    return { ok: true, deviceId: device.deviceId, userId: device.userId };
  },

  async listDeviceAuditLogs(limit = 100) {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const rows = (await DeviceAuditLogModel.find({}).sort({ createdAt: -1 }).limit(safeLimit).lean()) as any[];
    return rows.map((r) => ({
      id: r._id,
      action: r.action,
      userId: r.userId || null,
      adminId: r.adminId || null,
      deviceId: r.deviceId || null,
      inviteCodeId: r.inviteCodeId || null,
      reason: r.reason || '',
      createdAt: r.createdAt,
    }));
  },

  // -------------------------------------------------------------------------
  // MANUAL ORDER QUEUE (PROXY FAILOVER)
  // -------------------------------------------------------------------------
  async listManualOrderQueue(limit = 50) {
    const rows = (await ManualOrderQueueModel.find({})
      .sort({ createdAt: -1 })
      .limit(Math.min(limit, 100))
      .lean()) as any[];
    return rows.map((r) => ({
      id: r._id,
      orderId: r.orderId,
      orderCode: r.orderCode,
      provider: r.provider,
      reasonCode: r.reasonCode,
      attemptedProxyIps: Array.isArray(r.attemptedProxyIps) ? r.attemptedProxyIps : [],
      status: r.status,
      createdAt: r.createdAt,
      resolvedAt: r.resolvedAt || null,
    }));
  },

  async resolveManualQueueByOrderId(orderId: string): Promise<void> {
    if (!isMongooseConnected()) return;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 21 * 24 * 60 * 60 * 1000); // TTL 21 days after resolution
    await ManualOrderQueueModel.updateMany(
      { orderId, status: 'pending_manual_processing' },
      { $set: { status: 'resolved', resolvedAt: now.toISOString(), expiresAt } }
    );
  },

  // -------------------------------------------------------------------------
  // STORAGE & MEMORY TELEMETRY (ADMIN ONLY)
  // -------------------------------------------------------------------------
  async getDbStorageStats() {
    const mem = process.memoryUsage();
    const memory = {
      rssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
      heapTotalMb: Number((mem.heapTotal / (1024 * 1024)).toFixed(1)),
      maxMemoryMb: env.maxMemoryMb,
    };

    if (!isMongooseConnected() || !mongoose.connection.db) {
      return {
        connected: false,
        dataSizeMb: 0,
        storageSizeMb: 0,
        indexSizeMb: 0,
        totalUsedMb: 0,
        limitMb: env.dbStorageLimitMb,
        usagePercent: 0,
        warning: false,
        memory,
      };
    }

    try {
      const stats = await mongoose.connection.db.stats();
      const dataSizeMb = Number(((stats.dataSize || 0) / (1024 * 1024)).toFixed(2));
      const storageSizeMb = Number(((stats.storageSize || 0) / (1024 * 1024)).toFixed(2));
      const indexSizeMb = Number(((stats.indexSize || 0) / (1024 * 1024)).toFixed(2));
      const totalUsedMb = Number((storageSizeMb + indexSizeMb).toFixed(2));
      const usagePercent = Number(((totalUsedMb / env.dbStorageLimitMb) * 100).toFixed(1));
      return {
        connected: true,
        dataSizeMb,
        storageSizeMb,
        indexSizeMb,
        totalUsedMb,
        limitMb: env.dbStorageLimitMb,
        usagePercent,
        warning: usagePercent >= 75,
        memory,
      };
    } catch {
      return {
        connected: true,
        dataSizeMb: 0,
        storageSizeMb: 0,
        indexSizeMb: 0,
        totalUsedMb: 0,
        limitMb: env.dbStorageLimitMb,
        usagePercent: 0,
        warning: false,
        memory,
      };
    }
  },
};
