// Interfața REST (BACKEND.md §12). Două implementări: http.ts (backendul real) și
// mock/server.ts (backend simulat în browser). Restul aplicației vede doar interfața.

import type {
  AccessRequest,
  AiUsage,
  ApiErrorBody,
  InventoryItem,
  Material,
  Order,
  OrderDocument,
  ProjectListItem,
  ProjectSnapshot,
  Quote,
  QuoteHistoryItem,
  RoomGeometry,
  Vec3,
  Version,
} from '../contract/snapshot';
import type { AgUiEvent, RunAgentInput } from '../contract/agui';

export interface ComponentPatch {
  expected_version_id: string | null;
  idempotency_key: string;
  changes: {
    width_mm?: number;
    height_mm?: number;
    depth_mm?: number;
    position_mm?: Vec3;
    rotation_rad?: Vec3;
    material_id?: string;
    /** mâner, stil ușă, capăt rotunjit: corpul se regenerează cu ele */
    options?: Partial<FurnitureOptions>;
  };
}

export type { ClientDetails } from '../contract/snapshot';
import type {
  AdminOverview,
  ArchiveEntry,
  ArchiveFile,
  ArchiveFolder,
  CatalogParts,
  ClientDetails,
  CompanyReview,
  FurnitureOptions,
  NamedBlob,
  OfferRow,
  PurchaseOrder,
  StockOverview,
} from '../contract/snapshot';

export interface Backend {
  // proiecte — din documente
  listProjects(): Promise<ProjectListItem[]>;
  createProject(body: { description?: string }): Promise<ProjectSnapshot>;
  getProject(projectId: string): Promise<ProjectSnapshot>;
  uploadAssets(projectId: string, files: File[]): Promise<ProjectSnapshot>;
  confirmRoom(projectId: string, body: { expected_version_id: string | null; geometry: RoomGeometry }): Promise<ProjectSnapshot>;
  /** Agentul de viziune citește camera dintr-o poză a planului. Nu salvează nimic: umple editorul, clientul confirmă. */
  roomFromPlan?(file: File): Promise<RoomGeometry & { notes: string }>;
  patchComponent(projectId: string, componentId: string, body: ComponentPatch): Promise<ProjectSnapshot>;
  /** Scoate un corp din proiect: o versiune nouă, deci „Anulează” îl aduce înapoi. */
  removeFurniture?(projectId: string, furnitureId: string, body: { expected_version_id: string | null; idempotency_key: string }): Promise<ProjectSnapshot>;
  listVersions(projectId: string): Promise<Version[]>;
  restoreVersion(projectId: string, body: { expected_version_id: string | null; target_version_id: string }): Promise<ProjectSnapshot>;
  estimate(projectId: string, body: { expected_version_id: string | null }): Promise<ProjectSnapshot>;
  /** quoteId = varianta aleasă (Quote.variants[].quote_id) sau oferta însăși dacă nu are variante. */
  acceptQuote(quoteId: string, body: { expected_version_id: string; client: ClientDetails; idempotency_key: string }): Promise<Order>;
  /** Trimite oferta (toate variantele, cu PDF-urile) pe email: la adresa dată sau la cea a contului. */
  /** Istoricul ofertelor unui proiect, cea mai nouă prima, fiecare cu scena ei. */
  listQuotes?(projectId: string): Promise<QuoteHistoryItem[]>;
  /** Componentele și accesoriile active din catalog, cu prețuri. */
  catalogParts?(): Promise<CatalogParts>;
  /** Admin: toate rândurile (și cele inactive) dintr-o listă a catalogului. */
  adminCatalog?(resource: 'component_types' | 'accessories'): Promise<CatalogParts['component_types'] | CatalogParts['accessories']>;
  /** Admin: adaugă (id null) sau modifică un rând. */
  saveCatalogRow?(resource: 'component_types' | 'accessories', id: string | null, body: Record<string, unknown>): Promise<void>;
  /** Export comenzi pentru contabilitate (Excel cu CUI, TVA, avans, totaluri). Lipsă = backendul nu îl are. */
  exportOrders?(): Promise<Blob>;
  getAiUsage(projectId: string): Promise<AiUsage>;
  requestAiAccess(projectId: string, body: { reason: string }): Promise<AiUsage>;
  getOrder(orderId: string): Promise<Order>;
  getOrderDocuments(orderId: string): Promise<OrderDocument[]>;

