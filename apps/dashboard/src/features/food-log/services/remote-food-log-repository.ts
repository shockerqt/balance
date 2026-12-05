import { getDashboardServiceConfig, type DashboardServiceConfig } from '../../../services/config.ts';
import {
  isMealLogDoc,
  isMealTemplateDoc,
  type MealLogDoc,
  type MealTemplateDoc,
} from '../../../types/meal-log.ts';
import {
  isUserPreferencesDoc,
  isWeightLogDoc,
  type SyncCollection,
  type SyncDocument,
  type SyncDocuments,
  type UserPreferencesDoc,
  type WeightLogDoc,
} from '../../../types/sync-documents.ts';

const REQUEST_TIMEOUT_MS = 12_000;
const PULL_LIMIT = 200;
const PUSH_BATCH_SIZE = 100;

const collectionCodecs = {
  mealTemplates: isMealTemplateDoc,
  mealLogs: isMealLogDoc,
  weightLogs: isWeightLogDoc,
  userPreferences: isUserPreferencesDoc,
} satisfies { [K in SyncCollection]: (value: unknown) => value is SyncDocuments[K] };

type ApplyMode = 'replace' | 'merge';
type SyncEvent = 'pull' | 'push';

interface SyncCheckpoint {
  updatedAt: number;
  id?: string;
}

interface PullPage {
  documents: SyncDocument[];
  invalid: number;
  checkpoint: SyncCheckpoint | null;
  hasMoreDocuments: boolean;
}

interface PushResponse {
  conflicts: SyncDocument[];
  rejected: Map<number, string>;
}

class SyncRequestError extends Error {
  readonly code: string | null;

  constructor(message: string, code: string | null) {
    super(message);
    this.code = code;
  }
}

