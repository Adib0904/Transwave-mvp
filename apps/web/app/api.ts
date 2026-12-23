import { createClient, type Session } from "@supabase/supabase-js";
import type {
  CreateCharge,
  Agent,
  AuditLogPage,
  CreateManagedUser,
  Customer,
  Invoice,
  InvoiceProfitInput,
  InvoiceProfitReport,
  JobDetail,
  JobSummary,
  ManagedUser,
  MasterData,
  MonthlyProfitReport,
  Port,
  RecordPage,
  SaveContainer,
  SaveBranch,
  SaveAgent,
  SaveCustomer,
  SaveJob,
  SavePort,
  SaveService,
  SaveTaxRate,
  SaveVendor,
  SaveVendorBill,
  UpdateManagedUser,
  UpdateInvoice,
  UserContext,
  Vendor,
  VendorBill,
} from "@transwave/contracts";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!supabaseUrl || !supabaseKey) throw new Error("Supabase browser environment is not configured");

export const authStorageKey = `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
export const supabase = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: authStorageKey } });

function safeInvoiceFileName(fileName: string) {
  const baseName = fileName.replace(/\.pdf$/i, "").replace(/[^a-z\d]/gi, "");
  return `${baseName || "invoice"}.pdf`;
}
const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001/api/v1";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function call<T>(session: Session, path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${session.access_token}`);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof data?.message === "string" ? data.message : typeof data?.message?.message === "string" ? data.message.message : `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }
  return data as T;
}

export const api = {
  me: (s: Session) => call<UserContext>(s, "/account/me"),
  masters: (s: Session) => call<MasterData>(s, "/masters"),
  deleteMaster: (s: Session, kind: "customers" | "vendors" | "ports" | "services" | "branches" | "tax-rates", id: string) => call<{ deleted: boolean }>(s, `/masters/${kind}/${id}`, { method: "DELETE" }),
  createCustomer: (s: Session, value: SaveCustomer) => call<Customer>(s, "/masters/customers", { method: "POST", body: JSON.stringify(value) }),
  updateCustomer: (s: Session, id: string, value: Partial<SaveCustomer>) => call<Customer>(s, `/masters/customers/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  createVendor: (s: Session, value: SaveVendor) => call<Vendor>(s, "/masters/vendors", { method: "POST", body: JSON.stringify(value) }),
  updateVendor: (s: Session, id: string, value: Partial<SaveVendor>) => call<Vendor>(s, `/masters/vendors/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  createAgent: (s: Session, value: SaveAgent) => call<Agent>(s, "/masters/agents", { method: "POST", body: JSON.stringify(value) }),
  updateAgent: (s: Session, id: string, value: Partial<SaveAgent>) => call<Agent>(s, `/masters/agents/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  createPort: (s: Session, value: SavePort) => call<Port>(s, "/masters/ports", { method: "POST", body: JSON.stringify(value) }),
  updatePort: (s: Session, id: string, value: Partial<SavePort>) => call<Port>(s, `/masters/ports/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  createService: (s: Session, value: SaveService) => call<MasterData["services"][number]>(s, "/masters/services", { method: "POST", body: JSON.stringify(value) }),
  updateService: (s: Session, id: string, value: Partial<SaveService>) => call(s, `/masters/services/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  createBranch: (s: Session, value: SaveBranch) => call<MasterData["branches"][number]>(s, "/masters/branches", { method: "POST", body: JSON.stringify(value) }),
  updateBranch: (s: Session, id: string, value: Partial<SaveBranch>) => call(s, `/masters/branches/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  createTaxRate: (s: Session, value: SaveTaxRate) => call(s, "/masters/tax-rates", { method: "POST", body: JSON.stringify(value) }),
  updateTaxRate: (s: Session, id: string, value: Partial<SaveTaxRate>) => call(s, `/masters/tax-rates/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  jobs: (s: Session) => call<JobSummary[]>(s, "/jobs"),
  job: (s: Session, id: string) => call<JobDetail>(s, `/jobs/${id}`),
  createJob: (s: Session, value: SaveJob) => call<JobDetail>(s, "/jobs", { method: "POST", body: JSON.stringify(value) }),
  createSimilarJob: (s: Session, id: string) => call<JobDetail>(s, `/jobs/${id}/similar`, { method: "POST" }),
  updateJob: (s: Session, id: string, value: SaveJob) => call<JobDetail>(s, `/jobs/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  removeJob: (s: Session, id: string) => call<void>(s, `/jobs/${id}`, { method: "DELETE" }),
  addContainer: (s: Session, id: string, value: SaveContainer) => call<JobDetail>(s, `/jobs/${id}/containers`, { method: "POST", body: JSON.stringify(value) }),
  removeContainer: (s: Session, id: string, containerId: string) => call<JobDetail>(s, `/jobs/${id}/containers/${containerId}`, { method: "DELETE" }),
  saveCharge: (s: Session, id: string, value: CreateCharge) => call<JobDetail>(s, `/jobs/${id}/charges`, { method: "POST", body: JSON.stringify(value) }),
  removeCharge: (s: Session, id: string, chargeId: string) => call<JobDetail>(s, `/jobs/${id}/charges/${chargeId}`, { method: "DELETE" }),
  invoices: (s: Session) => call<Invoice[]>(s, "/invoices"),
  invoicePage: (s: Session, offset: number, limit = 20, vendorInvoice: "all" | "linked" | "missing" = "all") => {
    const params = new URLSearchParams({ offset: String(offset), limit: String(limit), vendorInvoice });
    return call<RecordPage<Invoice>>(s, `/invoices/page?${params.toString()}`);
  },
  invoice: (s: Session, id: string) => call<Invoice>(s, `/invoices/${id}`),
  invoiceAgents: (s: Session) => call<string[]>(s, "/invoices/agents"),
  invoiceCommissionReport: (s: Session, filters: { fromDate?: string; toDate?: string; agent?: string; dateBasis?: "invoice" | "payment" }) => {
    const params = new URLSearchParams();
    if (filters.fromDate) params.set("fromDate", filters.fromDate);
    if (filters.toDate) params.set("toDate", filters.toDate);
    if (filters.agent) params.set("agent", filters.agent);
    if (filters.dateBasis) params.set("dateBasis", filters.dateBasis);
    return call<InvoiceProfitReport>(s, `/invoices/commission-report?${params.toString()}`);
  },
  saveInvoiceProfitDetails: (s: Session, id: string, value: InvoiceProfitInput) => call<Invoice>(s, `/invoices/${id}/profit`, { method: "PATCH", body: JSON.stringify(value) }),
  createDraft: (s: Session, jobId: string, chargeIds: string[]) => call<Invoice>(s, "/invoices/drafts", { method: "POST", body: JSON.stringify({ jobId, chargeIds }) }),
  issueInvoice: (s: Session, id: string) => call<Invoice>(s, `/invoices/${id}/issue`, { method: "POST" }),
  markInvoicePaid: (s: Session, id: string, paymentDate: string) => call<Invoice>(s, `/invoices/${id}/payment`, { method: "PATCH", body: JSON.stringify({ paymentDate }) }),
  updateInvoice: (s: Session, id: string, value: UpdateInvoice) => call<Invoice>(s, `/invoices/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  vendorBills: (s: Session) => call<VendorBill[]>(s, "/vendor-bills"),
  vendorBillPage: (s: Session, offset: number, limit = 20) => call<RecordPage<VendorBill>>(s, `/vendor-bills/page?offset=${offset}&limit=${limit}`),
  vendorBillProfitTrend: (s: Session, year: number) => call<MonthlyProfitReport>(s, `/vendor-bills/profit-trend?year=${year}`),
  vendorBill: (s: Session, id: string) => call<VendorBill>(s, `/vendor-bills/${id}`),
  createVendorBill: (s: Session, value: SaveVendorBill) => call<VendorBill>(s, "/vendor-bills", { method: "POST", body: JSON.stringify(value) }),
  updateVendorBill: (s: Session, id: string, value: SaveVendorBill) => call<VendorBill>(s, `/vendor-bills/${id}`, { method: "PATCH", body: JSON.stringify(value) }),
  uploadVendorDocument: async (s: Session, companyId: string, billId: string, file: File) => {
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      throw new ApiError("Upload a PDF vendor invoice", 400);
    }
    if (file.size > 25 * 1024 * 1024) {
      throw new ApiError("Vendor invoice PDF must be 25 MB or smaller", 400);
    }
    const storagePath = `${companyId}/vendor-bills/${billId}/source.pdf`;
    const uploaded = await supabase.storage.from("invoice-documents").upload(storagePath, file, {
      contentType: "application/pdf",
      upsert: true,
    });
    if (uploaded.error) throw new ApiError(uploaded.error.message, 400);
    try {
      return await call<VendorBill>(s, `/vendor-bills/${billId}/document`, {
        method: "PATCH",
        body: JSON.stringify({ storagePath, fileName: safeInvoiceFileName(file.name) }),
      });
    } catch (reason) {
      await supabase.storage.from("invoice-documents").remove([storagePath]);
      throw reason;
    }
  },
  vendorDocumentUrl: async (storagePath: string) => {
    const result = await supabase.storage.from("invoice-documents").createSignedUrl(storagePath, 300);
    if (result.error) throw new ApiError(result.error.message, 400);
    return result.data.signedUrl;
  },
  removeVendorBill: async (s: Session, bill: VendorBill) => {
    await call<void>(s, `/vendor-bills/${bill.id}`, { method: "DELETE" });
    if (bill.sourceFilePath) {
      await supabase.storage.from("invoice-documents").remove([bill.sourceFilePath]);
    }
  },
  users: (s: Session) => call<ManagedUser[]>(s, "/users"),
  auditLogs: (s: Session, filters: { page: number; pageSize: number; action?: string; entityType?: string; actorUserId?: string; fromDate?: string; toDate?: string; search?: string }) => {
    const params = new URLSearchParams({ page: String(filters.page), pageSize: String(filters.pageSize) });
    for (const [key, value] of Object.entries(filters)) {
      if (key !== "page" && key !== "pageSize" && value) params.set(key, String(value));
    }
    return call<AuditLogPage>(s, `/audit-logs?${params.toString()}`);
  },
  authEvent: (s: Session, event: "login" | "logout", signal?: AbortSignal) => call<void>(s, "/audit-logs/auth-event", { method: "POST", body: JSON.stringify({ event }), signal }),
  createUser: (s: Session, value: CreateManagedUser) => call<ManagedUser>(s, "/users", { method: "POST", body: JSON.stringify(value) }),
  updateUser: (s: Session, id: string, value: UpdateManagedUser) => call<ManagedUser>(s, `/users/${id}`, { method: "PATCH", body: JSON.stringify(value) })
};