  // PROPUNERI (nu apar în documente; vezi context/INTREBARI-BACKEND.md)
  removeAsset(projectId: string, assetId: string): Promise<ProjectSnapshot>;
  createQuote(projectId: string, body: { expected_version_id: string | null }): Promise<Quote>;
  getQuote(quoteId: string): Promise<Quote>;
  confirmPayment(orderId: string, body: { idempotency_key: string }): Promise<Order>;
  getMaterials(): Promise<Material[]>;
  download(doc: OrderDocument): Promise<Blob>;

  // personalul firmei — PROPUNERI
  listOrders(): Promise<Order[]>;
  getInventory(): Promise<InventoryItem[]>;
  decideProcurement(orderId: string, procurementId: string, body: { decision: 'approve' | 'reject' }): Promise<Order>;
  technicalReview(orderId: string, body: { decision: 'approve' | 'request_changes'; note?: string }): Promise<Order>;
  /** Doar backendul real: tehnicianul confirmă că a verificat un blocaj de fabricație. */
  resolveBlocker?(orderId: string, body: { blocker: string; note: string }): Promise<Order>;
  releaseProduction(orderId: string, body: { idempotency_key: string }): Promise<Order>;
  listAccessRequests(): Promise<AccessRequest[]>;
  decideAccessRequest(requestId: string, body: { decision: 'approve' | 'reject'; extra_tokens?: number }): Promise<AccessRequest>;

  /** Doar backendul real: atelierul înregistrează avansul primit prin bancă, cu dovada atașată. */
  recordPayment?(orderId: string, body: { bank_reference: string; evidence: File; amount_minor?: number }): Promise<Order>;

  // back office (personalul firmei). Lipsă = serverul nu are încă rutele; tab-urile se ascund.
  /** Ofertele, comenzile și valorile pe perioade, plus seria pentru grafic. */
  adminOverview?(days: number): Promise<AdminOverview>;
  /** Stocul din depozit față de ce cer comenzile deschise, plus comenzile la furnizor. */
  adminStock?(): Promise<StockOverview>;
  /** Inventarul numărat (setează, nu adună) și stocul minim. */
  setStock?(materialId: string, body: { quantity?: number; min_stock?: number }): Promise<StockOverview>;
  /** Ciorne de comenzi la furnizor: din liniile date sau din tot ce lipsește. */
  proposePurchaseOrders?(lines?: { material_id: string; sheets: number }[]): Promise<PurchaseOrder[]>;
  purchaseOrderAction?(id: string, action: 'send' | 'receive' | 'cancel', note?: string): Promise<PurchaseOrder>;
  purchaseOrderPdf?(id: string): Promise<NamedBlob>;
  /** Toate ofertele firmei (o intrare pe ofertă, cu variantele ei). */
  adminOffers?(): Promise<OfferRow[]>;
  /** Firma confirmă sau refuză comanda acceptată de client. */
  reviewOrder?(orderId: string, body: { decision: CompanyReview['decision']; note: string; delivery_date?: string | null }): Promise<void>;
  /** Dosarele tuturor proiectelor. */
  archive?(): Promise<ArchiveEntry[]>;
  archiveFolder?(projectId: string): Promise<ArchiveFolder>;
  archiveFile?(projectId: string, file: ArchiveFile): Promise<NamedBlob>;
  archiveZip?(projectId: string): Promise<NamedBlob>;
}

/** Transportul AG-UI: POST /agent, răspuns text/event-stream. */
export interface AgentClient {
  run(input: RunAgentInput, signal?: AbortSignal): AsyncIterable<AgUiEvent>;
}

export class ApiError extends Error {
  status: number;
  body: ApiErrorBody;
  constructor(status: number, body: ApiErrorBody) {
    super(body.message);
    this.status = status;
    this.body = body;
  }
}

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `k_${Date.now()}_${Math.random().toString(36).slice(2)}`);