interface PendingRequest {
  collection: SyncCollection;
  event: SyncEvent;
  resolve: (message: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
  timer: number;
}

export type RemotePersistencePhase = 'connecting' | 'syncing' | 'synced' | 'offline' | 'error';

export interface RemotePersistenceState {
  phase: RemotePersistencePhase;
  ready: boolean;
  pending: number;
  error: string | null;
  partial?: boolean;
}

export interface RemoteFoodLogRepositoryHandlers {
  reconcileFromStart?: boolean;
  onMealLogs: (documents: MealLogDoc[], mode: ApplyMode) => void;
  onMealTemplates: (documents: MealTemplateDoc[], mode: ApplyMode) => void;
  onWeightLogs?: (documents: WeightLogDoc[], mode: ApplyMode) => void;
  onUserPreferences?: (documents: UserPreferencesDoc[], mode: ApplyMode) => void;
  onWriteSettled?: (result: RemoteWriteResult) => void;
  onState: (state: RemotePersistenceState) => void;
}

export interface RemoteWriteResult {
  collection: SyncCollection;
  id: string;
  updatedAt: number;
  status: 'accepted' | 'conflict' | 'rejected';
  message?: string;
}

const INITIAL_STATE: RemotePersistenceState = {
  phase: 'connecting',
  ready: false,
  pending: 0,
  error: null,
};

function isCollection(value: unknown): value is SyncCollection {
  return typeof value === 'string' && Object.hasOwn(collectionCodecs, value);
}

function parseDocuments(collection: SyncCollection, values: unknown): SyncDocument[] {
  if (!Array.isArray(values) || !values.every(collectionCodecs[collection])) {
    throw new Error(`Invalid ${collection} sync documents`);
  }
  return values;
}

function requestId(): string {
  return `dashboard-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function parseCheckpoint(value: unknown): SyncCheckpoint | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const checkpoint = value as Record<string, unknown>;
  if (typeof checkpoint.updatedAt !== 'number' || !Number.isFinite(checkpoint.updatedAt)) return null;
  return {
    updatedAt: checkpoint.updatedAt,
    ...(typeof checkpoint.id === 'string' ? { id: checkpoint.id } : {}),
  };
}

function errorDetails(message: Record<string, unknown>): SyncRequestError {
  const error = message.error;
  const fields = error !== null && typeof error === 'object' && !Array.isArray(error)
    ? error as Record<string, unknown>
    : message;
  return new SyncRequestError(
    typeof fields.message === 'string' && fields.message ? fields.message : 'Remote sync failed',
    typeof fields.code === 'string' ? fields.code : null,
  );
}

function checkpointAdvances(current: SyncCheckpoint | null, next: SyncCheckpoint): boolean {
  return current === null || next.updatedAt > current.updatedAt ||
    (next.updatedAt === current.updatedAt && (next.id ?? '') > (current.id ?? ''));
}

/** Same wire values can have different object order or null optional fields after readback. */
function sameWireValue(left: unknown, right: unknown): boolean {
  if (left == null && right == null) return true;
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((item, index) => sameWireValue(item, right[index]));
  }
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)]);
  return [...keys].every((key) => sameWireValue(leftRecord[key], rightRecord[key]));
}

function matchesWrite(sent: SyncDocument, current: SyncDocument): boolean {
  if ('consumedAt' in sent && 'consumedAt' in current) {
    // Copy intent is write-only. The server owns the final immutable snapshots.
    return sent.updatedAt === current.updatedAt && sent.consumedAt === current.consumedAt &&
      sent.canonicalQuantity === current.canonicalQuantity && sent.templateId === current.templateId &&
      sent._deleted === current._deleted && sameWireValue(sent.entry, current.entry);
  }
  if ('isOfficial' in sent && 'isOfficial' in current) {
    const normalize = ({ details, ...document }: MealTemplateDoc) => {
      const { extendedNutrition, ...nutritionPer100 } = details.nutritionPer100;
      return {
        ...document,
        details: {
          ...details,
          chileanSeals: details.chileanSeals ?? [],
          nutritionPer100: {
            ...nutritionPer100,
            ...(extendedNutrition && Object.keys(extendedNutrition).length ? { extendedNutrition } : {}),
          },
        },
      };
    };
    return sameWireValue(normalize(sent), normalize(current));
  }
  return sameWireValue({ ...sent, id: String(sent.id) }, { ...current, id: String(current.id) });
}

export class RemoteFoodLogRepository {
  private readonly handlers: RemoteFoodLogRepositoryHandlers;
  private readonly wsUrl: string;
  private readonly collections: SyncCollection[];
  private socket: WebSocket | null = null;
  private readonly authMode: 'legacy' | 'application';
  private authenticated = false;
  private authTimer: number | null = null;
  private generation = 0;
  private accessToken: string | null = null;
  private accountKey: string | null = null;
  private stopped = false;
  private hasInitialSync = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private pendingRequests = new Map<string, PendingRequest>();
  private checkpoints = new Map<SyncCollection, SyncCheckpoint>();
  private resyncs = new Map<SyncCollection, Promise<Map<string, SyncDocument>>>();
  private dirtyCollections = new Map<SyncCollection, 'incremental' | 'full'>();
  private outbox = new Map<SyncCollection, Map<string, SyncDocument>>();
  private flushPromise: Promise<void> | null = null;
  private writeError: string | null = null;
  private partialCollections = new Set<SyncCollection>();
  private state = INITIAL_STATE;

  constructor(handlers: RemoteFoodLogRepositoryHandlers, config: DashboardServiceConfig = getDashboardServiceConfig()) {
    this.handlers = handlers;
    this.wsUrl = config.wsSyncUrl;
    this.authMode = config.wsAuthMode ?? 'legacy';
    this.collections = ['mealTemplates', 'mealLogs'];
    if (handlers.onWeightLogs) this.collections.push('weightLogs');
    if (handlers.onUserPreferences) this.collections.push('userPreferences');
    this.handlers.onState(this.state);
  }

  getState(): RemotePersistenceState {
    return this.state;
  }

  isCollectionPartial(collection: SyncCollection): boolean {
    return this.partialCollections.has(collection);
  }

  connect(accessToken: string, accountKey?: string | number): void {
    const nextAccount = accountKey === undefined ? null : String(accountKey);
    const switchedAccount = this.accessToken !== null && this.accountKey !== nextAccount;
    const changedToken = this.accessToken !== accessToken;
    if (!switchedAccount && !changedToken && this.socket && (
      this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING
    )) return;

    this.closeConnection(new Error('SYNC_RECONNECT'));
    if (switchedAccount) {
      this.resetData();
      for (const collection of this.collections) this.applyDocuments(collection, [], 'replace');
    }
    this.accountKey = nextAccount;
    this.accessToken = accessToken;
    this.stopped = false;
    this.setState({ phase: 'connecting', error: this.writeError });
    this.openSocket();
  }

  disconnect(): void {
    this.stopped = true;
    this.accessToken = null;
    this.accountKey = null;
    this.closeConnection(new Error('SYNC_DISCONNECTED'));
    this.resetData();
  }

  pushMealLogs(documents: MealLogDoc[]): void {
    this.enqueue('mealLogs', documents);
  }

  pushMealTemplates(documents: MealTemplateDoc[]): void {
    this.enqueue('mealTemplates', documents);
  }

  pushWeightLogs(documents: WeightLogDoc[]): void {
    this.enqueue('weightLogs', documents);
  }

  pushUserPreferences(documents: UserPreferencesDoc[]): void {
    this.enqueue('userPreferences', documents);
  }

  private enqueue<K extends SyncCollection>(collection: K, documents: SyncDocuments[K][]): void {
    if (this.stopped || !this.accessToken || !this.collections.includes(collection) || !documents.length) return;
    const queue = this.outbox.get(collection) ?? new Map<string, SyncDocument>();
    for (const document of documents) queue.set(String(document.id), document);
    this.outbox.set(collection, queue);
    this.writeError = null;
    this.setState({ phase: this.state.phase === 'synced' || this.state.phase === 'error' ? 'syncing' : this.state.phase, error: null });
    void this.flushOutbox().catch(() => undefined);
  }

  private closeConnection(error: Error): void {
    this.invalidateConnection();
    this.clearReconnectTimer();
    const previous = this.socket;
    this.socket = null;
    previous?.close();
    this.rejectPending(error);
  }

  private resetData(): void {
    this.hasInitialSync = false;
    this.checkpoints.clear();
    this.outbox.clear();
    this.partialCollections.clear();
    this.writeError = null;
    this.state = INITIAL_STATE;
    this.reconnectAttempt = 0;
  }

  private openSocket(): void {
    if (this.stopped || !this.accessToken) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.wsUrl, this.authMode === 'application' ? ['balance'] : ['balance', `balance.bearer.${this.accessToken}`]);
    } catch {
      this.setState({ phase: 'offline', error: null });
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;
    const generation = this.generation;
    const current = () => this.socket === socket && this.generation === generation && !this.stopped;
    const ready = () => {
      this.clearAuthTimer();
      this.authenticated = true;
      this.setState({ phase: 'syncing', error: null });
      void this.afterOpen(generation);
    };

    socket.onopen = () => {
      if (!current()) return;
      if (this.authMode === 'legacy') { ready(); return; }
      this.authTimer = window.setTimeout(() => {
        if (current() && !this.authenticated) socket.close();
      }, REQUEST_TIMEOUT_MS);
      try { socket.send(JSON.stringify({ event: 'authenticate', accessToken: this.accessToken })); }
      catch { socket.close(); }
    };
    socket.onmessage = (event) => {
      if (!current()) return;
      if (!this.authenticated) {
        try {
          const message: unknown = JSON.parse(event.data);
          if (message && typeof message === 'object' && !Array.isArray(message) &&
              Object.keys(message).length === 1 && (message as Record<string, unknown>).event === 'authenticated') ready();
        } catch { /* Invalid or unsolicited frames never enable sync. */ }
        return;
      }
      this.handleMessage(event.data);
    };
    socket.onerror = () => {
      // onclose owns reconnect and status transitions. Never log bearer protocols.
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.invalidateConnection();
      this.socket = null;
      this.rejectPending(new Error('SYNC_OFFLINE'));
      if (this.stopped) return;
      this.setState({ phase: 'offline', error: null });
      this.scheduleReconnect();
    };
  }

  private async afterOpen(generation: number): Promise<void> {
    try {
      if (!this.hasInitialSync) {
        await Promise.all(this.collections.map((collection) => this.pullAndApply(collection, 'replace', true, generation)));
        this.assertGeneration(generation);
        this.hasInitialSync = true;
        this.setState({ ready: true, phase: 'syncing', error: null });
      } else {
        await Promise.all(this.collections.map((collection) => {
          this.markCollectionDirty(collection, this.handlers.reconcileFromStart);
          return this.resyncCollection(collection);
        }));
      }
      await Promise.all([...this.dirtyCollections.keys()].map((collection) => this.resyncCollection(collection)));
      this.assertGeneration(generation);
      await this.flushOutbox();
      this.assertGeneration(generation);
      if (!this.outbox.size) this.reportCurrentStatus();
    } catch (error) {
      this.reportTransportFailure(generation, error);
    }
  }

  private async pullAndApply(
    collection: SyncCollection,
    mode: ApplyMode,
    fullPull: boolean,
    generation: number,
  ): Promise<SyncDocument[]> {
    let checkpoint = fullPull ? null : this.checkpoints.get(collection) ?? null;
    const documents: SyncDocument[] = [];
    let invalid = 0;
    let hasMore: boolean;
    do {
      const page = await this.pullPage(collection, checkpoint);
      this.assertGeneration(generation);
      const rowCount = page.documents.length + page.invalid;
      if (rowCount > 0) {
        if (!page.checkpoint || !checkpointAdvances(checkpoint, page.checkpoint)) {
          throw new Error(`Invalid ${collection} sync checkpoint`);
        }
        checkpoint = page.checkpoint;
      } else if (page.hasMoreDocuments) {
        throw new Error(`Empty ${collection} sync page cannot advance the checkpoint`);
      }
      documents.push(...page.documents);
      invalid += page.invalid;
      hasMore = page.hasMoreDocuments;
    } while (hasMore);

    if (mode === 'replace' || documents.length) this.applyDocuments(collection, documents, mode);
    this.assertGeneration(generation);
    if (invalid) this.partialCollections.add(collection);
    else if (fullPull) this.partialCollections.delete(collection);
    if (checkpoint) this.checkpoints.set(collection, checkpoint);
    else if (fullPull) this.checkpoints.delete(collection);
    return documents;
  }

  private async pullPage(collection: SyncCollection, checkpoint: SyncCheckpoint | null): Promise<PullPage> {
    const message = await this.request(collection, { event: 'pull', checkpoint, limit: PULL_LIMIT });
    if (!Array.isArray(message.documents)) throw new Error(`Invalid ${collection} sync documents`);
    const documents = message.documents.filter(collectionCodecs[collection]);
    return {
      documents,
      invalid: message.documents.length - documents.length,
      checkpoint: parseCheckpoint(message.checkpoint),
      hasMoreDocuments: message.hasMoreDocuments === true || message.has_more_documents === true,
    };
  }

  private applyDocuments(collection: SyncCollection, documents: SyncDocument[], mode: ApplyMode): void {
    switch (collection) {
      case 'mealLogs':
        this.handlers.onMealLogs(documents as MealLogDoc[], mode);
        break;
      case 'mealTemplates':
        this.handlers.onMealTemplates(documents as MealTemplateDoc[], mode);
        break;
      case 'weightLogs':
        this.handlers.onWeightLogs?.(documents as WeightLogDoc[], mode);
        break;
      case 'userPreferences':
        this.handlers.onUserPreferences?.(documents as UserPreferencesDoc[], mode);
        break;
    }
  }

  private markCollectionDirty(collection: SyncCollection, full = false): void {
    if (full || !this.dirtyCollections.has(collection)) {
      this.dirtyCollections.set(collection, full ? 'full' : 'incremental');
    }
  }

  private resyncCollection(collection: SyncCollection): Promise<Map<string, SyncDocument>> {
    const current = this.resyncs.get(collection);
    if (current) return current;
    const generation = this.generation;
    const operation = (async () => {
      const latest = new Map<string, SyncDocument>();
      do {
        const mode = this.dirtyCollections.get(collection);
        this.dirtyCollections.delete(collection);
        const documents = await this.pullAndApply(collection, 'merge', mode === 'full', generation);
        for (const document of documents) latest.set(String(document.id), document);
      } while (this.dirtyCollections.has(collection));
      return latest;
    })().finally(() => {
      if (this.resyncs.get(collection) === operation) this.resyncs.delete(collection);
    });
    this.resyncs.set(collection, operation);
    return operation;
  }

  private async readback(collection: SyncCollection, expected: SyncDocument[]): Promise<Map<string, SyncDocument>> {
    this.markCollectionDirty(collection);
    const documents = await this.resyncCollection(collection);
    if (expected.every((sent) => (documents.get(String(sent.id))?.updatedAt ?? 0) >= sent.updatedAt)) return documents;

    // A client timestamp can be behind another row at the collection frontier.
    return this.pullFromStart(collection);
  }

  private pullFromStart(collection: SyncCollection): Promise<Map<string, SyncDocument>> {
    this.markCollectionDirty(collection, true);
    return this.resyncCollection(collection);
  }

  private flushOutbox(): Promise<void> {
    if (this.flushPromise) return this.flushPromise;
    if (!this.authenticated || !this.hasInitialSync || this.socket?.readyState !== WebSocket.OPEN || !this.outbox.size) {
      return Promise.resolve();
    }

    const generation = this.generation;
    const operation = (async () => {
      while (this.outbox.size) {
        const [collection, queue] = this.outbox.entries().next().value!;
        const batch = [...queue.values()].slice(0, PUSH_BATCH_SIZE);
        this.setState({ phase: 'syncing', error: this.writeError });
        await this.flushBatch(collection, queue, batch, generation);
        this.assertGeneration(generation);
        if (!queue.size) this.outbox.delete(collection);
        this.setState({});
      }
      this.reportCurrentStatus();
    })().catch((error) => {
      this.reportTransportFailure(generation, error);
    }).finally(() => {
      if (this.flushPromise === operation) this.flushPromise = null;
    });
    this.flushPromise = operation;
    return operation;
  }

  private async flushBatch(
    collection: SyncCollection,
    queue: Map<string, SyncDocument>,
    batch: SyncDocument[],
    generation: number,
  ): Promise<void> {
    let response: PushResponse;
    let terminalError: SyncRequestError | null = null;
    try {
      response = await this.pushBatch(collection, batch);
    } catch (error) {
      if (!(error instanceof SyncRequestError)) throw error;
      if (error.code === 'database_error' && collection === 'mealLogs' && this.handlers.reconcileFromStart
          && await this.rejectUnavailableTemplates(queue, batch as MealLogDoc[], generation)) return;
      if (error.code !== 'invalid_document' && error.code !== 'conflict') throw error;
      // A batch-wide error may arrive after earlier rows were applied.
      terminalError = error;
      response = { conflicts: [], rejected: new Map() };
    }
    this.assertGeneration(generation);
    if (response.conflicts.length) this.applyDocuments(collection, response.conflicts, 'merge');

    const conflicts = new Map(response.conflicts.map((document) => [String(document.id), document]));
    const expected = batch.filter((document, index) => !response.rejected.has(index) && !conflicts.has(String(document.id)));
    const durable = await this.readback(collection, expected);
    this.assertGeneration(generation);

    for (const [index, document] of batch.entries()) {
      this.assertGeneration(generation);
      const id = String(document.id);
      const conflict = conflicts.get(id);
      const confirmed = durable.get(id);
      const rejection = response.rejected.get(index);
      const result: RemoteWriteResult = { collection, id, updatedAt: document.updatedAt, status: 'accepted' };
      if (rejection) {
        result.status = 'rejected';
        result.message = rejection;
      } else if (conflict && !matchesWrite(document, conflict)) {
        result.status = 'conflict';
        result.message = 'The server has a different revision of this document';
      } else if (terminalError && (!confirmed || !matchesWrite(document, confirmed))) {
        result.status = terminalError.code === 'conflict' ? 'conflict' : 'rejected';
        result.message = terminalError.message;
      } else if (!conflict && (!confirmed || confirmed.updatedAt < document.updatedAt)) {
        // ACK alone cannot prove the mutation was projected from server state.
        throw new Error(`Missing ${collection} canonical write readback`);
      } else if (confirmed && !matchesWrite(document, confirmed)) {
        result.status = 'conflict';
        result.message = 'The server has a different value for this document';
      }
      this.settleWrite(queue, document, result);
    }
  }

  private async rejectUnavailableTemplates(
    queue: Map<string, SyncDocument>,
    batch: MealLogDoc[],
    generation: number,
  ): Promise<boolean> {
    // Older servers report a removed template as a database error for the batch.
    // Reconcile first to distinguish a new log from an edit to historical data.
    const [logs, templates] = await Promise.all([this.pullFromStart('mealLogs'), this.pullFromStart('mealTemplates')]);
    this.assertGeneration(generation);
    if (this.partialCollections.has('mealLogs')) return false;

    let rejected = false;
    for (const document of batch) {
      if (document.copySource || !document.templateId || logs.has(document.id) || queue.get(document.id) !== document) continue;
      const template = templates.get(document.templateId);
      const unavailable = template?._deleted || (!template && !this.partialCollections.has('mealTemplates'));
      if (!unavailable) continue;
      this.settleWrite(queue, document, {
        collection: 'mealLogs',
        id: document.id,
        updatedAt: document.updatedAt,
        status: 'rejected',
        message: 'A food for this diary entry is no longer available',
      });
      rejected = true;
    }
    // Keep remaining writes queued with their original IDs, including any rows
    // that committed before the failed one. Readback can confirm them on retry.
    return rejected;
  }

  private settleWrite(queue: Map<string, SyncDocument>, document: SyncDocument, result: RemoteWriteResult): void {
    if (result.status !== 'accepted' && this.handlers.onWriteSettled) {
      this.writeError = result.message ?? 'Remote mutation failed';
    }
    if (queue.get(result.id) === document) queue.delete(result.id);
    this.handlers.onWriteSettled?.(result);
  }

  private async pushBatch(collection: SyncCollection, documents: SyncDocument[]): Promise<PushResponse> {
    const message = await this.request(collection, {
      event: 'push',
      rows: documents.map((document) => ({ newDocumentState: document })),
    });
    const conflicts = parseDocuments(collection, message.conflicts);
    const rejected = new Map<number, string>();
    if (message.rejections !== undefined) {
      if (!Array.isArray(message.rejections)) throw new Error('Invalid sync rejection response');
      for (const value of message.rejections) {
        const index = value?.index;
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= documents.length) {
          throw new Error('Invalid sync rejection index');
        }
        rejected.set(index, typeof value.message === 'string' && value.message ? value.message : 'Remote mutation rejected');
      }
    }
    return { conflicts, rejected };
  }

  private request(collection: SyncCollection, payload: { event: SyncEvent } & Record<string, unknown>): Promise<Record<string, unknown>> {
    const socket = this.socket;
    if (!this.authenticated || !socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('SYNC_OFFLINE'));
    const id = requestId();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`SYNC_TIMEOUT:${collection}`));
      }, REQUEST_TIMEOUT_MS);
      this.pendingRequests.set(id, { collection, event: payload.event, resolve, reject, timer });
      try {
        socket.send(JSON.stringify({ ...payload, requestId: id, collection }));
      } catch (error) {
        this.pendingRequests.delete(id);
        window.clearTimeout(timer);
        reject(error);
      }
    });
  }

  private handleMessage(raw: unknown): void {
    if (typeof raw !== 'string') return;
    let message: Record<string, unknown>;
    try {
      const decoded: unknown = JSON.parse(raw);
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return;
      message = decoded as Record<string, unknown>;
    } catch {
      return;
    }
    const event = message.event;
    const collection = isCollection(message.collection) ? message.collection : null;

    if (event === 'collection_changed' || event === 'collectionChanged' || event === 'sync_required') {
      if (collection && this.collections.includes(collection)) {
        // The notification carries no document revision. A peer's change can
        // sort behind the latest cached row when device clocks differ.
        this.markCollectionDirty(collection, this.handlers.reconcileFromStart);
        const generation = this.generation;
        if (this.hasInitialSync) {
          void this.resyncCollection(collection).then(() => {
            if (this.generation === generation && this.state.ready && !this.outbox.size) this.reportCurrentStatus();
          }).catch((error) => this.reportTransportFailure(generation, error));
        }
      }
      return;
    }

    const id = typeof message.requestId === 'string' ? message.requestId : '';
    const pending = this.pendingRequests.get(id);
    if (!pending || (message.collection !== undefined && collection !== pending.collection)) return;

    if (event === 'error' || event === 'sync_error') {
      this.pendingRequests.delete(id);
      window.clearTimeout(pending.timer);
      pending.reject(errorDetails(message));
      return;
    }
    const responseEvent = pending.event === 'pull'
      ? event === 'pull_response' || event === 'pullResponse'
      : event === 'push_response' || event === 'pushResponse';
    if (!responseEvent || collection !== pending.collection) return;
    this.pendingRequests.delete(id);
    window.clearTimeout(pending.timer);
    pending.resolve(message);
  }

  private reportCurrentStatus(): void {
    this.reconnectAttempt = 0;
    // The terminal historically skips unreadable legacy documents. The connected
    // dashboard additionally reports partial history without blocking valid rows.
    const incomplete = this.handlers.onWriteSettled && this.partialCollections.size
      ? `Some documents could not be read (${[...this.partialCollections].join(', ')})`
      : null;
    const error = this.writeError ?? incomplete;
    this.setState({ phase: error ? 'error' : 'synced', ready: true, error, partial: Boolean(incomplete) });
  }

  private reportTransportFailure(generation: number, error: unknown): void {
    if (this.stopped || this.generation !== generation) return;
    this.setState({
      phase: this.socket?.readyState === WebSocket.OPEN ? 'error' : 'offline',
      error: error instanceof Error ? error.message : 'Remote sync failed',
    });
    this.closeConnection(new Error('SYNC_RECONNECT'));
    this.scheduleReconnect();
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  private assertGeneration(generation: number): void {
    if (this.stopped || this.generation !== generation || !this.authenticated) throw new Error('SYNC_REPLACED');
  }

  private clearAuthTimer(): void {
    if (this.authTimer !== null) window.clearTimeout(this.authTimer);
    this.authTimer = null;
  }

  private invalidateConnection(): void {
    this.generation += 1;
    this.authenticated = false;
    this.clearAuthTimer();
    this.resyncs.clear();
    this.dirtyCollections.clear();
    this.flushPromise = null;
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null || !this.accessToken) return;
    const delay = Math.min(15_000, 1_000 * 2 ** Math.min(this.reconnectAttempt, 4));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer === null) return;
    window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private setState(patch: Partial<RemotePersistenceState>): void {
    this.state = {
      ...this.state,
      ...patch,
      pending: [...this.outbox.values()].reduce((count, queue) => count + queue.size, 0),
    };
    this.handlers.onState(this.state);
  }
}
