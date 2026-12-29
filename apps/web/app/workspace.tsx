"use client";
import { createContext, FormEvent, Fragment, memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import type {
  Charge,
  Agent,
  AuditLog,
  Customer,
  Invoice,
  InvoiceProfitReport,
  JobDetail,
  JobSummary,
  MasterData,
  Port,
  RecordPage,
  SaveCustomer,
  SaveAgent,
  SaveJob,
  ManagedUser,
  CreateManagedUser,
  UpdateManagedUser,
  UpdateInvoice,
  SaveVendor,
  SaveVendorBill,
  SaveBranch,
  SaveTaxRate,
  Vendor,
  VendorBill,
} from "@transwave/contracts";
import { invoiceProfitTotals } from "@transwave/contracts";
import { api } from "./api";
import { useAuth } from "./auth";
import { invoicePrintTitle, printInvoice } from "./print-invoice";
import { aedAmountInWords } from "./amount-in-words";
import {
  clearJobFormDraft,
  readJobFormDraft,
  saveJobFormDraft,
} from "./job-form-draft";
import { parseContainerManifest } from "./container-manifest";
import { prepareVendorInvoicePdf, vendorInvoicePdfSizeSummary } from "./vendor-invoice-pdf";
import {
  clearVendorInvoiceDraft,
  readVendorInvoiceDraft,
  saveVendorInvoiceDraft,
} from "./vendor-invoice-draft";
import {
  navigationPaths,
  pageFromPathname,
  type NavigationPage,
  type Page,
} from "./navigation";
import {
  chargeAmounts,
  formatChargeRate,
  type ChargeCurrency,
} from "./charge-money";
import { shouldUppercaseApplicationInput } from "./text-input";
import {
  emptyInvoiceFilters,
  filterInvoices,
  hasInvoiceFilters,
  type InvoiceFilters,
} from "./invoice-filters";
import "./invoice-flow.css";
import "./job-editor.css";

type Dialog =
  | "customer"
  | "job"
  | "container"
  | "charge"
  | "invoice"
  | "invoiceEdit"
  | "port"
  | "service"
  | "branch"
  | "taxRate"
  | "agent"
  | "user"
  | "vendor"
  | "vendorBill"
  | null;
type AssignedService = JobDetail["services"][number];
type RefreshScope = "masters" | "jobs" | "invoices" | "vendorBills" | "users";
type DeletableMaster = "customers" | "vendors" | "ports" | "services" | "branches" | "tax-rates";
const pageDataScopes: Record<Page, RefreshScope[]> = {
  Dashboard: ["masters", "jobs", "invoices"],
  Customers: ["masters"],
  Jobs: ["masters", "jobs"],
  Invoices: ["masters", "vendorBills"],
  Costs: ["masters", "jobs", "invoices"],
  Masters: ["masters"],
  Users: ["masters", "users"],
  Activity: ["masters", "users"],
  "New Job": ["masters"],
  "New Vendor Invoice": ["masters", "jobs", "invoices", "vendorBills"],
};
type Confirmation = {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  run(): Promise<void>;
  cancel(): void;
};
const InlineEditorContext = createContext(false);
const money = new Intl.NumberFormat("en-AE", {
  style: "currency",
  currency: "AED",
});
const amountToAed = (unitRate: string, exchangeRate: string) => Math.round(Number(unitRate) * Number(exchangeRate) * 100) / 100;
const roundMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const profitAedAsUsd = (value: string | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "";
  return (Number(value) / 3.685).toFixed(2);
};
const metricTonnes = (kilograms: number) =>
  `${(kilograms / 1000).toLocaleString("en-US", { maximumFractionDigits: 3 })} MT`;
const icons: Record<NavigationPage, string> = {
  Dashboard: "▦",
  Customers: "◎",
  Jobs: "▣",
  Invoices: "◫",
  Costs: "◇",
  Masters: "⚙",
  Users: "♙",
  Activity: "◷",
};
const label = (value: string) => value.replaceAll("_", " ");
const activityRecordTypeLabel = (value: string) => {
  const labels: Record<string, string> = {
    job: "Job",
    invoice: "Invoice",
    customers: "Customer",
    vendors: "Vendor",
    vendor_bills: "Vendor invoice",
    vendor_bill_lines: "Vendor invoice line",
    invoice_lines: "Invoice line",
    shipments: "Shipment",
    job_services: "Job service",
    containers: "Container",
    job_charges: "Job charge",
    services: "Service",
    tax_rates: "Tax rate",
    branches: "Branch",
    ports: "Port",
    users: "User access",
    auth: "Access event",
  };
  return labels[value.toLowerCase()] ?? label(value).replace(/s$/, "").replace(/\b\w/g, (letter) => letter.toUpperCase());
};
const vendorBillStatusLabel = (status: VendorBill["status"]) =>
  status === "DRAFT" ? "PENDING REVIEW" : label(status);
function usePersistedViewState<T>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(initialValue);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setLoaded(false);
    try {
      const stored = window.localStorage.getItem(key);
      const parsed = stored ? JSON.parse(stored) as unknown : initialValue;
      if (
        parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
        initialValue && typeof initialValue === "object" && !Array.isArray(initialValue)
      ) {
        setValue({ ...initialValue, ...parsed } as T);
      } else {
        setValue(parsed as T);
      }
    } catch {
      setValue(initialValue);
    }
    setLoaded(true);
  }, [key]);
  useEffect(() => {
    if (!loaded) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Persisting view preferences is best-effort when storage is unavailable.
    }
  }, [key, loaded, value]);
  return [value, setValue, loaded] as const;
}

function ListPagination({ page, pageSize, total, onPage, onPageSize }: { page: number; pageSize: number; total: number; onPage(page: number): void; onPageSize(size: number): void }) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const visiblePages = Array.from({ length: Math.min(5, pageCount) }, (_, index) => {
    const start = Math.max(1, Math.min(page - 2, pageCount - 4));
    return start + index;
  });
  if (total <= 10) return null;
  return <div className="activity-pagination list-pagination">
    <label className="activity-page-size">Rows per page<select value={pageSize} onChange={(event) => onPageSize(Number(event.target.value))}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option></select></label>
    <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}</span>
    <div className="activity-page-buttons">
      <button className="soft compact" type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}><span className="page-word">Previous</span><span className="page-arrow" aria-hidden="true">‹</span></button>
      {visiblePages.map((number) => <button key={number} className={number === page ? "activity-page-current" : "soft compact"} type="button" aria-current={number === page ? "page" : undefined} onClick={() => onPage(number)}>{number}</button>)}
      <button className="soft compact" type="button" aria-label="Next page" disabled={page >= pageCount} onClick={() => onPage(page + 1)}><span className="page-word">Next</span><span className="page-arrow" aria-hidden="true">›</span></button>
    </div>
  </div>;
}

const recordRoute = (pathname: string) => {
  const [section, id] = pathname.split("/").filter(Boolean);
  return id && id !== "new" ? { section, id } : null;
};
const route = (job: JobSummary | JobDetail) =>
  [job.polName, job.transshipmentPortName, job.podName]
    .filter(Boolean)
    .join(" → ");
const blLabels = (record: { hbl?: string | null; mbl?: string | null }) =>
  [record.hbl && `HBL: ${record.hbl}`, record.mbl && `MBL: ${record.mbl}`]
    .filter(Boolean)
    .join(" · ");
const normalizedBl = (value: string | null | undefined) =>
  value?.replace(/[^a-z\d]/gi, "").toUpperCase() ?? "";
function invoiceVendorBillRelation(invoice: Invoice, bill: VendorBill): "linked" | "bill-of-lading" | "job" | "other-invoice" | null {
  if (bill.customerInvoiceId === invoice.id) return "linked";
  if (bill.customerInvoiceId) return bill.jobId === invoice.jobId ? "other-invoice" : null;
  if (bill.blNumber && [invoice.hbl, invoice.mbl].some((value) => normalizedBl(value) === normalizedBl(bill.blNumber))) {
    return "bill-of-lading";
  }
  return bill.jobId === invoice.jobId ? "job" : null;
}
const message = (reason: unknown) =>
  reason instanceof Error
    ? reason.message
    : "The operation could not be completed";
const nullable = (data: FormData, name: string) =>
  String(data.get(name) || "").trim() || null;
const nullableNumber = (data: FormData, name: string) => {
  const value = String(data.get(name) ?? "").trim();
  return value === "" ? null : Number(value);
};
const weightInKg = (data: FormData, name: string, unitName: string) => {
  const value = nullableNumber(data, name);
  return value === null
    ? null
    : value * (String(data.get(unitName)) === "MT" ? 1000 : 1);
};

function uppercaseApplicationInput(event: FormEvent<HTMLElement>) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
  if (!shouldUppercaseApplicationInput(target.tagName, target.type, target.dataset.keepCase === "true")) return;
  const uppercase = target.value.toUpperCase();
  if (uppercase === target.value) return;
  const selectionStart = target.selectionStart;
  const selectionEnd = target.selectionEnd;
  // Use the native setter so React's value tracker still detects this input
  // event. Assigning target.value here suppresses the field's onChange handler.
  const prototype = target instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(target, uppercase);
  if (selectionStart !== null && selectionEnd !== null) {
    target.setSelectionRange(selectionStart, selectionEnd);
  }
}

export function Workspace() {
  const router = useRouter();
  const pathname = usePathname();
  const { session, user, signOut } = useAuth();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const userId = user?.userId;
  const userRole = user?.role;
  const page = pageFromPathname(pathname);
  const record = recordRoute(pathname);
  const [masters, setMasters] = useState<MasterData | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [selectedJob, setSelectedJob] = useState<JobDetail | null>(null);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [vendorBills, setVendorBills] = useState<VendorBill[]>([]);
  const [selectedVendorBill, setSelectedVendorBill] = useState<VendorBill | null>(null);
  const [vendorInvoicePrefill, setVendorInvoicePrefill] = useState<{ jobId: string; customerInvoiceId: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [editingPort, setEditingPort] = useState<Port | null>(null);
  const [editingService, setEditingService] = useState<
    MasterData["services"][number] | null
  >(null);
  const [editingBranch, setEditingBranch] = useState<MasterData["branches"][number] | null>(null);
  const [editingTaxRate, setEditingTaxRate] = useState<MasterData["taxRates"][number] | null>(null);
  const [editingAgent, setEditingAgent] = useState<Agent | null>(null);
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [editingUser, setEditingUser] = useState<ManagedUser | null>(null);
  const [editingVendor, setEditingVendor] = useState<Vendor | null>(null);
  const [chargeService, setChargeService] = useState<{
    service: AssignedService;
    charge?: Charge;
  } | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const loadedScopes = useRef(new Set<RefreshScope>());
  const scopeRequests = useRef(new Map<RefreshScope, Promise<void>>());
  const canManageOperations = ["OWNER", "ADMIN", "OPERATIONS"].includes(
    user?.role ?? "VIEWER",
  );
  const canManageBilling = ["OWNER", "ADMIN", "OPERATIONS", "FINANCE"].includes(
    user?.role ?? "VIEWER",
  );
  const canManageCharges = ["OWNER", "ADMIN", "OPERATIONS", "FINANCE"].includes(
    user?.role ?? "VIEWER",
  );
  const canManageSetup = ["OWNER", "ADMIN", "OPERATIONS"].includes(user?.role ?? "VIEWER");
  const canDeleteMasters = ["OWNER", "ADMIN"].includes(user?.role ?? "VIEWER");
  const editorPage: NavigationPage | null =
    dialog === "job" || (dialog === "charge" && Boolean(chargeService?.charge))
      ? "Jobs"
      : dialog === "invoiceEdit"
        ? "Invoices"
        : dialog === "vendorBill" || (dialog === "vendor" && Boolean(editingVendor))
          ? "Costs"
          : dialog === "customer"
            ? "Customers"
            : (dialog === "port" && editingPort) ||
                (dialog === "service" && editingService) ||
                (dialog === "branch" && editingBranch) ||
                (dialog === "taxRate" && editingTaxRate) ||
                (dialog === "agent" && editingAgent)
              ? "Masters"
              : dialog === "user" && editingUser
                ? "Users"
                : null;

  const requestScope = useCallback((scope: RefreshScope, activeSession: Session, force = false): Promise<void> => {
    if (!force && loadedScopes.current.has(scope)) return Promise.resolve();
    const pending = scopeRequests.current.get(scope);
    if (pending) return pending;
    const request = (() => {
      switch (scope) {
        case "masters": return api.masters(activeSession).then(setMasters);
        case "jobs": return api.jobs(activeSession).then((nextJobs) => {
          setJobs(nextJobs);
          setSelectedJob((current) => current && nextJobs.some((job) => job.id === current.id) ? current : null);
        });
        case "invoices": return api.invoices(activeSession).then(setInvoices);
        case "vendorBills": return api.vendorBills(activeSession).then(setVendorBills);
        case "users": return ["OWNER", "ADMIN", "OPERATIONS"].includes(userRole ?? "")
          ? api.users(activeSession).then(setUsers)
          : Promise.resolve();
      }
    })().then(() => { loadedScopes.current.add(scope); });
    scopeRequests.current.set(scope, request);
    void request.finally(() => {
      if (scopeRequests.current.get(scope) === request) scopeRequests.current.delete(scope);
    });
    return request;
  }, [userRole]);

  const load = useCallback((force = false): Promise<void> => {
    const activeSession = sessionRef.current;
    if (!activeSession || !userId || !userRole) return Promise.resolve();
    const requiredScopes = pageDataScopes[page];
    if (!force && requiredScopes.every((scope) => loadedScopes.current.has(scope))) return Promise.resolve();
    setBusy(true);
    setError("");
    return Promise.all(requiredScopes.map((scope) => requestScope(scope, activeSession, force)))
      .then(() => undefined)
      .catch((reason: unknown) => setError(message(reason)))
      .finally(() => setBusy(false));
  }, [page, requestScope, userId, userRole]);

  async function refreshScopes(scopes: RefreshScope[]) {
    if (!session || !scopes.length) return;
    try {
      await Promise.all(scopes.map((scope) => requestScope(scope, session, true)));
    } catch (reason) {
      setError(message(reason));
    }
  }

  useEffect(() => {
    loadedScopes.current.clear();
    scopeRequests.current.clear();
    setMasters(null);
    setJobs([]);
    setInvoices([]);
    setVendorBills([]);
    setUsers([]);
    setSelectedJob(null);
    setSelectedInvoice(null);
    setSelectedVendorBill(null);
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 4000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    const activeSession = sessionRef.current;
    if (!activeSession || !record || !masters) return;
    if (record.section === "jobs" && selectedJob?.id !== record.id) {
      void api.job(activeSession, record.id).then(setSelectedJob).catch((reason) => setError(message(reason)));
    } else if (record.section === "invoices" && selectedInvoice?.id !== record.id) {
      void api.invoice(activeSession, record.id).then(setSelectedInvoice).catch((reason) => setError(message(reason)));
    } else if (record.section === "costs" && selectedVendorBill?.id !== record.id) {
      const cached = vendorBills.find((bill) => bill.id === record.id);
      if (cached) {
        setSelectedVendorBill(cached);
      } else {
        void api.vendorBill(activeSession, record.id).then(setSelectedVendorBill).catch((reason) => setError(message(reason)));
      }
    }
  }, [pathname, record?.id, record?.section, userId, masters, vendorBills]);

  useEffect(() => {
    if (!userId || !record) return;
    try {
      window.localStorage.setItem(`transwave:${userId}:last-detail:${record.section}`, pathname);
    } catch {
      // Keep navigation usable when browser storage is unavailable.
    }
  }, [pathname, record?.section, record?.id, userId]);

  const goTo = (next: Page) => {
    const destination = navigationPaths[next];
    if (pathname !== destination) router.push(destination);
  };

  async function openJob(id: string) {
    if (!session) return;
    setBusy(true);
    try {
      setSelectedJob(await api.job(session, id));
      router.push(`/jobs/${encodeURIComponent(id)}`);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }

  function updateJobCharges(job: JobDetail) {
    setSelectedJob(job);
    setJobs((current) => current.map((item) =>
      item.id === job.id ? { ...item, fullyInvoiced: job.fullyInvoiced } : item,
    ));
  }

  async function deleteJob(job: JobDetail) {
    if (!session) return;
    const deletedIndex = jobs.findIndex((item) => item.id === job.id);
    setBusy(true);
    setError("");
    setToast("");
    try {
      let remainingJobs: JobSummary[] | undefined;
      try {
        await api.removeJob(session, job.id);
      } catch (reason) {
        if (message(reason) !== "Job not found") throw reason;
        remainingJobs = await api.jobs(session);
        if (remainingJobs.some((item) => item.id === job.id)) throw reason;
      }
      setToast(`${job.jobNumber} deleted successfully`);
      if (remainingJobs === undefined) {
        try {
          remainingJobs = await api.jobs(session);
        } catch {
          remainingJobs = jobs.filter((item) => item.id !== job.id);
        }
      }
      const availableJobs = remainingJobs ?? [];
      setJobs(availableJobs);
      const nextIndex = Math.min(Math.max(deletedIndex, 0), availableJobs.length - 1);
      const nextJob = availableJobs[nextIndex];
      if (nextJob) {
        setSelectedJob(await api.job(session, nextJob.id));
        router.push(`/jobs/${encodeURIComponent(nextJob.id)}`);
      } else {
        setSelectedJob(null);
        router.push("/jobs");
      }
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }
  async function openInvoice(id: string) {
    if (!session) return;
    const cached = invoices.find((invoice) => invoice.id === id);
    if (cached) {
      setSelectedInvoice(cached);
      router.push(`/invoices/${encodeURIComponent(id)}`);
      return;
    }
    setBusy(true);
    try {
      setSelectedInvoice(await api.invoice(session, id));
      router.push(`/invoices/${encodeURIComponent(id)}`);
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }
  const openVendorBill = useCallback((id: string) => {
    if (!session) return;
    const cached = vendorBills.find((bill) => bill.id === id);
    if (cached) {
      setSelectedVendorBill(cached);
      router.push(`/costs/${encodeURIComponent(id)}`);
      return;
    }
    setBusy(true);
    void api.vendorBill(session, id)
      .then((bill) => {
        setSelectedVendorBill(bill);
        router.push(`/costs/${encodeURIComponent(id)}`);
      })
      .catch((reason) => setError(message(reason)))
      .finally(() => setBusy(false));
  }, [session, vendorBills, router]);
  async function openVendorDocument(storagePath: string) {
    setBusy(true);
    setError("");
    try {
      const url = await api.vendorDocumentUrl(storagePath);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }
  async function act<T>(
    work: () => Promise<T>,
    after?: (value: T) => void,
    scopes: RefreshScope[] = [],
  ): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      const value = await work();
      after?.(value);
      setDialog(null);
      if (scopes.length) await refreshScopes(scopes);
      setBusy(false);
      return true;
    } catch (reason) {
      setError(message(reason));
      setBusy(false);
      return false;
    }
  }
  function confirmAction<T>(
    options: Omit<Confirmation, "run" | "cancel">,
    work: () => Promise<T>,
    after?: (value: T) => void,
    scopes: RefreshScope[] = [],
  ): Promise<boolean> {
    return new Promise((resolve) => {
      setConfirmation({
        ...options,
        run: async () => {
          const success = await act(work, after, scopes);
          setConfirmation(null);
          resolve(success);
        },
        cancel: () => {
          setConfirmation(null);
          resolve(false);
        },
      });
    });
  }
  const nav = (next: Page) => {
    const destination = navigationPaths[next];
    const sectionByPage: Partial<Record<NavigationPage, string>> = {
      Customers: "customers", Jobs: "jobs", Invoices: "invoices", Costs: "costs",
    };
    const rememberedSection = sectionByPage[next as NavigationPage];
    let rememberedPath: string | null = null;
    if (userId && rememberedSection && page !== next) {
      try {
        const candidate = window.localStorage.getItem(`transwave:${userId}:last-detail:${rememberedSection}`);
        if (candidate?.startsWith(`${destination}/`)) rememberedPath = candidate;
      } catch {
        // Fall back to the page list if browser storage is unavailable.
      }
    }
    router.push(rememberedPath || destination);
    if (!editorPage) setDialog(null);
    setProfileOpen(false);
    setMobileMenuOpen(false);
    setError("");
  };
  const openNewJob = () => {
    setSelectedJob(null);
    setDialog(null);
    setError("");
    goTo("New Job");
  };
  const closeJobPage = () => {
    goTo("Jobs");
  };
  const openNewVendorInvoice = () => {
    setSelectedVendorBill(null);
    setVendorInvoicePrefill(null);
    setDialog(null);
    setError("");
    goTo("New Vendor Invoice");
  };
  const openVendorInvoiceForInvoice = (invoice: Invoice) => {
    setSelectedVendorBill(null);
    setVendorInvoicePrefill({ jobId: invoice.jobId, customerInvoiceId: invoice.id });
    setDialog(null);
    setError("");
    goTo("New Vendor Invoice");
  };
  const closeVendorInvoicePage = () => {
    setVendorInvoicePrefill(null);
    goTo("Costs");
  };
  function deleteMaster(kind: DeletableMaster, id: string, name: string) {
    if (!session || !canDeleteMasters) return;
    void confirmAction({
      title: "Delete master record?",
      message: `${name} will be permanently deleted if it is unused.`,
      confirmLabel: "Delete record",
      danger: true,
    }, () => api.deleteMaster(session, kind, id), () => {
      setToast(`${name} deleted successfully`);
      if (kind === "customers") router.push("/customers");
    }, ["masters"]);
  }
  if (!session || !user || !masters)
    return (
      <div className="center-state">{error || "Loading company data…"}</div>
    );
  const unbilled =
    selectedJob?.charges.filter((charge) => !charge.invoiceId) ?? [];

  const pages = (Object.keys(icons) as NavigationPage[]).filter(
    (item) =>
      (item !== "Users" || ["OWNER", "ADMIN", "OPERATIONS"].includes(user.role)) &&
      (item !== "Activity" || ["OWNER", "ADMIN"].includes(user.role))
  );
  const managedProfile = users.find((item) => item.id === user.userId);
  const profileName =
    managedProfile?.name ||
    user.email
      .split("@")[0]
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  const profileInitials = profileName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
  return (
    <main className="app-shell" onInputCapture={uppercaseApplicationInput}>
      <div className="mobile-app-bar">
        <div className="mobile-app-bar-brand">
          <button
            type="button"
            className="mobile-menu-trigger"
            aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-navigation-menu"
            onClick={() => { setProfileOpen(false); setMobileMenuOpen((open) => !open); }}
          >
            <span aria-hidden="true"><i /><i /><i /></span>
          </button>
          <span className="mobile-brand-slot">
            <img className="mobile-brand-logo" src="/images/tsw-logo.png" alt="TransWave Shipping and Logistics" />
          </span>
        </div>
        {mobileMenuOpen && <>
          <button className="mobile-menu-backdrop" aria-label="Close navigation menu" onClick={() => setMobileMenuOpen(false)} />
          <nav id="mobile-navigation-menu" className="mobile-navigation-menu" aria-label="Main navigation">
            <div className="mobile-navigation-head">
              <h2>Menu</h2>
              <button type="button" aria-label="Close navigation menu" onClick={() => setMobileMenuOpen(false)}>×</button>
            </div>
            {pages.map((item) => (
              <button
                key={item}
                type="button"
                aria-current={page === item || (page === "New Job" && item === "Jobs") || (page === "New Vendor Invoice" && item === "Costs") ? "page" : undefined}
                className={page === item || (page === "New Job" && item === "Jobs") || (page === "New Vendor Invoice" && item === "Costs") ? "menu active" : "menu"}
                onClick={() => nav(item)}
              ><span>{icons[item]}</span>{item}</button>
            ))}
          </nav>
        </>}
        <div className="mobile-profile-area">
          {profileOpen && (
            <>
            <button className="profile-backdrop" aria-label="Close profile menu" onClick={() => setProfileOpen(false)} />
            <div className="profile-menu mobile-profile-menu" role="dialog" aria-modal="true" aria-label="Profile">
              <div className="profile-menu-head">
                <i>{profileInitials}</i>
                <span><b>{profileName}</b><small>{label(user.role)}</small></span>
              </div>
              <dl><div><dt>Email</dt><dd>{user.email}</dd></div><div><dt>Company</dt><dd>{user.companyName}</dd></div>{user.branchName&&<div><dt>Branch</dt><dd>{user.branchName}</dd></div>}</dl>
              <button className="profile-signout" onClick={() => void signOut()}>Sign out</button>
            </div>
            </>
          )}
          <button className="profile-trigger mobile-profile-trigger" aria-expanded={profileOpen} aria-label="Open profile" onClick={() => { setMobileMenuOpen(false); setProfileOpen((open) => !open); }}>
            <i>{profileInitials}</i>
            <span><b>{profileName}</b><small>{label(user.role)}</small></span>
            <em>⌄</em>
          </button>
        </div>
      </div>
      <aside className="side">
        <div className="logo">
          <img
            className="brand-logo"
            src="/images/tsw-logo.png"
            alt="TransWave Shipping and Logistics"
          />
        </div>
        <p className="section-label">OPERATIONS</p>
        {pages.map((item) => (
          <button
            key={item}
            className={
              page === item ||
              (page === "New Job" && item === "Jobs") ||
              (page === "New Vendor Invoice" && item === "Costs")
                ? "menu active"
                : "menu"
            }
            onClick={() => nav(item)}
          >
            <span>{icons[item]}</span>
            {item}
          </button>
        ))}
        <div className="profile-area">
          {profileOpen && (
            <div className="profile-menu" role="dialog" aria-label="Profile">
              <div className="profile-menu-head">
                <i>{profileInitials}</i>
                <span><b>{profileName}</b><small>{label(user.role)}</small></span>
              </div>
              <dl><div><dt>Email</dt><dd>{user.email}</dd></div><div><dt>Company</dt><dd>{user.companyName}</dd></div>{user.branchName&&<div><dt>Branch</dt><dd>{user.branchName}</dd></div>}</dl>
              <button className="profile-signout" onClick={() => void signOut()}>Sign out</button>
            </div>
          )}
          <button className="profile-trigger" aria-expanded={profileOpen} aria-label="Open profile" onClick={() => setProfileOpen((open) => !open)}>
            <i>{profileInitials}</i>
            <span><b>{profileName}</b><small>{label(user.role)}</small></span>
            <em>⌃</em>
          </button>
        </div>
      </aside>
      <section className="workspace" hidden={editorPage === page}>
        <header>
          <div>
            <h1>{page === "New Job" ? "Create job" : page === "New Vendor Invoice" ? "Record vendor invoice" : record ? ` ${page.slice(0, -1)} details` : page}</h1>
          </div>
          <div className="header-actions">
            {record ? (
              <>
                <button className={record.section === "costs" ? "soft cost-back-button" : "soft"} onClick={() => { try { window.localStorage.removeItem(`transwave:${user.userId}:last-detail:${record.section}`); } catch {} goTo(page as NavigationPage); }}>← Back to {page.toLowerCase()}</button>
                {record.section === "costs" && canManageBilling && (
                  <>
                    <button className="soft" onClick={() => void load(true)}>Refresh</button>
                    <button className="soft" onClick={() => { setEditingVendor(null); setDialog("vendor"); }}>+ Vendor</button>
                    <button className="button" onClick={openNewVendorInvoice}>+ Vendor invoice</button>
                  </>
                )}
              </>
            ) : page === "New Job" ? (
              <button className="soft" onClick={closeJobPage}>
                ← Back to jobs
              </button>
            ) : page === "New Vendor Invoice" ? (
              <button className="soft" onClick={closeVendorInvoicePage}>
                ← Back to costs
              </button>
            ) : (
              <button className="soft" onClick={() => void load(true)}>
                Refresh
              </button>
            )}
            {!record && page === "Customers" && canManageOperations && (
              <button
                className="button"
                onClick={() => {
                  setEditingCustomer(null);
                  setDialog("customer");
                }}
              >
                + New customer
              </button>
            )}
            {!record && page === "Jobs" && canManageOperations && (
              <button className="button" onClick={openNewJob}>
                + New job
              </button>
            )}
            {!record && page === "Costs" && canManageBilling && (
              <>
                <button className="soft" onClick={() => { setEditingVendor(null); setDialog("vendor"); }}>
                  + Vendor
                </button>
                <button className="button" onClick={openNewVendorInvoice}>
                  + Vendor invoice
                </button>
              </>
            )}
          </div>
        </header>
        {error && (
          <div className="error-banner" role="alert">
            <span>{error}</span>
            <button onClick={() => setError("")}>×</button>
          </div>
        )}
        {toast && (
          <div className="success-toast" role="status" aria-live="polite">
            <span>{toast}</span>
            <button aria-label="Dismiss notification" onClick={() => setToast("")}>×</button>
          </div>
        )}
        {busy && <div className="progress" />}
        {page === "Dashboard" && (
          <Dashboard
            jobs={jobs.filter((job) => !job.fullyInvoiced)}
            invoices={invoices}
            viewStateKey={`transwave:${user.userId}:dashboard`}
            onJob={openJob}
            onNavigate={nav}
            canViewFinancials={["OWNER", "ADMIN"].includes(user.role)}
          />
        )}
        {page === "Customers" && (
          <Customers
            viewStateKey={`transwave:${user.userId}:customers`}
            customers={masters.customers}
            selectedId={record?.section === "customers" ? record.id : null}
            onOpen={(id) => router.push(`/customers/${encodeURIComponent(id)}`)}
            canEdit={canManageOperations}
            onDelete={canDeleteMasters ? (value) => deleteMaster("customers", value.id, value.name) : undefined}
            onEdit={(value) => {
              setEditingCustomer(value);
              setDialog("customer");
            }}
          />
        )}
        {page === "Jobs" && (
          <Jobs
            viewStateKey={`transwave:${user.userId}:jobs`}
            jobs={jobs}
            selected={record?.section === "jobs" ? selectedJob : null}
            canEdit={canManageOperations}
            onDelete={() => selectedJob && void confirmAction(
              {
                title: "Delete this job?",
                message: `Permanently delete ${selectedJob.jobNumber} and its containers, services and charges? Jobs with customer invoices or vendor bills cannot be deleted.`,
                confirmLabel: "Delete job",
                danger: true,
              },
              () => deleteJob(selectedJob),
            )}
            canBill={canManageCharges}
            canInvoice={canManageBilling}
            onOpen={openJob}
            detailOnly={false}
            onEdit={() => setDialog("job")}
            onContainer={() => setDialog("container")}
            onRemoveContainer={(id) =>
              void confirmAction({ title: "Remove container?", message: "The container will be removed from this job.", confirmLabel: "Remove container", danger: true },
                () => api.removeContainer(session, selectedJob!.id, id),
                setSelectedJob,
              )
            }
            onCharge={(service, charge) => {
              setChargeService({ service, charge });
              setDialog("charge");
            }}
            onRemoveCharge={(id) =>
              void confirmAction({ title: "Delete charge?", message: "This job charge will be permanently deleted.", confirmLabel: "Delete charge", danger: true },
                () => api.removeCharge(session, selectedJob!.id, id),
                updateJobCharges,
                selectedJob!.charges.some((charge) => charge.id === id && charge.invoiceStatus === "DRAFT") ? ["invoices"] : [],
              )
            }
            onInvoice={() => setDialog("invoice")}
            onOpenInvoice={openInvoice}
          />
        )}
        {page === "New Job" && canManageOperations && (
          <JobEditor
            initial={null}
            data={masters}
            session={session}
            updateMasters={(update) => setMasters((current) => current && update(current))}
            draftOwner={user.userId}
            close={closeJobPage}
            save={(input) =>
              act(
                () => api.createJob(session, input),
                (value) => {
                  setSelectedJob(value);
                  router.push(`/jobs/${encodeURIComponent(value.id)}`);
                },
                ["jobs"],
              )
            }
          />
        )}
        {page === "New Vendor Invoice" && canManageBilling && (
          <NewVendorInvoiceEditor
            data={masters}
            jobs={jobs}
            invoices={invoices}
            bills={vendorBills}
            initialJobId={vendorInvoicePrefill?.jobId}
            initialCustomerInvoiceId={vendorInvoicePrefill?.customerInvoiceId}
            draftOwner={user.userId}
            close={closeVendorInvoicePage}
            save={(input, file) => act(async () => {
              const saved = await api.createVendorBill(session, {
                ...input,
                status: input.paymentDate ? "PAID" : "APPROVED",
              });
              try {
                return await api.uploadVendorDocument(session, user.companyId, saved.id, file);
              } catch (reason) {
                await api.removeVendorBill(session, saved);
                throw reason;
              }
            }, (value) => {
              setSelectedVendorBill(value);
              router.push(`/costs/${encodeURIComponent(value.id)}`);
            }, ["vendorBills"])}
          />
        )}
        {page === "Invoices" && (
          <Invoices
            viewStateKey={`transwave:${user.userId}:invoices`}
            invoices={invoices}
            onLoadMore={(offset, vendorInvoice) => api.invoicePage(session, offset, 20, vendorInvoice)}
            bills={vendorBills}
            selected={record?.section === "invoices" ? selectedInvoice : null}
            canIssue={canManageBilling}
            canCreateSimilar={canManageOperations}
            canManageVendorInvoices={canManageBilling}
            relatedVendorBills={selectedInvoice ? vendorBills.filter((bill) => {
              const relation = invoiceVendorBillRelation(selectedInvoice, bill);
              return relation !== null && relation !== "other-invoice";
            }) : []}
            onEdit={() => setDialog("invoiceEdit")}
            onAddVendorInvoice={() => selectedInvoice && openVendorInvoiceForInvoice(selectedInvoice)}
            onOpenVendorBill={openVendorBill}
            onMarkPaid={async (paymentDate) => {
              if (!selectedInvoice) return false;
              const success = await act(
                () => api.markInvoicePaid(session, selectedInvoice.id, paymentDate),
                setSelectedInvoice,
                ["invoices"],
              );
              if (success) setToast(`${selectedInvoice.invoiceNumber || selectedInvoice.draftReference} marked as paid`);
              return success;
            }}
            onOpen={openInvoice}
            onCreateSimilar={() =>
              selectedInvoice &&
              void confirmAction(
                {
                  title: "Create a similar job?",
                  message: `Copy customer, shipment, services and charges from ${selectedInvoice.jobNumber}. HBL, MBL and container numbers will start empty so you can enter the new shipment details.`,
                  confirmLabel: "Create similar job",
                },
                async () => {
                  const copy = await api.createSimilarJob(session, selectedInvoice.jobId);
                  return api.updateJob(session, copy.id, {
                    customerId: copy.customerId,
                    branchId: copy.branchId,
                    transportMode: copy.transportMode,
                    status: copy.status,
                    plannedContainerType: copy.plannedContainerType,
                    plannedContainerCount: copy.plannedContainerCount,
                    polId: copy.polId,
                    podId: copy.podId,
                    transshipmentPortId: copy.transshipmentPortId,
                    vessel: copy.vessel,
                    voyage: copy.voyage,
                    sailedDate: copy.sailedDate,
                    originPort: copy.originPort,
                    placeOfDelivery: copy.placeOfDelivery,
                    shipper: copy.shipper,
                    consignee: copy.consignee,
                    notifyName: copy.notifyName,
                    commodity: copy.commodity,
                    salesPerson: copy.salesPerson,
                    customerReference: copy.customerReference,
                    packageCount: copy.packageCount,
                    weightKg: copy.weightKg,
                    volumeCbm: copy.volumeCbm,
                    chargeableWeightKg: copy.chargeableWeightKg,
                    customsDocReference: copy.customsDocReference,
                    shipmentTerms: copy.shipmentTerms,
                    hbl: null,
                    mbl: null,
                    containerNumbers: [],
                    serviceIds: copy.services.map((service) => service.id),
                  });
                },
                (value) => {
                  setSelectedJob(value);
                  router.push(`/jobs/${encodeURIComponent(value.id)}`);
                },
                ["jobs"],
              )
            }
            onIssue={() =>
              selectedInvoice &&
              void act(
                () => api.issueInvoice(session, selectedInvoice.id),
                (issued) => {
                  setSelectedInvoice(issued);
                  loadedScopes.current.delete("jobs");
                  setSelectedJob((job) => job?.id === issued.jobId ? null : job);
                },
                ["invoices"],
              )
            }
            detailOnly={false}
          />
        )}
        {page === "Costs" && (
          <Costs
            session={session}
            canViewReports={["OWNER", "ADMIN", "FINANCE"].includes(user.role)}
            viewStateKey={`transwave:${user.userId}:costs`}
            bills={vendorBills}
            onLoadMore={(offset) => api.vendorBillPage(session, offset, 20)}
            invoices={invoices}
            vendors={masters.vendors}
            agents={masters.agents}
            selected={record?.section === "costs"
              ? selectedVendorBill?.id === record.id
                ? selectedVendorBill
                : vendorBills.find((bill) => bill.id === record.id) ?? null
              : null}
            routeId={record?.section === "costs" ? record.id : null}
            canEdit={canManageBilling}
            onOpen={openVendorBill}
            detailOnly={false}
            onEdit={() => setDialog("vendorBill")}
            onDelete={() => selectedVendorBill && void confirmAction({ title: "Delete vendor invoice?", message: `${selectedVendorBill.vendorInvoiceNumber} and its uploaded document will be permanently deleted.`, confirmLabel: "Delete invoice", danger: true }, () => api.removeVendorBill(session, selectedVendorBill), () => setSelectedVendorBill(null), ["vendorBills"])}
            onVendor={(vendor) => { setEditingVendor(vendor); setDialog("vendor"); }}
            onDeleteVendor={canDeleteMasters ? (vendor) => deleteMaster("vendors", vendor.id, vendor.name) : undefined}
            onOpenInvoice={openInvoice}
            onOpenDocument={(path) => void openVendorDocument(path)}
          />
        )}
        {page === "Masters" && (
          <Masters
            data={masters}
            canEdit={canManageSetup}
            onDelete={canDeleteMasters ? deleteMaster : undefined}
            onNewPort={() => {
              setEditingPort(null);
              setDialog("port");
            }}
            onEditPort={(value) => {
              setEditingPort(value);
              setDialog("port");
            }}
            onTogglePort={(value) =>
              void act(() =>
                api.updatePort(session, value.id, { active: !value.active }),
                undefined,
                ["masters"],
              )
            }
            onNewService={() => {
              setEditingService(null);
              setDialog("service");
            }}
            onEditService={(value) => {
              setEditingService(value);
              setDialog("service");
            }}
            onToggleService={(value) =>
              void act(() =>
                api.updateService(session, value.id, { active: !value.active }),
                undefined,
                ["masters"],
              )
            }
            onNewBranch={() => { setEditingBranch(null); setDialog("branch"); }}
            onEditBranch={(value) => { setEditingBranch(value); setDialog("branch"); }}
            onToggleBranch={(value) => void act(() => api.updateBranch(session, value.id, { active: !value.active }), undefined, ["masters"])}
            onNewTaxRate={() => { setEditingTaxRate(null); setDialog("taxRate"); }}
            onEditTaxRate={(value) => { setEditingTaxRate(value); setDialog("taxRate"); }}
            onNewAgent={() => { setEditingAgent(null); setDialog("agent"); }}
            onEditAgent={(value) => { setEditingAgent(value); setDialog("agent"); }}
            onToggleAgent={(value) => void act(() => api.updateAgent(session, value.id, { active: !value.active }), undefined, ["masters"])}
          />
        )}
        {page === "Users" && (
          <Users
            users={users}
            currentUserId={user.userId}
            canManageOwners={user.role === "OWNER"}
            onNew={() => {
              setEditingUser(null);
              setDialog("user");
            }}
            onEdit={(value) => {
              setEditingUser(value);
              setDialog("user");
            }}
            onToggle={(value) =>
              void act(() =>
                api.updateUser(session, value.id, { active: !value.active }),
                undefined,
                ["users"],
              )
            }
          />
        )}
        {page === "Activity" && ["OWNER", "ADMIN"].includes(user.role) && (
          <ActivityLogs session={session} users={users} viewStateKey={`transwave:${user.userId}:activity`} />
        )}
      </section>
      {dialog === "customer" && (
        <EditorSurface inline visible={page === "Customers"}>
          <CustomerDialog
            initial={editingCustomer}
            currencies={masters.currencies}
            close={() => setDialog(null)}
            save={(input) =>
              void (editingCustomer
                ? confirmAction({ title: "Save customer changes?", message: `Update the saved details for ${editingCustomer.name}?`, confirmLabel: "Save changes" }, () => api.updateCustomer(session, editingCustomer.id, input), undefined, ["masters"])
                : act(() => api.createCustomer(session, input), undefined, ["masters"]))
            }
          />
        </EditorSurface>
      )}
      {dialog === "job" && selectedJob && (
        <EditorSurface inline visible={page === "Jobs"}>
          <JobEditor
            initial={selectedJob}
            data={masters}
            session={session}
            updateMasters={(update) => setMasters((current) => current && update(current))}
            draftOwner={user.userId}
            close={() => setDialog(null)}
            save={(input) =>
              confirmAction({ title: "Save job changes?", message: `Update ${selectedJob.jobNumber} with these details?`, confirmLabel: "Save changes" },
                () => api.updateJob(session, selectedJob.id, input),
                (value) => {
                  setSelectedJob(value);
                  router.push(`/jobs/${encodeURIComponent(value.id)}`);
                },
                ["jobs"],
              )
            }
          />
        </EditorSurface>
      )}
      {dialog === "container" && selectedJob && (
        <ContainerDialog
          close={() => setDialog(null)}
          save={(input) =>
            void act(
              () => api.addContainer(session, selectedJob.id, input),
              setSelectedJob,
              [],
            )
          }
        />
      )}
      {dialog === "charge" && selectedJob && chargeService && (
        <EditorSurface inline={Boolean(chargeService.charge)} visible={page === "Jobs"}>
          <ChargeDialog
            item={chargeService}
            plannedContainerCount={selectedJob.plannedContainerCount}
            taxes={masters.taxRates}
            currencies={masters.currencies}
            close={() => setDialog(null)}
            save={(input) =>
              chargeService.charge
                ? confirmAction({ title: "Update charge?", message: `Save the revised ${chargeService.service.name} charge?`, confirmLabel: "Update charge" }, () => api.saveCharge(session, selectedJob.id, input), setSelectedJob, chargeService.charge.invoiceStatus === "DRAFT" ? ["invoices"] : [])
                : act(() => api.saveCharge(session, selectedJob.id, input), updateJobCharges, [])
            }
          />
        </EditorSurface>
      )}
      {dialog === "invoice" && selectedJob && (
        <InvoiceDialog
          charges={unbilled}
          containerCount={selectedJob.plannedContainerCount}
          oceanServiceIds={selectedJob.services
            .filter((service) => service.code.toUpperCase() === "OCEAN" || service.name.toLowerCase() === "ocean freight")
            .map((service) => service.id)}
          close={() => setDialog(null)}
          save={(ids) =>
            act(
              () => api.createDraft(session, selectedJob.id, ids),
              (value) => {
                setSelectedInvoice(value);
                router.push(`/invoices/${encodeURIComponent(value.id)}`);
              },
              ["invoices"],
            )
          }
        />
      )}
      {dialog === "invoiceEdit" && selectedInvoice && (
        <EditorSurface inline visible={page === "Invoices"}>
          <InvoiceEditDialog
            invoice={selectedInvoice}
            customers={masters.customers}
            taxes={masters.taxRates}
            saveError={error}
            close={() => setDialog(null)}
            save={(input) => act(
              () => api.updateInvoice(session, selectedInvoice.id, input),
              setSelectedInvoice,
              ["invoices"],
            )}
          />
        </EditorSurface>
      )}
      {dialog === "port" && (
        <EditorSurface inline={Boolean(editingPort)} visible={page === "Masters"}>
          <PortDialog
            initial={editingPort}
            close={() => setDialog(null)}
            save={(input) =>
              void (editingPort
                ? confirmAction({ title: "Save port changes?", message: `Update ${editingPort.name}?`, confirmLabel: "Save changes" }, () => api.updatePort(session, editingPort.id, input), undefined, ["masters"])
                : act(() => api.createPort(session, input), undefined, ["masters"]))
            }
          />
        </EditorSurface>
      )}
      {dialog === "service" && (
        <EditorSurface inline={Boolean(editingService)} visible={page === "Masters"}>
          <ServiceDialog
            initial={editingService}
            data={masters}
            close={() => setDialog(null)}
            save={(input) =>
              void (editingService
                ? confirmAction({ title: "Save service changes?", message: `Update ${editingService.name}?`, confirmLabel: "Save changes" }, () => api.updateService(session, editingService.id, input), undefined, ["masters"])
                : act(() => api.createService(session, input), undefined, ["masters"]))
            }
          />
        </EditorSurface>
      )}
      {dialog === "branch" && (
        <EditorSurface inline={Boolean(editingBranch)} visible={page === "Masters"}>
          <BranchDialog
            initial={editingBranch}
            close={() => setDialog(null)}
            save={(input) => void (editingBranch
              ? confirmAction({ title: "Save branch changes?", message: `Update ${editingBranch.name}?`, confirmLabel: "Save changes" }, () => api.updateBranch(session, editingBranch.id, input), undefined, ["masters"])
              : act(() => api.createBranch(session, input), undefined, ["masters"]))}
          />
        </EditorSurface>
      )}
      {dialog === "taxRate" && (
        <EditorSurface inline={Boolean(editingTaxRate)} visible={page === "Masters"}>
          <TaxRateDialog
            initial={editingTaxRate}
            close={() => setDialog(null)}
            save={(input) => void (editingTaxRate
              ? confirmAction({ title: "Save tax rate changes?", message: `Update ${editingTaxRate.code}? Existing invoice snapshots will not change.`, confirmLabel: "Save changes" }, () => api.updateTaxRate(session, editingTaxRate.id, input), undefined, ["masters"])
              : act(() => api.createTaxRate(session, input), undefined, ["masters"]))}
          />
        </EditorSurface>
      )}
      {dialog === "agent" && (
        <EditorSurface inline={Boolean(editingAgent)} visible={page === "Masters"}>
          <AgentDialog
            initial={editingAgent}
            close={() => setDialog(null)}
            save={(input) => void (editingAgent
              ? confirmAction({ title: "Save agent changes?", message: `Update ${editingAgent.name}? Historical commission snapshots will remain unchanged.`, confirmLabel: "Save changes" }, () => api.updateAgent(session, editingAgent.id, input), undefined, ["masters"])
              : act(() => api.createAgent(session, input), undefined, ["masters"]))}
          />
        </EditorSurface>
      )}
      {dialog === "user" && (
        <EditorSurface inline={Boolean(editingUser)} visible={page === "Users"}>
          <UserDialog
            initial={editingUser}
            canAssignOwner={user.role === "OWNER"}
            close={() => setDialog(null)}
            save={(input) =>
              void (editingUser
                ? confirmAction({ title: "Save user changes?", message: `Update access and profile details for ${editingUser.name}?`, confirmLabel: "Save changes" }, () => api.updateUser(
                      session,
                      editingUser.id,
                      input as UpdateManagedUser,
                    ), undefined, ["users"])
                : act(() => api.createUser(session, input as CreateManagedUser), undefined, ["users"]))
            }
          />
        </EditorSurface>
      )}
      {dialog === "vendor" && (
        <EditorSurface inline={Boolean(editingVendor)} visible={page === "Costs"}>
          <VendorDialog
            initial={editingVendor}
            close={() => setDialog(null)}
            save={(input) => void (editingVendor ? confirmAction({ title: "Save vendor changes?", message: `Update ${editingVendor.name}?`, confirmLabel: "Save changes" }, () => api.updateVendor(session, editingVendor.id, input), undefined, ["masters", "vendorBills"]) : act(() => api.createVendor(session, input), undefined, ["masters"]))}
          />
        </EditorSurface>
      )}
      {dialog === "vendorBill" && (
        <EditorSurface inline visible={page === "Costs"}>
          <VendorBillDialog
            initial={selectedVendorBill}
            data={masters}
            jobs={jobs}
            invoices={invoices}
            bills={vendorBills}
            close={() => setDialog(null)}
            save={(input, file) => void confirmAction({ title: "Save vendor invoice changes?", message: "The expense, links and uploaded document will be updated.", confirmLabel: "Save changes" }, async () => {
              const saved = selectedVendorBill
                ? await api.updateVendorBill(session, selectedVendorBill.id, input)
                : await api.createVendorBill(session, input);
              if (!file) return saved;
              try {
                return await api.uploadVendorDocument(session, user.companyId, saved.id, file);
              } catch (reason) {
                if (!selectedVendorBill) await api.removeVendorBill(session, saved);
                throw reason;
              }
            }, setSelectedVendorBill, ["vendorBills"])}
          />
        </EditorSurface>
      )}
      {confirmation && (
        <ConfirmationDialog
          {...confirmation}
        />
      )}
    </main>
  );
}

function Dashboard({
  jobs,
  invoices,
  viewStateKey,
  onJob,
  onNavigate,
  canViewFinancials,
}: {
  jobs: JobSummary[];
  invoices: Invoice[];
  viewStateKey: string;
  onJob(id: string): void;
  onNavigate(page: Page): void;
  canViewFinancials: boolean;
}) {
  const now = new Date();
  const currentYear = String(now.getFullYear());
  const [reportView, setReportView] = usePersistedViewState(viewStateKey, {
    revenuePeriod: "month" as "month" | "year" | "all",
    selectedMonth: String(now.getMonth() + 1).padStart(2, "0"),
    selectedYear: currentYear,
  });
  const { revenuePeriod, selectedMonth, selectedYear } = reportView;
  const reportYears = [...new Set([
    currentYear,
    ...invoices.flatMap((invoice) => [invoice.paymentDate, invoice.invoiceDate, invoice.issuedAt, invoice.createdAt]
      .filter((date): date is string => Boolean(date))
      .map((date) => date.slice(0, 4))),
  ])].sort((left, right) => Number(right) - Number(left));
  const periodMatches = (date: string | null, period: "month" | "year" | "all") => {
    if (period === "all") return true;
    if (!date) return false;
    const key = date.slice(0, 10);
    return period === "month"
      ? key.startsWith(`${selectedYear}-${selectedMonth}`)
      : key.startsWith(selectedYear);
  };
  const paidInvoices = invoices.filter((invoice) => invoice.paymentStatus === "PAID");
  const issuedInvoices = invoices.filter((invoice) => invoice.status === "ISSUED");
  const revenueDate = (invoice: Invoice) => invoice.paymentDate;
  const issuedDate = (invoice: Invoice) =>
    invoice.issuedAt || invoice.invoiceDate || invoice.createdAt;
  const selectedPaidInvoices = paidInvoices.filter((invoice) => periodMatches(revenueDate(invoice), revenuePeriod));
  const selectedIssuedInvoices = issuedInvoices.filter((invoice) => periodMatches(issuedDate(invoice), revenuePeriod));
  const paidRevenue = selectedPaidInvoices.reduce((sum, invoice) => sum + Number(invoice.subtotal), 0);
  const issuedValue = selectedIssuedInvoices.reduce((sum, invoice) => sum + Number(invoice.total), 0);
  const monthName = new Intl.DateTimeFormat("en", { month: "long" }).format(new Date(Number(selectedYear), Number(selectedMonth) - 1, 1));
  const periodLabel = revenuePeriod === "month" ? `${monthName} ${selectedYear}` : revenuePeriod === "year" ? selectedYear : "All time";
  const jobStatuses: JobSummary["status"][] = ["DRAFT", "OPEN", "READY_TO_INVOICE", "COMPLETED", "CANCELLED"];
  const jobsByStatus = jobStatuses.map((status) => ({
    status,
    count: jobs.filter((job) => job.status === status).length,
  }));
  const maxJobsByStatus = Math.max(1, ...jobsByStatus.map((item) => item.count));
  const trendStart = revenuePeriod === "all"
    ? new Date(now.getFullYear(), now.getMonth() - 11, 1)
    : new Date(Number(selectedYear), 0, 1);
  const monthlyTrend = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(trendStart.getFullYear(), trendStart.getMonth() + index, 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    const monthIssued = issuedInvoices
      .filter((invoice) => issuedDate(invoice).slice(0, 7) === key)
      .reduce((sum, invoice) => sum + Number(invoice.total), 0);
    const monthRevenue = paidInvoices
      .filter((invoice) => revenueDate(invoice)?.slice(0, 7) === key)
      .reduce((sum, invoice) => sum + Number(invoice.subtotal), 0);
    return {
      key,
      label: new Intl.DateTimeFormat("en", { month: "short" }).format(date),
      issued: monthIssued,
      revenue: monthRevenue,
    };
  });
  const maxMonthlyValue = Math.max(1, ...monthlyTrend.flatMap((item) => [item.issued, item.revenue]));
  const invoiceStatusReport = [
    { label: "Draft", count: invoices.filter((invoice) => invoice.status === "DRAFT").length },
    { label: "Issued", count: issuedInvoices.length },
    { label: "Paid", count: paidInvoices.length },
    { label: "Unpaid", count: invoices.filter((invoice) => invoice.status === "ISSUED" && invoice.paymentStatus === "UNPAID").length },
  ];
  return (
    <>
      <div className="metrics dashboard-overview-metrics">
        <Metric
          label="Active jobs"
          value={String(
            jobs.filter((j) => !["COMPLETED", "CANCELLED"].includes(j.status))
              .length,
          )}
          note="Persisted records"
        />
        <Metric
          label="Ready to invoice"
          value={String(
            jobs.filter((j) => j.status === "READY_TO_INVOICE").length,
          )}
          note="Awaiting finance"
          good
        />
        <Metric
          label="Draft invoices"
          value={String(invoices.filter((i) => i.status === "DRAFT").length)}
          note="Not yet issued"
        />
        <Metric
          label="Completed jobs"
          value={String(jobs.filter((job) => job.status === "COMPLETED").length)}
          note="Finished shipments"
        />
      </div>
      {canViewFinancials && (
        <section className="panel dashboard-finance-panel">
          <div className="panel-head dashboard-finance-head">
            <div>
              <h2>Revenue and invoicing</h2>
              <p>{periodLabel} · AED · collected revenue excludes VAT</p>
            </div>
            <div className="dashboard-period-controls">
            <div className="dashboard-period-switch" role="group" aria-label="Revenue reporting period">
              {(["month", "year", "all"] as const).map((period) => (
                <button
                  key={period}
                  type="button"
                  className={revenuePeriod === period ? "active" : ""}
                  aria-pressed={revenuePeriod === period}
                  onClick={() => setReportView((state) => ({ ...state, revenuePeriod: period }))}
                >
                  {period === "month" ? "Monthly" : period === "year" ? "Yearly" : "All time"}
                </button>
              ))}
            </div>
            {revenuePeriod !== "all" && <div className="dashboard-date-selectors">
              {revenuePeriod === "month" && <label>
                <span>Month</span>
                <select value={selectedMonth} onChange={(event) => setReportView((state) => ({ ...state, selectedMonth: event.target.value }))}>
                  {Array.from({ length: 12 }, (_, index) => {
                    const value = String(index + 1).padStart(2, "0");
                    const month = new Intl.DateTimeFormat("en", { month: "long" }).format(new Date(2000, index, 1));
                    return <option key={value} value={value}>{month}</option>;
                  })}
                </select>
              </label>}
              <label>
                <span>Year</span>
                <select value={selectedYear} onChange={(event) => setReportView((state) => ({ ...state, selectedYear: event.target.value }))}>
                  {reportYears.map((year) => <option key={year} value={year}>{year}</option>)}
                </select>
              </label>
            </div>}
            </div>
          </div>
          <div className="metrics dashboard-finance-metrics">
            <Metric label="Collected revenue" value={money.format(paidRevenue)} note={`${selectedPaidInvoices.length} paid invoices · before VAT`} />
            <Metric label="Issued value" value={money.format(issuedValue)} note={`${selectedIssuedInvoices.length} issued invoices · including VAT`} />
          </div>
          <div className="dashboard-trend" aria-label={`Monthly collected revenue and issued invoice value${revenuePeriod === "all" ? " for the past 12 months" : ` for ${selectedYear}`}`}>
            <div className="dashboard-trend-heading">
              <b>Monthly trend</b>
              <span>{revenuePeriod === "all" ? "Past 12 months" : selectedYear}</span>
            </div>
            <div className="dashboard-trend-legend"><span className="revenue-key">Collected revenue</span><span className="issued-key">Issued value</span></div>
            <div className="dashboard-trend-list">
              {monthlyTrend.map((item) => (
                <div className="dashboard-trend-row" key={item.key}>
                  <span>{item.label}</span>
                  <div className="dashboard-bar-pair">
                    <i className="revenue-bar" style={{ width: `${(item.revenue / maxMonthlyValue) * 100}%` }} title={`Revenue: ${money.format(item.revenue)}`} />
                    <i className="issued-bar" style={{ width: `${(item.issued / maxMonthlyValue) * 100}%` }} title={`Issued: ${money.format(item.issued)}`} />
                  </div>
                  <small aria-label={`Collected revenue ${money.format(item.revenue)}; issued value ${money.format(item.issued)}`}>
                    {money.format(item.revenue)} · {money.format(item.issued)}
                  </small>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}
      <div className="dashboard-reports">
        <Panel title="Job pipeline" sub={`${jobs.length} jobs by current status`}>
          <div className="dashboard-status-list">
            {jobsByStatus.map(({ status, count }) => (
              <div className="dashboard-status-row" key={status}>
                <span>{label(status)}</span>
                <div><i style={{ width: `${(count / maxJobsByStatus) * 100}%` }} /></div>
                <b>{count}</b>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="Invoice activity" sub={`${invoices.length} invoices in your visible records`}>
          <div className="dashboard-invoice-stats">
            {invoiceStatusReport.map((item) => (
              <button key={item.label} onClick={() => onNavigate("Invoices")}>
                <b>{item.count}</b><span>{item.label}</span>
              </button>
            ))}
          </div>
        </Panel>
      </div>
      <Panel
        title="Recent jobs"
        sub="Latest company activity"
        action="View all"
        onAction={() => onNavigate("Jobs")}
      >
        <JobTable jobs={jobs.slice(0, 6)} onOpen={onJob} />
      </Panel>
    </>
  );
}
function Customers({
  viewStateKey,
  customers,
  selectedId,
  onOpen,
  canEdit,
  onEdit,
  onDelete,
}: {
  viewStateKey: string;
  customers: Customer[];
  selectedId: string | null;
  onOpen(id: string): void;
  canEdit: boolean;
  onEdit(c: Customer): void;
  onDelete?(c: Customer): void;
}) {
  const [pagination, setPagination] = usePersistedViewState(viewStateKey, { page: 1, pageSize: 10 });
  const visibleCustomers = customers.slice((pagination.page - 1) * pagination.pageSize, pagination.page * pagination.pageSize);
  useEffect(() => {
    const lastPage = Math.max(1, Math.ceil(customers.length / pagination.pageSize));
    if (pagination.page > lastPage) setPagination((state) => ({ ...state, page: lastPage }));
  }, [customers.length, pagination.page, pagination.pageSize, setPagination]);
  return (
    <>
    <div className={`customer-layout${selectedId ? " customer-detail-layout mobile-customer-detail" : " mobile-customer-list"}`}>
    <Panel
      title="Customer master"
      sub={`${customers.length} persisted billing profiles`}
    >
      <ListPagination page={pagination.page} pageSize={pagination.pageSize} total={customers.length} onPage={(page) => setPagination((state) => ({ ...state, page }))} onPageSize={(pageSize) => setPagination((state) => ({ ...state, pageSize, page: 1 }))} />
      <div className="table customers">
        <div className="thead">
          <span>Customer / ID</span>
          <span>TRN / VAT</span>
          <span>Currency</span>
          <span>Terms</span>
          <span>Status</span>
        </div>
        {visibleCustomers.map((c) => (
          <button
            className="trow row-button"
            key={c.id}
            onClick={() => onOpen(c.id)}
          >
            <div>
              <b>{c.name}</b>
              <small>{c.code}</small>
            </div>
            <span>{c.trn || c.vatNumber ? [c.trn, c.vatNumber].filter(Boolean).join(" / ") : "Tax details not provided"}</span>
            <span>{c.defaultCurrency}</span>
            <span>{c.paymentTermsDays} days</span>
            <Tag text={c.active ? "ACTIVE" : "INACTIVE"} />
          </button>
        ))}
      </div>
    </Panel>
    {selectedId && (() => {
      const customer = customers.find((item) => item.id === selectedId);
      if (!customer) return <Panel title="Customer not found" sub="Unavailable record"><p className="empty-panel">This customer is unavailable. Return to the customer list and choose another record.</p></Panel>;
      return <Panel title={customer.name} sub={`${customer.code} · ${customer.active ? "Active" : "Inactive"}`} action={canEdit ? "Edit customer" : undefined} onAction={() => onEdit(customer)}>
        <div className="detail-grid"><Detail label="TRN" value={customer.trn || "—"}/><Detail label="VAT number" value={customer.vatNumber || "—"}/><Detail label="Currency" value={customer.defaultCurrency}/><Detail label="Payment terms" value={`${customer.paymentTermsDays} days`}/><Detail label="Email" value={customer.email || "—"}/><Detail label="Phone" value={customer.phone || "—"}/></div>
        <Detail label="Billing address" value={customer.billingAddress || "Not provided"}/>
        {onDelete && <div className="form-actions"><button className="danger-link" type="button" onClick={() => onDelete(customer)}>Delete customer</button></div>}
      </Panel>;
    })()}
    </div>
    </>
  );
}

function useScrollToLoadMore(hasMore: boolean, loadMore: () => void) {
  const targetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = targetRef.current;
    if (!target || !hasMore || typeof IntersectionObserver === "undefined") return;
    const panel = target.closest(".panel");
    const root = panel && panel.scrollHeight > panel.clientHeight ? panel : null;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore();
    }, { root, rootMargin: "0px 0px 240px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loadMore]);
  return targetRef;
}

function Jobs(props: {
  viewStateKey: string;
  jobs: JobSummary[];
  selected: JobDetail | null;
  canEdit: boolean;
  onDelete(): void;
  canBill: boolean;
  canInvoice: boolean;
  onOpen(id: string): void;
  onEdit(): void;
  onContainer(): void;
  onRemoveContainer(id: string): void;
  onCharge(s: AssignedService, c?: Charge): void;
  onRemoveCharge(id: string): void;
  onInvoice(): void;
  onOpenInvoice(id: string): void;
  detailOnly: boolean;
}) {
  const { jobs, selected } = props;
  const [filters, setFilters, loaded] = usePersistedViewState(props.viewStateKey, {
    billing: "all", search: "",
  });
  const [limit, setLimit] = useState(20);
  const query = filters.search.trim().toLowerCase();
  const matches = jobs.filter((job) => {
    if (filters.billing === "issued" && !job.fullyInvoiced) return false;
    if (filters.billing === "pending" && job.fullyInvoiced) return false;
    return !query || [job.jobNumber, job.customerName, route(job)].some((value) =>
      value.toLowerCase().includes(query),
    );
  });
  const visibleJobs = matches.slice(0, limit);
  const loadMoreJobs = useCallback(() => setLimit(limit + 20), [limit]);
  const hasMoreJobs = visibleJobs.length < matches.length;
  const loadMoreTarget = useScrollToLoadMore(loaded && !props.detailOnly && hasMoreJobs, loadMoreJobs);
  return (
    <div className={`${props.detailOnly ? "job-layout record-page" : "job-layout"}${props.selected && !props.detailOnly ? " mobile-job-detail" : !props.detailOnly ? " mobile-job-list" : ""}`}>
      {!props.detailOnly && <Panel title="Jobs" sub={`${visibleJobs.length} shown · ${matches.length} matching jobs`}>
        <div className="job-history-controls">
          <div className="dashboard-period-switch" role="group" aria-label="Job billing">
            {([["all", "All jobs"], ["pending", "To invoice"], ["issued", "Fully invoiced"]] as const).map(([key, title]) => (
              <button key={key} type="button" aria-pressed={filters.billing === key}
                className={filters.billing === key ? "active" : ""}
                onClick={() => {
                  setFilters((state) => ({ ...state, billing: key }));
                  setLimit(20);
                }}>
                {title}
              </button>
            ))}
          </div>
          <input type="search" aria-label="Search jobs" placeholder="Job number, customer or port"
            value={filters.search}
            onChange={(event) => {
              const search = event.target.value;
              setFilters((state) => ({ ...state, search }));
              setLimit(20);
            }} />
        </div>
        <div className="job-list">
          {!matches.length && <p className="empty-inline">No jobs match this view.</p>}
          {visibleJobs.map((job) => (
            <button
              className={selected?.id === job.id ? "job selected" : "job"}
              key={job.id}
              onClick={() => props.onOpen(job.id)}
            >
              <b>{job.jobNumber}</b>
              <span>{job.customerName}</span>
              <small>{route(job)}</small>
              {blLabels(job) && <small>{blLabels(job)}</small>}
              <Tag text={job.fullyInvoiced ? "FULLY INVOICED" : label(job.status)} />
            </button>
          ))}
          {matches.length > 0 && <div ref={loadMoreTarget} className="list-load-more" aria-live="polite">
            {hasMoreJobs
              ? <button type="button" className="link-button" onClick={loadMoreJobs}>Load more jobs</button>
              : query || filters.billing !== "all" ? "All matching jobs loaded" : "All jobs loaded"}
          </div>}
        </div>
      </Panel>}
      {selected ? (
        <Panel
          title={selected.jobNumber}
          sub={`${selected.customerName} · ${selected.transportMode}`}
          action={props.canEdit ? "Edit job" : undefined}
          onAction={props.onEdit}
          secondaryAction={props.canEdit && !selected.fullyInvoiced ? "Delete job" : undefined}
          onSecondaryAction={props.onDelete}
        >
          <div className="route-summary">
            <small>Shipment route</small>
            <strong>{route(selected)}</strong>
            <span>
              {selected.transshipmentPortName
                ? `Via ${selected.transshipmentPortName}`
                : "Direct shipment"}
            </span>
          </div>
          <div className="detail-grid shipment-details">
            <Detail label="Status" value={label(selected.status)} />
            <Detail
              label="Equipment"
              value={`${selected.plannedContainerCount} × ${selected.plannedContainerType}`}
            />
            <Detail
              label="Vessel / voyage"
              value={
                [selected.vessel, selected.voyage]
                  .filter(Boolean)
                  .join(" · ") || "Not captured"
              }
            />
            <Detail
              label="Sailed date"
              value={selected.sailedDate || "Not captured"}
            />
            <Detail
              label="Origin / delivery"
              value={
                [selected.originPort, selected.placeOfDelivery]
                  .filter(Boolean)
                  .join(" → ") || "Not captured"
              }
            />
            <Detail
              label="Shipper / consignee"
              value={
                [selected.shipper, selected.consignee]
                  .filter(Boolean)
                  .join(" → ") || "Not captured"
              }
            />
            <Detail
              label="Notify name"
              value={selected.notifyName || "Not captured"}
            />
            <Detail
              label="Customer ref"
              value={selected.customerReference || "Not captured"}
            />
            <Detail label="Bill of lading" value={blLabels(selected) || "Not captured"} />
            <Detail
              label="Commodity"
              value={selected.commodity || "Not captured"}
            />
            <Detail
              label="Packages"
              value={
                selected.packageCount === null
                  ? "Not captured"
                  : `${selected.packageCount} PKGS`
              }
            />
            <Detail
              label="Weight / volume"
              value={
                [
                  selected.weightKg === null ? null : metricTonnes(selected.weightKg),
                  selected.volumeCbm === null
                    ? null
                    : `${selected.volumeCbm} CBM`,
                ]
                  .filter(Boolean)
                  .join(" · ") || "Not captured"
              }
            />
            <Detail
              label="Chargeable weight"
              value={
                selected.chargeableWeightKg === null
                  ? "Not captured"
                  : metricTonnes(selected.chargeableWeightKg)
              }
            />
            <Detail
              label="Customs doc ref"
              value={selected.customsDocReference || "Not captured"}
            />
            <Detail
              label="Terms of shipment"
              value={selected.shipmentTerms || "Not captured"}
            />
            <Detail
              label="Sales person"
              value={selected.salesPerson || "Not captured"}
            />
          </div>
          <div className="section-heading">
            <div>
              <h3>Services and charges</h3>
              <p>Each selected service has one job-specific charge.</p>
            </div>
            <span>
              {selected.services.length} service
              {selected.services.length === 1 ? "" : "s"}
            </span>
          </div>
          <div className="service-groups">
            {selected.services.map((service) => {
              const charge = selected.charges.find(
                (item) => item.serviceId === service.id,
              );
              return (
                <article
                  className={`service-group ${charge ? "priced" : "pending"}`}
                  key={service.id}
                >
                  <div className="service-identity">
                    <i>{service.code.slice(0, 3)}</i>
                    <div>
                      <b>{service.name}</b>
                      <span>
                        {charge
                          ? `${charge.description} · ${charge.quantity} ${charge.uom} × ${formatChargeRate(charge.currency, charge.unitRate)}${charge.currency === "USD" ? ` · 1 USD = ${charge.exchangeRate} AED` : ""}`
                          : `Add the agreed ${service.defaultUom} charge for this job`}
                      </span>
                    </div>
                  </div>
                  <div className="service-total">
                    <small>
                      {charge?.invoiceStatus === "ISSUED"
                        ? "Issued · locked"
                        : charge?.invoiceStatus === "DRAFT"
                          ? "Draft invoice · editable"
                          : charge
                            ? `VAT ${charge.taxRate}%`
                            : "Charge pending"}
                    </small>
                    <strong>
                      {charge ? money.format(Number(charge.totalAmount)) : "—"}
                    </strong>
                  </div>
                  {charge?.invoiceStatus === "ISSUED" && charge.invoiceId ? (
                    <button
                      className="soft compact"
                      onClick={() => props.onOpenInvoice(charge.invoiceId!)}
                    >
                      View invoice
                    </button>
                  ) : props.canBill ? (
                    <div className="service-actions">
                      <button
                        className={charge ? "soft compact" : "button compact"}
                        onClick={() => props.onCharge(service, charge)}
                      >
                        {charge ? "Edit charge" : "Add charge"}
                      </button>
                      {charge?.invoiceStatus === "DRAFT" &&
                        charge.invoiceId && (
                          <button
                            className="soft compact"
                            onClick={() =>
                              props.onOpenInvoice(charge.invoiceId!)
                            }
                          >
                            View draft
                          </button>
                        )}
                      {charge && !charge.invoiceId && (
                        <button
                          className="danger-link"
                          onClick={() => props.onRemoveCharge(charge.id)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
          <div className="billing-summary">
            <span>
              <b>{selected.charges.filter((c) => !c.invoiceId).length}</b>{" "}
              unbilled charge
              {selected.charges.filter((c) => !c.invoiceId).length === 1
                ? ""
                : "s"}
            </span>
            {props.canInvoice && selected.charges.some((c) => !c.invoiceId) && (
              <button className="button" onClick={props.onInvoice}>
                Create invoice
              </button>
            )}
          </div>
          <div className="container-head">
            <h3>
              Containers ({selected.containers.length}/
              {selected.plannedContainerCount})
            </h3>
            {props.canEdit && (
              <button className="link-button" onClick={props.onContainer}>
                + Add container
              </button>
            )}
          </div>
          <div className="record-list">
            {selected.containers.length ? (
              selected.containers.map((c) => (
                <div key={c.id}>
                  <span>
                    <b>{c.containerNumber}</b> · {c.size}
                    {c.containerType}
                    {c.sealNumber && ` · Seal ${c.sealNumber}`}
                  </span>
                  {props.canEdit && (
                    <button
                      className="danger-link"
                      onClick={() => props.onRemoveContainer(c.id)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))
            ) : (
              <p className="empty-inline">No actual containers captured.</p>
            )}
          </div>
        </Panel>
      ) : (
        <Panel title="Select a job" sub="Choose a record to view details">
          <p className="empty-panel">
            Services, charges, containers and invoice allocations will appear
            here.
          </p>
        </Panel>
      )}
    </div>
  );
}

function Invoices({
  viewStateKey,
  invoices,
  onLoadMore,
  bills,
  selected,
  canIssue,
  canCreateSimilar,
  canManageVendorInvoices,
  relatedVendorBills,
  onOpen,
  onCreateSimilar,
  onAddVendorInvoice,
  onOpenVendorBill,
  onEdit,
  onMarkPaid,
  onIssue,
  detailOnly,
}: {
  viewStateKey: string;
  invoices: Invoice[];
  onLoadMore(offset: number, vendorInvoice: "all" | "linked" | "missing"): Promise<RecordPage<Invoice>>;
  bills: VendorBill[];
  selected: Invoice | null;
  canIssue: boolean;
  canCreateSimilar: boolean;
  canManageVendorInvoices: boolean;
  relatedVendorBills: VendorBill[];
  onOpen(id: string): void;
  onCreateSimilar(): void;
  onAddVendorInvoice(): void;
  onOpenVendorBill(id: string): void;
  onEdit(): void;
  onMarkPaid(paymentDate: string): Promise<boolean>;
  onIssue(): void;
  detailOnly: boolean;
}) {
  const [filters, setFilters, filtersLoaded] = usePersistedViewState<InvoiceFilters>(viewStateKey, emptyInvoiceFilters);
  const [additionalInvoices, setAdditionalInvoices] = useState<Invoice[]>([]);
  const [loadedInvoiceCount, setLoadedInvoiceCount] = useState(Math.min(20, invoices.length));
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState("");
  const [invoiceTotal, setInvoiceTotal] = useState(invoices.length);
  const invoicePageRequestLock = useRef(false);
  const invoicePageRequestSequence = useRef(0);
  const initializedVendorInvoiceFilter = useRef<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false);
  const [paymentDate, setPaymentDate] = useState("");
  const [savingPayment, setSavingPayment] = useState(false);
  const [wideLayout, setWideLayout] = useState(false);
  const autoSelectedFirst = useRef(false);
  const initialInvoices = filters.vendorInvoiceStatus ? [] : invoices.slice(0, 20);
  const initialInvoiceIds = new Set(initialInvoices.map((invoice) => invoice.id));
  const loadedInvoices = [...initialInvoices, ...additionalInvoices.filter((invoice) => !initialInvoiceIds.has(invoice.id))];
  const filteredInvoices = filterInvoices(loadedInvoices, filters);
  useEffect(() => {
    if (!filters.vendorInvoiceStatus && invoices.length) setInvoiceTotal((total) => Math.max(total, invoices.length));
  }, [invoices.length, filters.vendorInvoiceStatus]);
  const activeFilterCount = Object.values(filters).filter(Boolean).length;
  const customers = [...new Set(loadedInvoices.map((invoice) => invoice.customerName))].sort();
  const loadingPorts = [...new Set(loadedInvoices.map((invoice) => invoice.polName))].sort();
  const dischargePorts = [...new Set(loadedInvoices.map((invoice) => invoice.podName))].sort();
  const updateFilter = <K extends keyof InvoiceFilters>(key: K, value: InvoiceFilters[K]) => {
    setFilters((current) => ({ ...current, [key]: value }));
  };

  const loadNextInvoicePage = useCallback(async (reset = false) => {
    if (!reset && (invoicePageRequestLock.current || loadingMore || (loadedInvoiceCount >= invoiceTotal && loadedInvoiceCount > 0))) return;
    const requestSequence = ++invoicePageRequestSequence.current;
    invoicePageRequestLock.current = true;
    setLoadingMore(true);
    setLoadMoreError("");
    try {
      const offset = reset ? 0 : loadedInvoiceCount;
      const nextPage = await onLoadMore(offset, filters.vendorInvoiceStatus || "all");
      if (requestSequence !== invoicePageRequestSequence.current) return;
      setAdditionalInvoices((current) => {
        if (reset) return nextPage.items;
        const existing = new Set([...invoices.slice(0, 20), ...current].map((invoice) => invoice.id));
        return [...current, ...nextPage.items.filter((invoice) => !existing.has(invoice.id))];
      });
      setLoadedInvoiceCount(Math.min(nextPage.total, offset + nextPage.items.length));
      setInvoiceTotal(nextPage.total);
    } catch {
      if (requestSequence === invoicePageRequestSequence.current) setLoadMoreError("Could not load more invoices. Try again.");
    } finally {
      if (requestSequence === invoicePageRequestSequence.current) {
        invoicePageRequestLock.current = false;
        setLoadingMore(false);
      }
    }
  }, [filters.vendorInvoiceStatus, loadingMore, loadedInvoiceCount, invoiceTotal, onLoadMore, invoices]);

  useEffect(() => {
    if (!filtersLoaded || initializedVendorInvoiceFilter.current === filters.vendorInvoiceStatus) return;
    initializedVendorInvoiceFilter.current = filters.vendorInvoiceStatus;
    setAdditionalInvoices([]);
    setLoadedInvoiceCount(0);
    setInvoiceTotal(0);
    if (!filters.vendorInvoiceStatus && invoices.length) {
      setLoadedInvoiceCount(Math.min(20, invoices.length));
      setInvoiceTotal(invoices.length);
      return;
    }
    void loadNextInvoicePage(true);
  }, [filtersLoaded, filters.vendorInvoiceStatus, invoices.length, loadNextInvoicePage]);

  const loadMoreInvoices = useCallback(() => void loadNextInvoicePage(), [loadNextInvoicePage]);
  const loadMoreTarget = useScrollToLoadMore(loadedInvoiceCount < invoiceTotal, loadMoreInvoices);

  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 760px)");
    const syncFilterVisibility = () => setFiltersOpen(!mobile.matches);
    syncFilterVisibility();
    mobile.addEventListener("change", syncFilterVisibility);
    return () => mobile.removeEventListener("change", syncFilterVisibility);
  }, []);

  useEffect(() => {
    const wide = window.matchMedia("(min-width: 761px)");
    const syncLayout = () => setWideLayout(wide.matches);
    syncLayout();
    wide.addEventListener("change", syncLayout);
    return () => wide.removeEventListener("change", syncLayout);
  }, []);

  useEffect(() => {
    if (selected) {
      autoSelectedFirst.current = false;
      return;
    }
    if (!filtersLoaded || !wideLayout || detailOnly || autoSelectedFirst.current) return;
    const firstInvoice = filteredInvoices[0];
    if (!firstInvoice) return;
    autoSelectedFirst.current = true;
    onOpen(firstInvoice.id);
  }, [filtersLoaded, wideLayout, detailOnly, selected, filteredInvoices, onOpen]);

  return (
    <div className={`${detailOnly ? "invoice-layout record-page" : "invoice-layout"}${selected && !detailOnly ? " mobile-invoice-detail" : !detailOnly ? " mobile-invoice-list" : ""}`}>
      {!detailOnly && <Panel
        title="Invoices"
        sub={`${filteredInvoices.length} shown · ${loadedInvoiceCount} of ${invoiceTotal} loaded`}
      >
        <div className="invoice-filter-toolbar">
          <div>
            <b>Invoice filters</b>
            <span>{activeFilterCount ? `${activeFilterCount} active` : "Narrow the list by date, customer, or status"}</span>
          </div>
          <button
            className="soft compact"
            type="button"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            {filtersOpen ? "Hide filters" : "Show filters"}
            {activeFilterCount > 0 && <span className="filter-count">{activeFilterCount}</span>}
          </button>
        </div>
        {filtersOpen && <div className="invoice-filters">
          <div className="invoice-filter-heading">
            <b>Filter invoices</b>
            {hasInvoiceFilters(filters) && (
              <button type="button" onClick={() => setFilters(emptyInvoiceFilters)}>
                Clear all
              </button>
            )}
          </div>
          <div className="invoice-filter-grid">
            <label>
              <span>From date</span>
              <input
                type="date"
                value={filters.dateFrom}
                max={filters.dateTo || undefined}
                onChange={(event) => updateFilter("dateFrom", event.target.value)}
              />
            </label>
            <label>
              <span>To date</span>
              <input
                type="date"
                value={filters.dateTo}
                min={filters.dateFrom || undefined}
                onChange={(event) => updateFilter("dateTo", event.target.value)}
              />
            </label>
            <label className="filter-wide">
              <span>Customer</span>
              <select
                value={filters.customer}
                onChange={(event) => updateFilter("customer", event.target.value)}
              >
                <option value="">All customers</option>
                {customers.map((customer) => (
                  <option key={customer} value={customer}>{customer}</option>
                ))}
              </select>
            </label>
            <label>
              <span>Invoice number</span>
              <input
                value={filters.invoiceNumber}
                onChange={(event) => updateFilter("invoiceNumber", event.target.value)}
                placeholder="INV/TSW/..."
              />
            </label>
            <label>
              <span>B/L number</span>
              <input
                value={filters.blNumber}
                onChange={(event) => updateFilter("blNumber", event.target.value)}
                placeholder="HBL or MBL"
              />
            </label>
            <label>
              <span>Payment</span>
              <select
                value={filters.paymentStatus}
                onChange={(event) => updateFilter("paymentStatus", event.target.value as InvoiceFilters["paymentStatus"])}
              >
                <option value="">Paid & unpaid</option>
                <option value="PAID">Paid</option>
                <option value="UNPAID">Unpaid</option>
              </select>
            </label>
            <label>
              <span>Invoice status</span>
              <select
                value={filters.invoiceStatus}
                onChange={(event) => updateFilter("invoiceStatus", event.target.value as InvoiceFilters["invoiceStatus"])}
              >
                <option value="">Draft & issued</option>
                <option value="DRAFT">Draft</option>
                <option value="ISSUED">Issued</option>
              </select>
            </label>
            <label>
              <span>Vendor invoice</span>
              <select
                value={filters.vendorInvoiceStatus}
                onChange={(event) => updateFilter("vendorInvoiceStatus", event.target.value as InvoiceFilters["vendorInvoiceStatus"])}
              >
                <option value="">All invoices</option>
                <option value="linked">Has vendor invoice</option>
                <option value="missing">Missing vendor invoice</option>
              </select>
            </label>
            <label>
              <span>POL</span>
              <select value={filters.pol} onChange={(event) => updateFilter("pol", event.target.value)}>
                <option value="">All loading ports</option>
                {loadingPorts.map((port) => <option key={port} value={port}>{port}</option>)}
              </select>
            </label>
            <label>
              <span>POD</span>
              <select value={filters.pod} onChange={(event) => updateFilter("pod", event.target.value)}>
                <option value="">All discharge ports</option>
                {dischargePorts.map((port) => <option key={port} value={port}>{port}</option>)}
              </select>
            </label>
          </div>
        </div>}
        <div className="invoice-results-heading" aria-live="polite">
          <div>
            <b>Matching invoices</b>
            <span>{filteredInvoices.length} shown · {loadedInvoiceCount} of {invoiceTotal} loaded</span>
          </div>
          <span className="invoice-results-count">{filteredInvoices.length}</span>
        </div>
        <div className="invoice-list">
          {filteredInvoices.map((i) => {
            const relatedBills = bills.filter((bill) => invoiceVendorBillRelation(i, bill));
            return <button
              className={selected?.id === i.id ? "invoice customer-invoice-card selected" : "invoice customer-invoice-card"}
              key={i.id}
              onClick={() => onOpen(i.id)}
            >
              <b>{i.invoiceNumber || i.draftReference}</b>
              <span>{i.customerName}</span>
              {blLabels(i) && <small>{blLabels(i)}</small>}
              {i.vessel && <small>Vessel: {i.vessel}</small>}
              {relatedBills.length > 0 && <small>{relatedBills.map((bill) => {
                const relation = invoiceVendorBillRelation(i, bill);
                const label = relation === "linked" ? "Vendor invoice" : relation === "bill-of-lading" ? "Vendor invoice · B/L match" : relation === "other-invoice" ? `Vendor invoice · linked to ${bill.customerInvoiceNumber || "another invoice"}` : "Vendor invoice · same job";
                return `${label}: ${bill.vendorInvoiceNumber}`;
              }).join(" · ")}</small>}
              <span className="invoice-card-payment">
                <Tag text={i.paymentStatus === "PAID" ? "PAID" : i.status} />
                <strong>{money.format(Number(i.total))}</strong>
                {i.paymentDate && <small>Paid: {printDate(i.paymentDate)}</small>}
              </span>
            </button>;
          })}
          {!filteredInvoices.length && (
            <p className="empty-inline">{loadingMore && loadedInvoiceCount === 0 ? "Loading invoices…" : filters.vendorInvoiceStatus && invoiceTotal === 0 ? "No invoices match this vendor invoice filter." : "No loaded invoices match these filters yet."}</p>
          )}
          <div ref={loadMoreTarget} className="list-load-more" aria-live="polite">{loadingMore ? "Loading more invoices…" : loadMoreError ? <button className="link-button" type="button" onClick={() => void loadNextInvoicePage()}>{loadMoreError}</button> : loadedInvoiceCount < invoiceTotal ? "Scroll to load more invoices" : "All invoices loaded"}</div>
        </div>
      </Panel>}
      {selected ? (
        <section className="panel invoice-document">
          <div className="panel-head">
            <div>
              <h2>{selected.invoiceNumber || selected.draftReference}</h2>
              <p>Job {selected.jobNumber}</p>
            </div>
            <div className="status-tags">
              <Tag text={selected.status} />
              <Tag text={selected.paymentStatus} />
            </div>
          </div>
          <div className="detail-grid">
            <Detail label="Bill to" value={selected.customerName} />
            <Detail label="Customer TRN" value={selected.customerTrn || "—"} />
            <Detail label="Customer VAT" value={selected.customerVatNumber || "—"} />
            <Detail label="Billing address" value={selected.customerAddress || "—"} />
            <Detail label="Payment status" value={selected.paymentStatus} />
            <Detail
              label="Payment date"
              value={selected.paymentDate ? printDate(selected.paymentDate) : "—"}
            />
            <Detail
              label="Route"
              value={[
                selected.polName,
                selected.transshipmentPortName,
                selected.podName,
              ]
                .filter(Boolean)
                .join(" → ")}
            />
            <Detail
              label="Equipment"
              value={`${selected.plannedContainerCount} × ${selected.plannedContainerType}`}
            />
            <Detail label="Vessel" value={selected.vessel || "—"} />
            <Detail label="Voyage" value={selected.voyage || "—"} />
            <Detail
              label="BL number"
              value={
                [
                  selected.hbl ? `HBL: ${selected.hbl}` : null,
                  selected.mbl ? `MBL: ${selected.mbl}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "—"
              }
            />
          </div>
          <table className="charge-table">
            <thead>
              <tr>
                <th>Description</th>
                <th>Qty</th>
                <th>Rate / FX</th>
                <th>VAT</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {selected.lines.map((line) => (
                <tr key={line.id}>
                  <td>
                    {line.serviceName}
                    <small>{line.description}</small>
                  </td>
                  <td>
                    {line.quantity} {line.uom}
                  </td>
                  <td>
                    {formatChargeRate(line.currency, line.unitRate)}
                    <small>
                      {line.currency === "AED"
                        ? "1 AED = 1 AED"
                        : `1 ${line.currency} = ${line.exchangeRate} AED`}
                    </small>
                  </td>
                  <td>{money.format(Number(line.vatAmount))}</td>
                  <td>{money.format(Number(line.totalAmount))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="totals">
            <span>
              Subtotal <b>{money.format(Number(selected.subtotal))}</b>
            </span>
            <span>
              VAT <b>{money.format(Number(selected.vatAmount))}</b>
            </span>
            <strong>
              Total <b>{money.format(Number(selected.total))}</b>
            </strong>
          </div>
          <div className="form-actions">
            {canManageVendorInvoices && (
              <>
                {relatedVendorBills.length ? relatedVendorBills.map((bill) => {
                  return (
                  <button className="soft" type="button" key={bill.id} onClick={() => onOpenVendorBill(bill.id)}>
                    View vendor invoice
                  </button>
                  );
                }) : <button className="soft" type="button" onClick={onAddVendorInvoice}>
                  + Vendor invoice
                </button>}
              </>
            )}
            {canIssue && selected.status === "ISSUED" && selected.paymentStatus === "UNPAID" && (
              <button
                className="button"
                type="button"
                onClick={() => {
                  setPaymentDate(new Date().toISOString().slice(0, 10));
                  setPaymentDialogOpen(true);
                }}
              >
                Mark as paid
              </button>
            )}
            {canCreateSimilar && (
              <button className="soft" onClick={onCreateSimilar}>
                Create similar job
              </button>
            )}
            {canIssue && (
              <button className="soft" onClick={onEdit}>
                Edit invoice
              </button>
            )}
            <button
              className="soft"
              onClick={() => printInvoice(invoicePrintTitle(selected))}
            >
              Preview invoice
            </button>
            {canIssue && selected.status === "DRAFT" && (
              <button className="button" onClick={onIssue}>
                Issue invoice
              </button>
            )}
          </div>
          <PersistedPrint invoice={selected} />
          {paymentDialogOpen && (
            <Modal
              title="Mark invoice as paid"
              className="payment-modal"
              close={() => !savingPayment && setPaymentDialogOpen(false)}
            >
              <div className="payment-dialog-content">
                <p className="form-help">
                  Record the payment date for {selected.invoiceNumber || selected.draftReference}.
                </p>
                <Field label="Payment date">
                  <input
                    type="date"
                    required
                    value={paymentDate}
                    onChange={(event) => setPaymentDate(event.target.value)}
                  />
                </Field>
                <div className="form-actions">
                  <button
                    className="soft"
                    type="button"
                    disabled={savingPayment}
                    onClick={() => setPaymentDialogOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={!paymentDate || savingPayment}
                    onClick={async () => {
                      setSavingPayment(true);
                      try {
                        const success = await onMarkPaid(paymentDate);
                        if (success) setPaymentDialogOpen(false);
                      } finally {
                        setSavingPayment(false);
                      }
                    }}
                  >
                    {savingPayment ? "Updating…" : "Confirm payment"}
                  </button>
                </div>
              </div>
            </Modal>
          )}
        </section>
      ) : (
        <Panel title="Select an invoice" sub="View a draft or issued invoice">
          <p className="empty-panel">
            Draft and issued invoices can be reviewed and revised by Finance.
          </p>
        </Panel>
      )}
    </div>
  );
}

function Costs({ session, canViewReports, viewStateKey, bills, onLoadMore, invoices, vendors, agents, selected, routeId, canEdit, onOpen, onEdit, onDelete, onVendor, onDeleteVendor, onOpenInvoice, onOpenDocument, detailOnly }: { session: Session; canViewReports: boolean; viewStateKey: string; bills: VendorBill[]; onLoadMore(offset: number): Promise<RecordPage<VendorBill>>; invoices: Invoice[]; vendors: Vendor[]; agents: Agent[]; selected: VendorBill | null; routeId: string | null; canEdit: boolean; onOpen(id: string): void; onEdit(): void; onDelete(): void; onVendor(vendor: Vendor): void; onDeleteVendor?(vendor: Vendor): void; onOpenInvoice(id: string): void; onOpenDocument(path: string): void; detailOnly: boolean }) {
  const currentYear = String(new Date().getFullYear());
  const [viewState, setViewState, viewStateLoaded] = usePersistedViewState(viewStateKey, {
    listView: "invoices" as "invoices" | "vendors" | "reports",
    vendorSearch: "", billSearch: "", billVendorFilter: "", billStatusFilter: "ALL",
    paymentDateFrom: "", paymentDateTo: "", billPage: 1, vendorPage: 1, pageSize: 10,
    profitPeriod: "month" as "month" | "year" | "all", profitMonth: String(new Date().getMonth() + 1).padStart(2, "0"), profitYear: currentYear, profitAgent: "",
  });
  const { listView: storedListView, vendorSearch, billSearch, billVendorFilter, billStatusFilter, paymentDateFrom, paymentDateTo, vendorPage, pageSize, profitPeriod, profitMonth, profitYear, profitAgent } = viewState;
  const listView = !canViewReports && storedListView === "reports" ? "invoices" : storedListView;
  useEffect(() => {
    if (!canViewReports && storedListView === "reports") setViewState((state) => ({ ...state, listView: "invoices" }));
  }, [canViewReports, storedListView, setViewState]);
  const updateViewState = <K extends keyof typeof viewState>(key: K, value: (typeof viewState)[K]) =>
    setViewState((state) => ({ ...state, [key]: value, ...((key === "billSearch" || key === "billVendorFilter" || key === "billStatusFilter" || key === "paymentDateFrom" || key === "paymentDateTo") ? { billPage: 1 } : {}), ...(key === "vendorSearch" ? { vendorPage: 1 } : {}) }));
  const [wideLayout, setWideLayout] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [additionalBills, setAdditionalBills] = useState<VendorBill[]>([]);
  const [loadedBillCount, setLoadedBillCount] = useState(Math.min(20, bills.length));
  const [billTotal, setBillTotal] = useState(bills.length);
  const [loadingMoreBills, setLoadingMoreBills] = useState(false);
  const [loadMoreBillsError, setLoadMoreBillsError] = useState("");
  const [profitReport, setProfitReport] = useState<InvoiceProfitReport | null>(null);
  const [loadingProfitReport, setLoadingProfitReport] = useState(false);
  const [profitReportError, setProfitReportError] = useState("");
  const [profitReportRetry, setProfitReportRetry] = useState(0);
  const [profitInvoiceOverride, setProfitInvoiceOverride] = useState<Invoice | null>(null);
  const firstBillPageRequested = useRef(false);
  const billPageRequestLock = useRef(false);
  const billLoadMoreTarget = useRef<HTMLDivElement>(null);
  const autoSelectedFirst = useRef(false);
  const summaryFromDate = profitPeriod === "all" ? undefined : profitPeriod === "year"
    ? `${profitYear}-01-01`
    : `${profitYear}-${profitMonth}-01`;
  const summaryToDate = profitPeriod === "all" ? undefined : profitPeriod === "year"
    ? `${profitYear}-12-31`
    : new Date(Date.UTC(Number(profitYear), Number(profitMonth), 0)).toISOString().slice(0, 10);
  useEffect(() => {
    if (detailOnly || !viewStateLoaded || !canViewReports) return;
    let active = true;
    setLoadingProfitReport(true);
    setProfitReportError("");
    void api.invoiceCommissionReport(session, { fromDate: summaryFromDate, toDate: summaryToDate, agent: profitAgent || undefined, dateBasis: "payment" }).then((report) => {
      if (active) setProfitReport(report);
    }).catch(() => {
      if (active) setProfitReportError("Could not load profit totals.");
    }).finally(() => {
      if (active) setLoadingProfitReport(false);
    });
    return () => { active = false; };
  }, [session, summaryFromDate, summaryToDate, profitAgent, detailOnly, viewStateLoaded, canViewReports, profitReportRetry]);
  useEffect(() => {
    const invoiceId = selected?.customerInvoiceId;
    if (!invoiceId) return;
    let active = true;
    void api.invoice(session, invoiceId).then((invoice) => {
      if (active) setProfitInvoiceOverride(invoice);
    }).catch(() => { if (active) setProfitReportError("Could not load the linked invoice totals."); });
    return () => { active = false; };
  }, [session, selected?.id, selected?.customerInvoiceId, selected?.totalAmountAed]);
  const linkedCustomerInvoice = selected
    ? (profitInvoiceOverride?.id === selected.customerInvoiceId ? profitInvoiceOverride : invoices.find((invoice) => invoice.id === selected.customerInvoiceId))
    : null;
  const reportYears = [...new Set([
    currentYear,
    ...invoices.flatMap((invoice) => [invoice.invoiceDate, invoice.paymentDate]
      .filter((date): date is string => Boolean(date))
      .map((date) => date.slice(0, 4))),
  ])].sort((left, right) => Number(right) - Number(left));
  const profitPeriodLabel = profitPeriod === "all"
    ? "All time"
    : profitPeriod === "year"
      ? profitYear
      : `${new Intl.DateTimeFormat("en", { month: "long" }).format(new Date(Number(profitYear), Number(profitMonth) - 1, 1))} ${profitYear}`;
  const matchingVendors = vendors.filter((vendor) => `${vendor.name} ${vendor.code} ${vendor.trn || ""}`.toLowerCase().includes(vendorSearch.trim().toLowerCase()));
  const initialBills = bills.slice(0, 20);
  const initialBillIds = new Set(initialBills.map((bill) => bill.id));
  const loadedBills = [...initialBills, ...additionalBills.filter((bill) => !initialBillIds.has(bill.id))];
  const matchingBills = loadedBills.filter((bill) => {
    const linkedInvoice = invoices.find((invoice) => invoice.id === bill.customerInvoiceId);
    const searchable = [
      bill.vendorInvoiceNumber,
      bill.vendorName,
      bill.vendorCode,
      bill.jobNumber,
      bill.billDate,
      bill.dueDate,
      bill.dateOfSupply,
      bill.paymentDate,
      bill.status,
      bill.blNumber,
      bill.sourceFileName,
      bill.customerInvoiceNumber,
      bill.remarks,
      linkedInvoice?.vessel,
      linkedInvoice?.voyage,
      ...bill.lines.flatMap((line) => [line.description, line.serviceName]),
    ].filter(Boolean).join(" ").toLowerCase();
    if (billSearch.trim() && !searchable.includes(billSearch.trim().toLowerCase())) return false;
    if (billVendorFilter && bill.vendorId !== billVendorFilter) return false;
    if (billStatusFilter === "PAID" && bill.status !== "PAID") return false;
    if (billStatusFilter === "UNPAID" && bill.status === "PAID") return false;
    if (paymentDateFrom && (!bill.paymentDate || bill.paymentDate < paymentDateFrom)) return false;
    if (paymentDateTo && (!bill.paymentDate || bill.paymentDate > paymentDateTo)) return false;
    return true;
  });
  const visibleBills = matchingBills;
  const visibleVendors = matchingVendors.slice((vendorPage - 1) * pageSize, vendorPage * pageSize);
  useEffect(() => {
    const lastVendorPage = Math.max(1, Math.ceil(matchingVendors.length / pageSize));
    if (vendorPage > lastVendorPage) setViewState((state) => ({ ...state, vendorPage: Math.min(state.vendorPage, lastVendorPage) }));
  }, [matchingVendors.length, pageSize, vendorPage, setViewState]);

  useEffect(() => {
    if (bills.length) {
      setBillTotal(bills.length);
    }
  }, [bills.length]);

  const loadNextBillPage = useCallback(async () => {
    if (billPageRequestLock.current || loadingMoreBills || (loadedBillCount >= billTotal && loadedBillCount > 0)) return;
    billPageRequestLock.current = true;
    setLoadingMoreBills(true);
    setLoadMoreBillsError("");
    try {
      const nextPage = await onLoadMore(loadedBillCount);
      setAdditionalBills((current) => {
        const existing = new Set([...bills.slice(0, 20), ...current].map((bill) => bill.id));
        return [...current, ...nextPage.items.filter((bill) => !existing.has(bill.id))];
      });
      setLoadedBillCount(Math.min(nextPage.total, loadedBillCount + nextPage.items.length));
      setBillTotal(nextPage.total);
    } catch {
      setLoadMoreBillsError("Could not load more vendor invoices. Try again.");
    } finally {
      billPageRequestLock.current = false;
      setLoadingMoreBills(false);
    }
  }, [loadingMoreBills, loadedBillCount, billTotal, onLoadMore, bills]);

  useEffect(() => {
    if (!viewStateLoaded || bills.length || firstBillPageRequested.current || listView !== "invoices") return;
    firstBillPageRequested.current = true;
    void loadNextBillPage();
  }, [viewStateLoaded, bills.length, listView, loadNextBillPage]);

  useEffect(() => {
    const target = billLoadMoreTarget.current;
    if (!target || typeof IntersectionObserver === "undefined" || loadedBillCount >= billTotal || listView !== "invoices") return;
    const scrollContainer = target.closest(".panel");
    const root = scrollContainer && scrollContainer.scrollHeight > scrollContainer.clientHeight ? scrollContainer : null;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadNextBillPage();
    }, { root, rootMargin: "0px 0px 240px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [loadedBillCount, billTotal, listView, loadNextBillPage]);

  useEffect(() => {
    const wide = window.matchMedia("(min-width: 761px)");
    const syncLayout = () => setWideLayout(wide.matches);
    syncLayout();
    wide.addEventListener("change", syncLayout);
    return () => wide.removeEventListener("change", syncLayout);
  }, []);

  useEffect(() => setFiltersOpen(wideLayout), [wideLayout]);

  useEffect(() => {
    if (routeId) {
      autoSelectedFirst.current = true;
      return;
    }
    if (selected) {
      autoSelectedFirst.current = false;
      return;
    }
    if (!wideLayout || detailOnly || listView !== "invoices" || autoSelectedFirst.current) return;
    const firstBill = visibleBills[0];
    if (!firstBill) return;
    autoSelectedFirst.current = true;
    onOpen(firstBill.id);
  }, [wideLayout, detailOnly, selected, routeId, listView, visibleBills, onOpen]);

  return <div className={`cost-page${selected && !detailOnly ? " mobile-cost-detail" : !detailOnly ? " mobile-cost-list" : ""}`}>
    {!detailOnly && canViewReports && <section className="panel cost-profit-panel">
      <div className="panel-head cost-profit-heading">
        <div><h2>Profit summary</h2><p>{profitPeriodLabel}{profitAgent ? ` · ${agents.find((item) => item.id === profitAgent)?.name ?? "Selected agent"}` : " · all agents"} · paid invoices counted by payment date · invoice totals in AED</p></div>
        <div className="cost-profit-controls">
          <div className="dashboard-period-switch" role="group" aria-label="Cost reporting period">
            {(["month", "year", "all"] as const).map((period) => <button key={period} type="button" className={profitPeriod === period ? "active" : ""} aria-pressed={profitPeriod === period} onClick={() => updateViewState("profitPeriod", period)}>{period === "month" ? "Monthly" : period === "year" ? "Yearly" : "All time"}</button>)}
          </div>
          <div className="cost-profit-date-selectors">
            <label><span>Agent</span><select value={profitAgent} onChange={(event) => updateViewState("profitAgent", event.target.value)}><option value="">All agents</option>{agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}{agent.active ? "" : " · Inactive"}</option>)}</select></label>
            {profitPeriod === "month" && <label><span>Month</span><select value={profitMonth} onChange={(event) => updateViewState("profitMonth", event.target.value)}>{Array.from({ length: 12 }, (_, index) => { const value = String(index + 1).padStart(2, "0"); return <option key={value} value={value}>{new Intl.DateTimeFormat("en", { month: "long" }).format(new Date(2000, index, 1))}</option>; })}</select></label>}
            {profitPeriod !== "all" && <label><span>Year</span><select value={profitYear} onChange={(event) => updateViewState("profitYear", event.target.value)}>{reportYears.map((year) => <option key={year} value={year}>{year}</option>)}</select></label>}
          </div>
        </div>
      </div>
      <div className="metrics cost-metrics cost-profit-summary-metrics">
        <Metric label="Pure profit" value={money.format(Number(profitReport?.totals.companyPureProfitAed ?? 0))} note="Total profit minus agent commission" good={Number(profitReport?.totals.companyPureProfitAed ?? 0) >= 0} />
        <Metric label="Agent commission" value={money.format(Number(profitReport?.totals.commissionAed ?? 0))} note="Commission per container × quantity" />
        <Metric label="Total profit" value={money.format(Number(profitReport?.totals.grossProfitAed ?? 0))} note="Customer invoice total minus vendor invoice total" good={Number(profitReport?.totals.grossProfitAed ?? 0) >= 0} />
      </div>
      {profitReport && (profitReport.totals.incompleteBuyingCostInvoiceCount > 0 || profitReport.totals.incompleteCommissionInvoiceCount > 0) && <p className="cost-profit-state" role="status">Some invoices have missing vendor links or unrecorded commissions. Profit totals show known amounts only.</p>}
      {loadingProfitReport && <p className="cost-profit-state" role="status">Updating profit summary…</p>}
      {profitReportError && <div className="cost-profit-state" role="alert"><span>{profitReportError}</span><button className="link-button" type="button" onClick={() => setProfitReportRetry((retry) => retry + 1)}>Retry</button></div>}
    </section>}
    <div className={`${detailOnly ? "cost-layout record-page" : "cost-layout"}${selected && !detailOnly ? " mobile-cost-detail-layout" : !detailOnly ? " mobile-cost-list-layout" : ""}`}>
      {!detailOnly && <Panel title={listView === "invoices" ? "Vendor invoices" : listView === "vendors" ? "Vendor master" : "Costs Reports"} sub={listView === "invoices" ? `${matchingBills.length} shown · ${loadedBillCount} of ${billTotal} vendor invoices loaded` : listView === "vendors" ? `${vendors.length} shipping and service vendor${vendors.length === 1 ? "" : "s"}` : "Invoice buying cost, sales, commission, and company profit"}>
        <div className={`cost-list-switcher${canViewReports ? " has-reports" : ""}`} role="tablist" aria-label="Costs lists">
          <button type="button" role="tab" aria-selected={listView === "invoices"} className={listView === "invoices" ? "active" : ""} onClick={() => updateViewState("listView", "invoices")}>Invoices <span>{billTotal}</span></button>
          <button type="button" role="tab" aria-selected={listView === "vendors"} className={listView === "vendors" ? "active" : ""} onClick={() => updateViewState("listView", "vendors")}>Vendors <span>{vendors.length}</span></button>
          {canViewReports && <button type="button" role="tab" aria-selected={listView === "reports"} className={listView === "reports" ? "active" : ""} onClick={() => updateViewState("listView", "reports")}>Reports</button>}
        </div>
        {listView === "invoices" ? <>
          <div className="invoice-filter-toolbar vendor-filter-toolbar">
            <div><b>Vendor invoice filters</b><span>{matchingBills.length} shown · {loadedBillCount} of {billTotal} loaded</span></div>
            <button className="soft compact" type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}>{filtersOpen ? "Hide filters" : "Show filters"}</button>
          </div>
          {filtersOpen && <div className="vendor-invoice-filters">
            <Field label="Search vendor invoices"><input type="search" value={billSearch} onChange={(event) => updateViewState("billSearch", event.target.value)} placeholder="Invoice no., file name, B/L, job, vendor, vessel…" /></Field>
            <div className="vendor-invoice-filter-grid">
              <Field label="Vendor"><select value={billVendorFilter} onChange={(event) => updateViewState("billVendorFilter", event.target.value)}><option value="">All vendors</option>{vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}</select></Field>
              <Field label="Payment status"><select value={billStatusFilter} onChange={(event) => updateViewState("billStatusFilter", event.target.value)}><option value="ALL">All statuses</option><option value="PAID">Paid</option><option value="UNPAID">Unpaid</option></select></Field>
              <Field label="Paid from"><input type="date" value={paymentDateFrom} onChange={(event) => updateViewState("paymentDateFrom", event.target.value)} /></Field>
              <Field label="Paid to"><input type="date" value={paymentDateTo} onChange={(event) => updateViewState("paymentDateTo", event.target.value)} /></Field>
            </div>
          </div>}
          <div className="invoice-list">{matchingBills.length ? visibleBills.map((bill) => <button className={selected?.id === bill.id ? "invoice selected" : "invoice"} key={bill.id} onClick={() => { updateViewState("listView", "invoices"); onOpen(bill.id); }}>
            <b>{bill.vendorInvoiceNumber}</b><span>{bill.vendorName} · {bill.jobNumber}</span>{(bill.blNumber || bill.sourceFileName) && <small>{[bill.blNumber && `B/L ${bill.blNumber}`, bill.sourceFileName].filter(Boolean).join(" · ")}</small>}<Tag text={vendorBillStatusLabel(bill.status)} /><strong>{money.format(Number(bill.totalAmountAed))}</strong>
          </button>) : <p className="empty-inline">{loadingMoreBills && loadedBillCount === 0 ? "Loading vendor invoices…" : "No loaded vendor invoices match these filters yet."}</p>}
            <div ref={billLoadMoreTarget} className="list-load-more" aria-live="polite">{loadingMoreBills ? "Loading more vendor invoices…" : loadMoreBillsError ? <button className="link-button" type="button" onClick={() => void loadNextBillPage()}>{loadMoreBillsError}</button> : loadedBillCount < billTotal ? "Scroll to load more vendor invoices" : "All vendor invoices loaded"}</div>
          </div>
        </> : listView === "vendors" ? <div className="cost-vendor-directory">
          <label className="cost-vendor-search">Search vendors<input type="search" value={vendorSearch} onChange={(event) => updateViewState("vendorSearch", event.target.value)} placeholder="Name, vendor code, or TRN" /></label>
          <ListPagination page={vendorPage} pageSize={pageSize} total={matchingVendors.length} onPage={(page) => updateViewState("vendorPage", page)} onPageSize={(size) => { updateViewState("pageSize", size); updateViewState("vendorPage", 1); }} />
          <div className="record-list">{matchingVendors.length ? visibleVendors.map((vendor) => <div key={vendor.id}>
            <span><b>{vendor.name}</b><small>{vendor.code} · {vendor.defaultCurrency} · {vendor.trn || "No TRN"}</small></span>
            <Tag text={vendor.active ? "ACTIVE" : "INACTIVE"} />
            {canEdit && <button className="link-button" onClick={() => onVendor(vendor)}>Edit</button>}
            {onDeleteVendor && <button className="danger-link" type="button" onClick={() => onDeleteVendor(vendor)}>Delete</button>}
          </div>) : <p className="empty-inline">{vendors.length ? "No vendors match your search." : "Add the first vendor before recording a vendor invoice."}</p>}</div>
        </div> : null}
      </Panel>}
      {!detailOnly && listView === "reports" && canViewReports && <CostsReports session={session} viewStateKey={`${viewStateKey}:reports`} />}
      {listView !== "reports" && (selected ? <section className="panel">
        <div className="panel-head"><div><h2>{selected.vendorInvoiceNumber}</h2><p>{selected.vendorName} · Job {selected.jobNumber}</p></div><Tag text={vendorBillStatusLabel(selected.status)} /></div>
        {selected.status === "DRAFT" && <p className="status-explainer">Pending review means this older vendor invoice has not yet been approved. Verify its PDF and amount, then update its status to Approved.</p>}
        <div className="detail-grid">
          <Detail label="Vendor TRN" value={selected.vendorTrn || "—"} />
          <Detail label="Bill date" value={selected.billDate} />
          <Detail label="Payment date" value={selected.paymentDate || "Not paid"} />
          <Detail label="B/L number" value={selected.blNumber || "—"} />
          <Detail label="Vessel" value={linkedCustomerInvoice?.vessel || "—"} />
          <Detail label="Voyage" value={linkedCustomerInvoice?.voyage || "—"} />
          <div className="detail"><small>CUSTOMER INVOICE</small>{selected.customerInvoiceId ? <button className="link-button" onClick={() => onOpenInvoice(selected.customerInvoiceId!)}>{selected.customerInvoiceNumber}</button> : <b>Not linked</b>}</div>
          <div className="detail"><small>VENDOR INVOICE PDF</small>{selected.sourceFilePath ? <button className="link-button" onClick={() => onOpenDocument(selected.sourceFilePath!)}>View {selected.sourceFileName}</button> : <b>Not uploaded</b>}</div>
        </div>
        <table className="charge-table"><thead><tr><th>Vendor service</th><th>Qty</th><th>Rate / FX</th><th>Cost AED</th><th>VAT</th></tr></thead><tbody>{selected.lines.map((line) => <tr key={line.id}>
          <td>{line.serviceName || line.description}<small>{line.description}</small></td><td>{line.quantity} {line.uom}{line.uom.trim().toUpperCase() === "INV" && linkedCustomerInvoice ? <small>Allocated across {linkedCustomerInvoice.lines.filter((invoiceLine) => invoiceLine.uom.trim().toUpperCase() === "CNT").reduce((sum, invoiceLine) => sum + Number(invoiceLine.quantity), 0)} customer containers</small> : null}</td><td>{formatChargeRate(line.currency, line.unitRate)}<small>{line.currency === "USD" ? `1 USD = ${line.exchangeRate} AED` : "1 AED = 1 AED"}</small></td><td>{money.format(Number(line.netAmountAed))}</td><td>{money.format(Number(line.vatAmountAed))}</td>
        </tr>)}</tbody></table>
        {(canEdit || canViewReports) && <CostCommissionEditor key={`${linkedCustomerInvoice?.id ?? selected.customerInvoiceId ?? "unlinked"}:${linkedCustomerInvoice?.linkedVendorTotalAed === undefined ? "loading" : "loaded"}`} invoice={linkedCustomerInvoice?.linkedVendorTotalAed === undefined ? undefined : linkedCustomerInvoice} masterAgents={agents} vendorInvoiceNumber={selected.vendorInvoiceNumber} canEdit={canEdit} save={async (invoice, agents, inputs) => {
          const updated = await api.saveInvoiceProfitDetails(session, invoice.id, {
            agents: agents.map((agent) => ({
              agentId: agent.agentId,
              commissionPerContainerAed: amountToAed(agent.commissionUsd, "3.685").toFixed(2),
            })),
            agentName: agents[0]?.agentName ?? null,
            lines: invoice.lines.map((line) => ({
              invoiceLineId: line.id,
              buyingCostPerContainerAed: line.id === inputs.referenceLineId
                ? inputs.buyingUsd.trim() ? amountToAed(inputs.buyingUsd, "3.685").toFixed(2) : null
                : line.profitDetails?.buyingCostPerContainerAed ?? null,
              sellingPricePerContainerAed: line.id === inputs.referenceLineId
                ? inputs.sellingUsd.trim() ? amountToAed(inputs.sellingUsd, "3.685").toFixed(2) : null
                : line.profitDetails?.sellingPricePerContainerAed ?? null,
              commissionPerContainerAed: "0.00",
            })),
          });
          setProfitInvoiceOverride(updated);
          setProfitReportRetry((retry) => retry + 1);
        }} />}
        {!linkedCustomerInvoice && <p className="cost-profit-state" role="status">Link a customer invoice to compare selling revenue with this vendor invoice’s buying cost.</p>}
        {canEdit && <div className="form-actions"><button className="danger-link" onClick={onDelete}>Delete</button><button className="button" onClick={onEdit}>{selected.status === "DRAFT" ? "Review vendor invoice" : "Edit vendor invoice"}</button></div>}
      </section> : <Panel title="Select a vendor invoice" sub="Review its expense and gross profit"><p className="empty-panel">Link vendor expenses to customer income to see job profitability.</p></Panel>)}
    </div>
  </div>;
}

function CostCommissionEditor({ invoice, masterAgents, vendorInvoiceNumber, canEdit, save }: {
  invoice: Invoice | null | undefined;
  masterAgents: Agent[];
  vendorInvoiceNumber: string;
  canEdit: boolean;
  save(invoice: Invoice, agents: { agentId: string; agentName: string; commissionUsd: string }[], inputs: { buyingUsd: string; sellingUsd: string; referenceLineId: string | null }): Promise<void>;
}) {
  const containerLines = invoice?.lines.filter((line) => line.uom.trim().toUpperCase() === "CNT") ?? [];
  const [initialAgentEntries] = useState(() => {
    const recordedLine = invoice?.lines.find((line) => line.profitDetails?.agentCommissions?.length) ?? containerLines.find((line) => line.profitDetails);
    return recordedLine?.profitDetails?.agentCommissions?.length
      ? recordedLine.profitDetails.agentCommissions.map((agent, index) => ({
        id: `agent-${index + 1}`,
        agentId: agent.agentId ?? masterAgents.find((item) => item.name.trim().toLocaleLowerCase() === agent.agentName.trim().toLocaleLowerCase())?.id ?? "",
        commissionUsd: (Number(agent.commissionPerContainerAed) / 3.685).toFixed(2),
      }))
      : recordedLine?.profitDetails?.agentName
        ? [{ id: "agent-1", agentId: masterAgents.find((item) => item.name.trim().toLocaleLowerCase() === recordedLine.profitDetails!.agentName!.trim().toLocaleLowerCase())?.id ?? "", commissionUsd: (Number(recordedLine.profitDetails.commissionPerContainerAed) / 3.685).toFixed(2) }]
        : [{ id: "agent-1", agentId: "", commissionUsd: "" }];
  });
  const [agentIds, setAgentIds] = useState(() => initialAgentEntries.map((agent) => agent.id));
  const [selectedAgentIds, setSelectedAgentIds] = useState<Record<string, string>>(() => Object.fromEntries(initialAgentEntries.map((agent) => [agent.id, agent.agentId])));
  const [commissionRates, setCommissionRates] = useState<Record<string, string>>(() => Object.fromEntries(initialAgentEntries.map((agent) => [agent.id, agent.commissionUsd])));
  const nextAgentId = useRef(initialAgentEntries.length + 1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const invoiceContainerCount = invoice
    ? invoice.containers.length || invoice.plannedContainerCount || containerLines.reduce((sum, line) => sum + Number(line.quantity), 0)
    : 0;
  const recordedBuyingAed = invoice?.lines.find((line) => line.profitDetails?.buyingCostPerContainerAed !== null && line.profitDetails?.buyingCostPerContainerAed !== undefined)?.profitDetails?.buyingCostPerContainerAed;
  const matchingQuantityLines = invoice?.lines.filter((line) => Number(line.quantity) === invoiceContainerCount) ?? [];
  const sellingReferenceLine = matchingQuantityLines.find((line) => /ocean\s*freight/i.test(`${line.serviceCode} ${line.serviceName} ${line.description}`))
    ?? matchingQuantityLines[0]
    ?? invoice?.lines.find((line) => /ocean\s*freight/i.test(`${line.serviceCode} ${line.serviceName} ${line.description}`));
  const recordedSellingAed = sellingReferenceLine?.profitDetails?.sellingPricePerContainerAed;
  const invoiceSellingUsd = sellingReferenceLine && Number(sellingReferenceLine.quantity) > 0
    ? Number(sellingReferenceLine.netAmount) / Number(sellingReferenceLine.quantity) / 3.685
    : null;
  const initialBuyingUsd = recordedBuyingAed == null ? "" : (Number(recordedBuyingAed) / 3.685).toFixed(2);
  const initialSellingUsd = recordedSellingAed == null ? invoiceSellingUsd?.toFixed(2) ?? "" : (Number(recordedSellingAed) / 3.685).toFixed(2);
  const [buyingUsd, setBuyingUsd] = useState(initialBuyingUsd);
  const [sellingUsd, setSellingUsd] = useState(initialSellingUsd);
  const normalizeSnapshotAmount = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return "";
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) ? numeric.toFixed(2) : trimmed;
  };
  const buildSnapshot = (buying: string, selling: string, agents: { agentId: string; commissionUsd: string }[]) => JSON.stringify({
    buyingUsd: normalizeSnapshotAmount(buying),
    sellingUsd: normalizeSnapshotAmount(selling),
    agents: agents.map((agent) => ({
      agentId: agent.agentId,
      commissionUsd: normalizeSnapshotAmount(agent.commissionUsd),
    })),
  });
  const [savedSnapshot, setSavedSnapshot] = useState(() => buildSnapshot(initialBuyingUsd, initialSellingUsd, initialAgentEntries));
  const [saveSuccess, setSaveSuccess] = useState("");
  const currentSnapshot = buildSnapshot(buyingUsd, sellingUsd, agentIds.map((id) => ({
    agentId: selectedAgentIds[id] ?? "",
    commissionUsd: commissionRates[id] ?? "",
  })));
  const hasChanges = currentSnapshot !== savedSnapshot;
  useEffect(() => {
    if (hasChanges) setSaveSuccess("");
  }, [hasChanges]);
  if (!canEdit) return <section className="panel cost-commission-editor"><h3>Agent commission</h3><p>Commission is managed in Costs. You do not have permission to edit it.</p></section>;
  if (!invoice) return <section className="panel cost-commission-editor"><h3>Profit tracking</h3><p>{invoice === undefined ? "Loading linked invoice totals…" : `Link a customer invoice to ${vendorInvoiceNumber} to calculate profit.`}</p></section>;
  const recorded = invoice.profitRecorded;
  const totalContainers = invoiceContainerCount;
  const validAmount = (value: string) => value.trim() !== "" && Number.isFinite(Number(value)) && Number(value) >= 0;
  const referenceAmountsValid = [buyingUsd, sellingUsd].every((value) => value.trim() === "" || validAmount(value));
  const selectedMasterIds = agentIds.map((id) => selectedAgentIds[id]).filter(Boolean);
  const duplicateAgent = new Set(selectedMasterIds).size !== selectedMasterIds.length;
  const complete = Boolean(totalContainers && referenceAmountsValid && !duplicateAgent && agentIds.every((id) => ((commissionRates[id] ?? "").trim() === "" || validAmount(commissionRates[id] ?? "")) && (Number(commissionRates[id] ?? "0") === 0 || Boolean(selectedAgentIds[id]))));
  const agentRequired = agentIds.some((id) => Number(commissionRates[id] ?? "0") > 0 && !selectedAgentIds[id]);
  const toAedTotal = (usd: string) => roundMoney(amountToAed(usd || "0", "3.685") * totalContainers);
  const commissionAed = complete ? roundMoney(agentIds.reduce((sum, id) => sum + toAedTotal(commissionRates[id] ?? "0"), 0)) : null;
  const vendorTotalAed = invoice.linkedVendorTotalAed == null ? null : Number(invoice.linkedVendorTotalAed);
  const { totalProfit: totalProfitAed, pureProfit: pureProfitAed } = invoiceProfitTotals(Number(invoice.total), vendorTotalAed, commissionAed);
  const submit = async () => {
    if (saving || !invoice.lines.length || !complete || !hasChanges) return;
    const currentAgents = agentIds.map((id) => {
      const selectedAgent = masterAgents.find((agent) => agent.id === selectedAgentIds[id]);
      return { id, agentId: selectedAgent?.id ?? "", agentName: selectedAgent?.name ?? "", commissionUsd: commissionRates[id] ?? "0.00" };
    });
    const missingAgent = currentAgents.find((agent) => Number(agent.commissionUsd) > 0 && !agent.agentId);
    if (missingAgent) {
      setError(`Select Agent ${currentAgents.findIndex((agent) => agent.id === missingAgent.id) + 1} before saving its commission.`);
      return;
    }
    if (duplicateAgent) {
      setError("Each agent can only be selected once.");
      return;
    }
    setSaving(true);
    setError("");
    setSaveSuccess("");
    try {
      await save(invoice, currentAgents.filter((agent) => agent.agentId).map((agent) => ({ agentId: agent.agentId, agentName: agent.agentName, commissionUsd: agent.commissionUsd })), { buyingUsd, sellingUsd, referenceLineId: sellingReferenceLine?.id ?? null });
      setSavedSnapshot(currentSnapshot);
      setSaveSuccess("Profit details saved successfully.");
    }
    catch (reason) { setError(message(reason)); }
    finally { setSaving(false); }
  };
  return <section className="panel cost-commission-editor">
    <div className="panel-head"><div><h3>Invoice profit</h3><p>Customer invoice total minus vendor invoice total minus agent commission.</p></div><Tag text={recorded && complete ? "RECORDED" : "NOT RECORDED"} /></div>
    {!invoice.lines.length ? <p className="empty-inline">The linked customer invoice has no service lines.</p> : <>
      <div className="detail-grid cost-profit-totals-grid">
        <Detail label="Customer invoice total" value={money.format(Number(invoice.total))} />
        <Detail label="Linked vendor invoice total" value={vendorTotalAed === null ? "Not linked" : money.format(vendorTotalAed)} />
        <Detail label="Containers for agent commission" value={String(totalContainers)} />
      </div>
      <section className="invoice-profit-source" aria-label="Customer invoice breakdown">
        <div className="invoice-profit-source-heading"><div><h4>Customer invoice breakdown</h4><p>{invoice.invoiceNumber || invoice.draftReference} · reference only</p></div><strong>{money.format(Number(invoice.total))}</strong></div>
        <div className="invoice-profit-source-table-wrap"><table className="invoice-profit-source-table"><thead><tr><th>Service</th><th>Qty</th><th>Rate / FX</th><th>Total AED</th></tr></thead><tbody>{invoice.lines.map((line) => <tr key={line.id}><td>{line.serviceName || line.description}</td><td>{line.quantity} {line.uom}</td><td>{formatChargeRate(line.currency, line.unitRate)}{line.currency === "USD" ? ` · FX ${line.exchangeRate}` : ""}</td><td>{money.format(Number(line.totalAmount))}</td></tr>)}</tbody></table></div>
      </section>
      <div className="two cost-profit-reference-values">
        <Field label="Buying per container (USD)"><input type="number" min="0" step="0.01" value={buyingUsd} disabled={saving} onChange={(event) => setBuyingUsd(event.target.value)} placeholder="0.00" /></Field>
        <Field label="Selling per container (USD)"><input type="number" min="0" step="0.01" value={sellingUsd} disabled={saving} onChange={(event) => setSellingUsd(event.target.value)} placeholder="0.00" /></Field>
      </div>
      <div className="agent-commission-entries">
        {agentIds.map((id, index) => {
          const selectedAgentId = selectedAgentIds[id] ?? "";
          const commissionUsd = commissionRates[id] ?? "";
          return <div className="agent-commission-entry" key={id}>
            <Field label={Number(commissionUsd) > 0 ? `Agent ${index + 1} (required for commission)` : `Agent ${index + 1} (optional)`}><select value={selectedAgentId} disabled={saving} aria-invalid={Number(commissionUsd) > 0 && !selectedAgentId || undefined} onChange={(event) => { const value = event.target.value; setSelectedAgentIds((current) => ({ ...current, [id]: value })); if (value) setError(""); }}><option value="">Select agent</option>{masterAgents.filter((agent) => agent.active || agent.id === selectedAgentId).map((agent) => <option key={agent.id} value={agent.id} disabled={agentIds.some((entryId) => entryId !== id && selectedAgentIds[entryId] === agent.id)}>{agent.name}{agent.active ? "" : " · Inactive"}</option>)}</select></Field>
            <Field label="Commission per container (USD)"><input required type="number" min="0" step="0.01" value={commissionUsd} disabled={saving} onChange={(event) => setCommissionRates((current) => ({ ...current, [id]: event.target.value }))} placeholder="0.00" /></Field>
            <button className="link-button remove-agent-entry" type="button" disabled={saving} onClick={() => setAgentIds((current) => current.filter((item) => item !== id))}>Remove agent</button>
          </div>;
        })}
        <button className="soft" type="button" disabled={saving || !masterAgents.some((agent) => agent.active)} onClick={() => { const id = `agent-${nextAgentId.current++}`; setSelectedAgentIds((current) => ({ ...current, [id]: "" })); setCommissionRates((current) => ({ ...current, [id]: "" })); setAgentIds((current) => [...current, id]); }}>+ Add agent</button>
      </div>
      <p className="form-help">Buying and selling per container are saved for reference only and do not change the invoice-total profit calculation. Only agent commission is multiplied by {totalContainers} containers. USD values are converted at 1 USD = 3.685 AED.</p>
      {agentRequired && <p className="form-help" role="status">Select an agent for each non-zero commission.</p>}
      {duplicateAgent && <p className="form-help" role="alert">Each agent can only be selected once.</p>}
      {!masterAgents.some((agent) => agent.active) && <p className="form-help" role="status">Add or activate an agent in Masters before recording a new commission.</p>}
      <div className="metrics cost-metrics cost-profit-summary-metrics">
        <Metric label="Pure profit" value={pureProfitAed === null ? "Enter amounts" : money.format(pureProfitAed)} note="After agent commission" good={pureProfitAed !== null && pureProfitAed >= 0} />
        <Metric label="Agent commission" value={commissionAed === null ? "Enter amounts" : money.format(commissionAed)} note="AED total" />
        <Metric label="Total profit" value={totalProfitAed === null ? "Enter amounts" : money.format(totalProfitAed)} note="Selling minus buying" good={totalProfitAed !== null && totalProfitAed >= 0} />
      </div>
      {agentIds.some((id) => selectedAgentIds[id]) && <div className="agent-profit-per-agent" aria-label="Agent commission">
        <h4>Agent commission</h4>
        <div className="agent-profit-cards">{agentIds.filter((id) => selectedAgentIds[id]).map((id) => {
          const individualCommissionAed = toAedTotal(commissionRates[id] ?? "0");
          return <article className="agent-profit-card" key={id}>
            <h5>{masterAgents.find((agent) => agent.id === selectedAgentIds[id])?.name ?? "Agent"}</h5>
            <dl><div><dt>Agent commission</dt><dd>{money.format(individualCommissionAed)}</dd></div></dl>
          </article>;
        })}</div>
      </div>}
    </>}
    {error && <div className="error-banner" role="alert">{error}</div>}
    {saveSuccess && <div className="profit-save-success" role="status" aria-live="polite">{saveSuccess}</div>}
    {invoice.lines.length > 0 && <div className="form-actions"><button className="button" type="button" disabled={saving || !complete || !hasChanges} onClick={() => void submit()}>{saving ? <><span className="button-spinner" aria-hidden="true" /> Saving…</> : "Save profit details"}</button></div>}
  </section>;
}

type VendorBillLineDraft = SaveVendorBill["lines"][number] & { key: string };
const newVendorBillLine = (): VendorBillLineDraft => ({ key: crypto.randomUUID(), serviceId: null, description: "", quantity: "1", uom: "JOB", currency: "AED", exchangeRate: "1", unitRate: "0", taxRate: "0" });

function defaultVendorBillRemarks(invoice?: Invoice | null) {
  if (!invoice) return "";
  const containerCount = invoice.containers.length || invoice.plannedContainerCount;
  return [
    invoice.mbl && `MBL: ${invoice.mbl}`,
    invoice.hbl && `HBL: ${invoice.hbl}`,
    invoice.vessel && `Vessel: ${invoice.vessel}`,
    invoice.voyage && `Voyage: ${invoice.voyage}`,
    invoice.podName && `POD: ${invoice.podName}`,
    containerCount > 0 && `Containers: ${containerCount}`,
    invoice.paymentDate && `Payment date: ${invoice.paymentDate}`,
  ].filter(Boolean).join(" / ");
}

function VendorDialog({initial,close,save}:{initial:Vendor|null;close():void;save(value:SaveVendor):void}) { return <Modal title={initial?"Edit vendor":"Add vendor"} close={close}><form onSubmit={event=>{event.preventDefault();const d=new FormData(event.currentTarget);save({name:String(d.get("name")),trn:nullable(d,"trn"),email:nullable(d,"email"),phone:nullable(d,"phone"),address:nullable(d,"address"),defaultCurrency:String(d.get("currency")) as "AED"|"USD",paymentTermsDays:Number(d.get("terms")),active:initial?.active??true})}}><div className="auto-number"><span>Vendor ID</span><b>{initial?.code||"Created automatically"}</b><small>Vendor invoices and costs remain linked to this record.</small></div><Field label="Legal name"><input name="name" required defaultValue={initial?.name}/></Field><div className="two"><Field label="TRN / VAT number"><input name="trn" defaultValue={initial?.trn||""}/></Field><Field label="Billing email"><input name="email" type="email" defaultValue={initial?.email||""}/></Field></div><Field label="Address"><textarea name="address" rows={3} defaultValue={initial?.address||""}/></Field><div className="three"><Field label="Phone"><input name="phone" defaultValue={initial?.phone||""}/></Field><Field label="Default currency"><select name="currency" defaultValue={initial?.defaultCurrency||"AED"}><option>USD</option><option>AED</option></select></Field><Field label="Payment terms"><input name="terms" type="number" min="0" max="365" defaultValue={initial?.paymentTermsDays??30}/></Field></div><FormButtons label="Save vendor" close={close}/></form></Modal>; }

function NewVendorInvoiceEditor({data,jobs,invoices,bills,draftOwner,initialJobId,initialCustomerInvoiceId,close,save}:{data:MasterData;jobs:JobSummary[];invoices:Invoice[];bills:VendorBill[];draftOwner:string;initialJobId?:string;initialCustomerInvoiceId?:string;close():void;save(value:SaveVendorBill,file:File):Promise<boolean>}) {
  const [vendorId,setVendorId]=useState("");
  const [jobId,setJobId]=useState(initialJobId||"");
  const [jobSearch,setJobSearch]=useState("");
  const [customerInvoiceId,setCustomerInvoiceId]=useState(initialCustomerInvoiceId||"");
  const [paymentDate,setPaymentDate]=useState("");
  const [invoiceSearch,setInvoiceSearch]=useState("");
  const [totalAmount,setTotalAmount]=useState("");
  const [currency,setCurrency]=useState<"AED"|"USD">("AED");
  const [exchangeRate,setExchangeRate]=useState("1");
  const [remarks,setRemarks]=useState(()=>initialCustomerInvoiceId?defaultVendorBillRemarks(invoices.find(invoice=>invoice.id===initialCustomerInvoiceId)):"");
  const [document,setDocument]=useState<File|null>(null);
  const [documentCompressing,setDocumentCompressing]=useState(false);
  const [submitting,setSubmitting]=useState(false);
  const [documentSizeSummary,setDocumentSizeSummary]=useState("");
  const [restoredAt,setRestoredAt]=useState("");
  const [savedDraft,setSavedDraft]=useState<Awaited<ReturnType<typeof readVendorInvoiceDraft>>>(null);
  const draftReady=useRef(false);
  const remarksManuallyEdited=useRef(false);
  const jobOptions=Array.from(new Map([
    ...jobs.map(job=>[job.id,{id:job.id,jobNumber:job.jobNumber,customerName:job.customerName,hbl:job.hbl,mbl:job.mbl}] as const),
    ...invoices.map(invoice=>[invoice.jobId,{id:invoice.jobId,jobNumber:invoice.jobNumber,customerName:invoice.customerName,hbl:invoice.hbl,mbl:invoice.mbl}] as const),
  ]).values());
  const availableJobs=jobOptions.filter(job=>!bills.some(bill=>bill.jobId===job.id)&&`${job.jobNumber} ${job.customerName} ${job.hbl||""} ${job.mbl||""}`.toLowerCase().includes(jobSearch.trim().toLowerCase()));
  const availableInvoices=invoices.filter(invoice=>invoice.jobId===jobId&&(invoice.id===customerInvoiceId||`${invoice.invoiceNumber||invoice.draftReference} ${invoice.hbl||""} ${invoice.mbl||""} ${invoice.customerName}`.toLowerCase().includes(invoiceSearch.trim().toLowerCase())));
  const selectedJob=jobOptions.find(job=>job.id===jobId);
  const linkedInvoice=invoices.find(invoice=>invoice.id===customerInvoiceId);
  const expenseAed=chargeAmounts(1,Number(totalAmount)||0,currency==="AED"?1:Number(exchangeRate)||0,0).netAed;
  const incomeAed=Number(linkedInvoice?.subtotal||0);
  const prepareDocument=async(file:File|null)=>{
    if(!file){setDocument(null);setDocumentSizeSummary("");return}
    setDocumentCompressing(true);setDocumentSizeSummary("Optimizing PDF without reducing its visual quality…");
    try{const result=await prepareVendorInvoicePdf(file);setDocument(result.file);setDocumentSizeSummary(vendorInvoicePdfSizeSummary(result))}
    finally{setDocumentCompressing(false)}
  };

  useEffect(()=>{
    let active=true;
    void readVendorInvoiceDraft(draftOwner).then((draft)=>{
      if(!active)return;
      setSavedDraft(draft);
      draftReady.current=!draft;
    }).catch(()=>{draftReady.current=true});
    return()=>{active=false};
  },[draftOwner]);

  useEffect(()=>{
    if(!draftReady.current)return;
    const timer=window.setTimeout(()=>{void saveVendorInvoiceDraft(draftOwner,{vendorId,jobId,customerInvoiceId,paymentDate,totalAmount,currency,exchangeRate,remarks,document}).catch(()=>undefined)},250);
    return()=>window.clearTimeout(timer);
  },[customerInvoiceId,currency,document,draftOwner,exchangeRate,jobId,paymentDate,remarks,totalAmount,vendorId]);

  const restoreDraft=()=>{if(!savedDraft)return;setVendorId(savedDraft.vendorId);setJobId(savedDraft.jobId);setCustomerInvoiceId(savedDraft.customerInvoiceId);setPaymentDate(savedDraft.paymentDate||"");setTotalAmount(savedDraft.totalAmount);setCurrency(savedDraft.currency);setExchangeRate(savedDraft.exchangeRate);setRemarks(savedDraft.remarks);remarksManuallyEdited.current=Boolean(savedDraft.remarks);setDocument(savedDraft.document);setDocumentSizeSummary(savedDraft.document?"Restored saved PDF":"");setRestoredAt(savedDraft.savedAt);setSavedDraft(null);draftReady.current=true};
  const clearDraft=async()=>{await clearVendorInvoiceDraft(draftOwner);setSavedDraft(null);draftReady.current=true;setVendorId("");setJobId("");setJobSearch("");setCustomerInvoiceId("");setPaymentDate("");setInvoiceSearch("");setTotalAmount("");setCurrency("AED");setExchangeRate("1");setRemarks("");setDocument(null);setDocumentSizeSummary("");setDocumentCompressing(false);setRestoredAt("");remarksManuallyEdited.current=false};
  const beginBlankDraft=()=>{if(savedDraft){void clearVendorInvoiceDraft(draftOwner);setSavedDraft(null)}draftReady.current=true};
  const submitInvoice=async(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();if(!document||submitting)return;const invoiceNumber=document.name.replace(/\.pdf$/i,"").trim()||`VENDOR-${Date.now()}`;setSubmitting(true);try{const success=await save({vendorId,jobId,customerInvoiceId:customerInvoiceId||null,vendorInvoiceNumber:invoiceNumber,billDate:new Date().toISOString().slice(0,10),dueDate:null,paymentDate:paymentDate||null,dateOfSupply:null,blNumber:linkedInvoice?.hbl||linkedInvoice?.mbl||selectedJob?.hbl||selectedJob?.mbl||null,department:null,remarks:remarks||null,sourceFileName:null,status:paymentDate?"PAID":"DRAFT",revenueAllocatedAed:"0.00",lines:[{serviceId:null,description:"Vendor invoice total",quantity:"1",uom:"INV",currency,exchangeRate:currency==="AED"?"1":exchangeRate,unitRate:totalAmount,taxRate:"0"}]},document);if(success)void clearVendorInvoiceDraft(draftOwner)}finally{setSubmitting(false)}};
  return <section className="panel vendor-invoice-editor"><div className="simple-flow-note"><b>Simple vendor invoice entry</b><span>Upload the PDF as the source of truth. Only the accounting total and the records it belongs to are captured here.</span>{savedDraft&&<><small>A saved draft is available from {new Date(savedDraft.savedAt).toLocaleString()}. This form starts with a blank invoice.</small><div className="draft-actions"><button className="soft compact" type="button" onClick={restoreDraft}>Restore saved draft</button><button className="link-button" type="button" onClick={()=>void clearDraft()}>Discard saved draft</button></div></>}{restoredAt&&<small>Restored draft from {new Date(restoredAt).toLocaleString()}.</small>}</div><form onFocusCapture={beginBlankDraft} onSubmit={submitInvoice}><FormSection title="Invoice and links" note="The PDF keeps the detailed invoice information"><div className="two"><Field label="Vendor"><select required value={vendorId} onChange={event=>setVendorId(event.target.value)}><option value="">Select vendor</option>{data.vendors.filter(vendor=>vendor.active).map(vendor=><option key={vendor.id} value={vendor.id}>{vendor.name} · {vendor.code}</option>)}</select></Field><div className="job-picker"><Field label="Find job"><input type="search" value={jobSearch} onChange={event=>setJobSearch(event.target.value)} placeholder="Search by job number, customer, or B/L" /></Field><Field label={`Job (${availableJobs.length} available)`}><select required value={jobId} onChange={event=>{const nextJobId=event.target.value;setJobId(nextJobId);const nextJob=jobOptions.find(job=>job.id===nextJobId);const selectedBl=nextJob?.hbl||nextJob?.mbl||"";const matching=invoices.filter(invoice=>invoice.jobId===nextJobId&&selectedBl&&[invoice.hbl,invoice.mbl].some(value=>normalizedBl(value)===normalizedBl(selectedBl)));setCustomerInvoiceId(matching.length===1?matching[0].id:"");if(!remarksManuallyEdited.current)setRemarks(defaultVendorBillRemarks(matching[0]||invoices.find(invoice=>invoice.jobId===nextJobId)))}}><option value="">Select job</option>{availableJobs.map(job=><option key={job.id} value={job.id}>{job.jobNumber} · {job.customerName}{blLabels(job)?` · ${blLabels(job)}`:""}</option>)}</select></Field></div></div><Field label="Vendor invoice PDF"><input className="file-input" type="file" accept="application/pdf,.pdf" required={!document} onChange={event=>void prepareDocument(event.target.files?.[0]||null)}/><small className="input-help pdf-optimization-status">{documentCompressing?"Optimizing invoice PDF…":document?`Ready to upload: ${document.name}. ${documentSizeSummary} This selection is preserved in your draft.`:"PDF only, maximum 25 MB. The file is optimized without reducing text or print clarity."}</small></Field><Field label="Find customer invoice by B/L or number"><input type="search" value={invoiceSearch} onChange={event=>setInvoiceSearch(event.target.value)} placeholder="Type a B/L or invoice number" /></Field><Field label="Customer invoice to compare"><select value={customerInvoiceId} onChange={event=>{const id=event.target.value;setCustomerInvoiceId(id);const invoice=invoices.find(item=>item.id===id);if(!remarksManuallyEdited.current)setRemarks(defaultVendorBillRemarks(invoice))}}><option value="">Link later</option>{availableInvoices.map(invoice=><option key={invoice.id} value={invoice.id}>{invoice.invoiceNumber||invoice.draftReference}{blLabels(invoice)?` · ${blLabels(invoice)}`:""} · ${money.format(Number(invoice.subtotal))} before VAT</option>)}</select></Field></FormSection><FormSection title="Payment tracking" note="Add a date if this vendor invoice has already been paid"><Field label="Paid date"><input type="date" value={paymentDate} onChange={event=>setPaymentDate(event.target.value)}/></Field></FormSection><FormSection title="Expense total" note="One total replaces manual service-line entry"><div className="three"><Field label="Currency"><select value={currency} onChange={event=>{const value=event.target.value as "AED"|"USD";setCurrency(value);setExchangeRate(value==="AED"?"1":"3.685")}}><option>AED</option><option>USD</option></select></Field><Field label={`Total amount (${currency})`}><input required type="number" min="0.01" step="0.01" value={totalAmount} onChange={event=>setTotalAmount(event.target.value)} placeholder="0.00"/></Field><Field label="USD to AED exchange rate"><input required type="number" min="0.00000001" step="0.00000001" disabled={currency==="AED"} value={currency==="AED"?"1":exchangeRate} onChange={event=>setExchangeRate(event.target.value)}/></Field></div><div className="profit-preview"><span>Customer income <b>{customerInvoiceId?money.format(incomeAed):"Link an invoice"}</b></span><span>Vendor expense <b>{money.format(expenseAed)}</b></span><strong className={incomeAed-expenseAed>=0?"positive":"negative"}>Estimated gross profit <b>{customerInvoiceId?money.format(incomeAed-expenseAed):"—"}</b></strong></div><Field label="Internal remarks (optional)"><textarea rows={2} value={remarks} onChange={event=>{remarksManuallyEdited.current=true;setRemarks(event.target.value)}}/></Field></FormSection><FormButtons label="Save vendor invoice" close={close} loading={submitting} loadingLabel="Saving vendor invoice…" disabled={!vendorId||!jobId||!document||documentCompressing||Number(totalAmount)<=0}/></form></section>;
}

function VendorBillDialog({initial,data,jobs,invoices,bills,close,save}:{initial:VendorBill|null;data:MasterData;jobs:JobSummary[];invoices:Invoice[];bills:VendorBill[];close():void;save(value:SaveVendorBill,file:File|null):void}) {
  const [jobId,setJobId]=useState(initial?.jobId||"");
  const [jobSearch,setJobSearch]=useState("");
  const [customerInvoiceId,setCustomerInvoiceId]=useState(initial?.customerInvoiceId||"");
  const [paymentDate,setPaymentDate]=useState(initial?.paymentDate||"");
  const [status,setStatus]=useState<SaveVendorBill["status"]>(initial?.status||"DRAFT");
  const [invoiceSearch,setInvoiceSearch]=useState("");
  const [blNumber,setBlNumber]=useState(initial?.blNumber||"");
  const [remarks,setRemarks]=useState(initial?.remarks||"");
  const remarksManuallyEdited=useRef(Boolean(initial?.remarks));
  const [document,setDocument]=useState<File|null>(null);
  const [documentCompressing,setDocumentCompressing]=useState(false);
  const [documentSizeSummary,setDocumentSizeSummary]=useState("");
  const [lines,setLines]=useState<VendorBillLineDraft[]>(initial?.lines.map(line=>({key:line.id,serviceId:line.serviceId,description:line.description,quantity:line.quantity,uom:line.uom,currency:line.currency as "AED"|"USD",exchangeRate:line.exchangeRate,unitRate:line.unitRate,taxRate:line.taxRate}))||[newVendorBillLine()]);
  const jobOptions = Array.from(new Map([
    ...jobs.map(job => [job.id, { id: job.id, jobNumber: job.jobNumber, customerName: job.customerName, hbl: job.hbl, mbl: job.mbl }] as const),
    ...invoices.map(invoice => [invoice.jobId, { id: invoice.jobId, jobNumber: invoice.jobNumber, customerName: invoice.customerName, hbl: invoice.hbl, mbl: invoice.mbl }] as const),
  ]).values());
  const availableJobs=jobOptions.filter(job=>(job.id===initial?.jobId||!bills.some(bill=>bill.jobId===job.id))&&`${job.jobNumber} ${job.customerName} ${job.hbl||""} ${job.mbl||""}`.toLowerCase().includes(jobSearch.trim().toLowerCase()));
  const availableInvoices=invoices.filter(invoice=>invoice.jobId===jobId&&(invoice.id===customerInvoiceId||`${invoice.invoiceNumber||invoice.draftReference} ${invoice.hbl||""} ${invoice.mbl||""} ${invoice.customerName}`.toLowerCase().includes(invoiceSearch.trim().toLowerCase())));
  const selectedJob=jobOptions.find(job=>job.id===jobId);
  const linkedIncome = Number(invoices.find(invoice => invoice.id === customerInvoiceId)?.subtotal ?? 0);
  const expense=lines.reduce((sum,line)=>sum+chargeAmounts(Number(line.quantity)||0,Number(line.unitRate)||0,line.currency==="AED"?1:Number(line.exchangeRate)||0,Number(line.taxRate)||0).netAed,0);
  const updateLine=(key:string,values:Partial<VendorBillLineDraft>)=>setLines(current=>current.map(line=>line.key===key?{...line,...values}:line));
  const prepareDocument=async(file:File|null)=>{
    if(!file){setDocument(null);setDocumentSizeSummary("");return}
    setDocumentCompressing(true);setDocumentSizeSummary("Optimizing PDF without reducing its visual quality…");
    try{const result=await prepareVendorInvoicePdf(file);setDocument(result.file);setDocumentSizeSummary(vendorInvoicePdfSizeSummary(result))}
    finally{setDocumentCompressing(false)}
  };
  return <Modal title={initial?"Edit vendor invoice":"Record vendor invoice"} wide close={close}><form onSubmit={event=>{event.preventDefault();const d=new FormData(event.currentTarget);save({vendorId:String(d.get("vendor")),jobId,customerInvoiceId:customerInvoiceId||null,vendorInvoiceNumber:String(d.get("number")),billDate:String(d.get("billDate")),dueDate:String(d.get("dueDate"))||null,paymentDate:paymentDate||null,dateOfSupply:String(d.get("supplyDate"))||null,blNumber:blNumber.trim()||null,department:nullable(d,"department"),remarks:nullable(d,"remarks"),sourceFileName:initial?.sourceFileName||null,status,revenueAllocatedAed:"0.00",lines:lines.map(({key,...line})=>line)},document)}}><FormSection title="Vendor invoice" note="Supplier, job and source document"><div className="three"><Field label="Vendor"><select name="vendor" required defaultValue={initial?.vendorId||""}><option value="">Select vendor</option>{data.vendors.filter(v=>v.active||v.id===initial?.vendorId).map(v=><option value={v.id} key={v.id}>{v.name} · {v.code}</option>)}</select></Field><div className="job-picker"><Field label="Find job"><input type="search" value={jobSearch} onChange={event=>setJobSearch(event.target.value)} placeholder="Search by job number, customer, or B/L" /></Field><Field label={`Job (${availableJobs.length} available)`}><select name="job" required value={jobId} onChange={event=>{const nextJobId=event.target.value;setJobId(nextJobId);const nextJob=jobOptions.find(job=>job.id===nextJobId);const selectedBl=nextJob?.hbl||nextJob?.mbl||"";setBlNumber(selectedBl);const matching=invoices.filter(invoice=>invoice.jobId===nextJobId&&selectedBl&&[invoice.hbl,invoice.mbl].some(value=>normalizedBl(value)===normalizedBl(selectedBl)));setCustomerInvoiceId(matching.length===1?matching[0].id:"");if(!remarksManuallyEdited.current)setRemarks(defaultVendorBillRemarks(matching[0]||invoices.find(invoice=>invoice.jobId===nextJobId)))}}><option value="">Select job</option>{availableJobs.map(job=><option value={job.id} key={job.id}>{job.jobNumber} · {job.customerName}{blLabels(job)?` · ${blLabels(job)}`:""}</option>)}</select></Field></div><Field label="Vendor invoice no."><input name="number" required defaultValue={initial?.vendorInvoiceNumber}/></Field></div><div className="three"><Field label="Invoice date"><input name="billDate" type="date" required defaultValue={initial?.billDate||new Date().toISOString().slice(0,10)}/></Field><Field label="Date of supply"><input name="supplyDate" type="date" defaultValue={initial?.dateOfSupply||""}/></Field><Field label="Due date"><input name="dueDate" type="date" defaultValue={initial?.dueDate||""}/></Field></div><div className="three"><Field label="B/L number"><input name="bl" value={blNumber} onChange={event=>{const value=event.target.value;setBlNumber(value);const normalized=normalizedBl(value);const matching=invoices.filter(invoice=>invoice.jobId===jobId&&normalized&&[invoice.hbl,invoice.mbl].some(candidate=>normalizedBl(candidate)===normalized));if(matching.length===1)setCustomerInvoiceId(matching[0].id)}}/></Field><Field label="Department"><input name="department" defaultValue={initial?.department||""}/></Field><Field label="Status"><select name="status" value={status} onChange={event=>setStatus(event.target.value as SaveVendorBill["status"])}><option>DRAFT</option><option>APPROVED</option><option>PAID</option></select></Field></div><Field label="Paid date"><input type="date" value={paymentDate} onChange={event=>{setPaymentDate(event.target.value);if(event.target.value)setStatus("PAID")}}/></Field><Field label={initial?.sourceFilePath?"Replace vendor invoice PDF":"Upload vendor invoice PDF"}><input className="file-input" type="file" accept="application/pdf,.pdf" required={!initial?.sourceFilePath} onChange={event=>void prepareDocument(event.target.files?.[0]||null)}/><small className="input-help pdf-optimization-status">{documentCompressing?"Optimizing invoice PDF…":document?`Ready to upload: ${document.name}. ${documentSizeSummary}`:initial?.sourceFileName?`Currently uploaded: ${initial.sourceFileName}. Select a new PDF only to replace it.`:"PDF only, maximum 25 MB. The file is optimized without reducing text or print clarity."}</small></Field></FormSection>
  <FormSection title="Expense lines" note="Amounts are converted and reported in AED"><div className="vendor-line-head"><span>Description / service</span><span>Qty / unit</span><span>Currency / FX</span><span>Rate</span><span>VAT %</span></div>{lines.map((line,index)=><div className="vendor-line" key={line.key}><div><select aria-label={`Line ${index+1} service`} value={line.serviceId||""} onChange={event=>{const service=data.services.find(item=>item.id===event.target.value);updateLine(line.key,{serviceId:event.target.value||null,description:line.description||service?.name||"",uom:line.uom||service?.defaultUom||"JOB"})}}><option value="">Other expense</option>{data.services.map(service=><option value={service.id} key={service.id}>{service.name}</option>)}</select><input aria-label={`Line ${index+1} description`} required value={line.description} onChange={event=>updateLine(line.key,{description:event.target.value})} placeholder="Ocean freight"/></div><div><input aria-label={`Line ${index+1} quantity`} required type="number" min="0.001" step="0.001" value={line.quantity} onChange={event=>updateLine(line.key,{quantity:event.target.value})}/><input aria-label={`Line ${index+1} unit`} required value={line.uom} onChange={event=>updateLine(line.key,{uom:event.target.value})}/></div><div><select aria-label={`Line ${index+1} currency`} value={line.currency} onChange={event=>updateLine(line.key,{currency:event.target.value as "AED"|"USD",exchangeRate:event.target.value==="AED"?"1":"3.685"})}><option>AED</option><option>USD</option></select><input aria-label={`Line ${index+1} exchange rate`} required type="number" min="0.00000001" step="0.00000001" disabled={line.currency==="AED"} value={line.currency==="AED"?"1":line.exchangeRate} onChange={event=>updateLine(line.key,{exchangeRate:event.target.value})}/></div><input aria-label={`Line ${index+1} rate`} required type="number" min="0" step="0.01" value={line.unitRate} onChange={event=>updateLine(line.key,{unitRate:event.target.value})}/><div><input aria-label={`Line ${index+1} VAT`} required type="number" min="0" step="0.01" value={line.taxRate} onChange={event=>updateLine(line.key,{taxRate:event.target.value})}/><button className="danger-link" type="button" disabled={lines.length===1} onClick={()=>setLines(current=>current.filter(item=>item.key!==line.key))}>Remove</button></div></div>)}<button className="link-button" type="button" onClick={()=>setLines(current=>[...current,newVendorBillLine()])}>+ Add expense line</button><div className="dialog-total"><span>Vendor expense before VAT</span><b>{money.format(expense)}</b></div></FormSection>
  <FormSection title="Customer invoice and profit" note="Search by B/L to quickly link the matching customer invoice"><Field label="Find customer invoice by B/L or number"><input type="search" value={invoiceSearch} onChange={event=>setInvoiceSearch(event.target.value)} placeholder="Type a B/L or invoice number" /></Field><Field label="Customer invoice"><select name="customerInvoice" value={customerInvoiceId} onChange={event=>{const id=event.target.value;setCustomerInvoiceId(id);const invoice=invoices.find(item=>item.id===id);if(invoice)setBlNumber(invoice.hbl||invoice.mbl||blNumber);if(!remarksManuallyEdited.current)setRemarks(defaultVendorBillRemarks(invoice))}}><option value="">Not linked yet</option>{availableInvoices.map(invoice=><option value={invoice.id} key={invoice.id}>{invoice.invoiceNumber||invoice.draftReference}{blLabels(invoice)?` · ${blLabels(invoice)}`:""} · {money.format(Number(invoice.subtotal))} before VAT</option>)}</select></Field><div className="profit-preview"><span>Customer income <b>{customerInvoiceId?money.format(linkedIncome):"Link an invoice"}</b></span><span>Vendor expense <b>{money.format(expense)}</b></span><strong className={linkedIncome-expense>=0?"positive":"negative"}>Gross profit <b>{customerInvoiceId?money.format(linkedIncome-expense):"—"}</b></strong></div><Field label="Remarks"><textarea name="remarks" rows={2} value={remarks} onChange={event=>{remarksManuallyEdited.current=true;setRemarks(event.target.value)}}/></Field></FormSection><FormButtons label={initial?"Update vendor invoice":"Save vendor invoice"} close={close} disabled={!data.vendors.length||!jobId||!lines.every(line=>line.description)||(!initial?.sourceFilePath&&!document)||documentCompressing}/></form></Modal>;
}

function Masters({
  data,
  canEdit,
  onDelete,
  onNewPort,
  onEditPort,
  onTogglePort,
  onNewService,
  onEditService,
  onToggleService,
  onNewBranch,
  onEditBranch,
  onToggleBranch,
  onNewTaxRate,
  onEditTaxRate,
  onNewAgent,
  onEditAgent,
  onToggleAgent,
}: {
  data: MasterData;
  canEdit: boolean;
  onDelete?(kind: DeletableMaster, id: string, name: string): void;
  onNewPort(): void;
  onEditPort(p: Port): void;
  onTogglePort(p: Port): void;
  onNewService(): void;
  onEditService(s: MasterData["services"][number]): void;
  onToggleService(s: MasterData["services"][number]): void;
  onNewBranch(): void;
  onEditBranch(branch: MasterData["branches"][number]): void;
  onToggleBranch(branch: MasterData["branches"][number]): void;
  onNewTaxRate(): void;
  onEditTaxRate(taxRate: MasterData["taxRates"][number]): void;
  onNewAgent(): void;
  onEditAgent(agent: Agent): void;
  onToggleAgent(agent: Agent): void;
}) {
  return (
    <div className="master-grid">
      <Panel
        title="Ports"
        sub="Shared catalogue and company ports"
        action={canEdit ? "+ Add port" : undefined}
        onAction={onNewPort}
      >
        <div className="record-list">
          {data.ports.map((p) => (
            <div key={p.id}>
              <span>
                <b>{p.name}</b>
                <small>
                  {p.unLocode || p.countryCode} ·{" "}
                  {p.editable ? "Company" : "Shared"}
                </small>
              </span>
              <Tag text={p.active ? "ACTIVE" : "INACTIVE"} />
              {canEdit && p.editable && (
                <>
                  <button className="link-button" onClick={() => onEditPort(p)}>
                    Edit
                  </button>
                  <button
                    className="danger-link"
                    onClick={() => onTogglePort(p)}
                  >
                    {p.active ? "Deactivate" : "Activate"}
                  </button>
                  {onDelete && <button className="danger-link" type="button" onClick={() => onDelete("ports", p.id, p.name)}>Delete</button>}
                </>
              )}
            </div>
          ))}
        </div>
      </Panel>
      <Panel
        title="Services"
        sub="Price entered separately on each job"
        action={canEdit ? "+ Add service" : undefined}
        onAction={onNewService}
      >
        <div className="record-list">
          {data.services.map((s) => (
            <div key={s.id}>
              <span>
                <b>{s.name}</b>
                <small>
                  {s.code} · {s.defaultUom}
                </small>
              </span>
              <Tag text={s.active ? "ACTIVE" : "INACTIVE"} />
              {canEdit && (
                <>
                  <button
                    className="link-button"
                    onClick={() => onEditService(s)}
                  >
                    Edit
                  </button>
                  <button
                    className="danger-link"
                    onClick={() => onToggleService(s)}
                  >
                    {s.active ? "Deactivate" : "Activate"}
                  </button>
                  {onDelete && <button className="danger-link" type="button" onClick={() => onDelete("services", s.id, s.name)}>Delete</button>}
                </>
              )}
            </div>
          ))}
        </div>
      </Panel>
      <Panel title="Branches" sub="Company locations used on jobs and invoices" action={canEdit ? "+ Add branch" : undefined} onAction={onNewBranch}>
        <div className="record-list">
          {data.branches.map((branch) => <div key={branch.id}><span><b>{branch.name}</b><small>{branch.code} · {branch.emirate}</small></span><Tag text={branch.active ? "ACTIVE" : "INACTIVE"}/>{canEdit&&<><button className="link-button" onClick={()=>onEditBranch(branch)}>Edit</button><button className="danger-link" onClick={()=>onToggleBranch(branch)}>{branch.active?"Deactivate":"Activate"}</button></>}{onDelete && <button className="danger-link" type="button" onClick={() => onDelete("branches", branch.id, branch.name)}>Delete</button>}</div>)}
        </div>
      </Panel>
      <Panel title="Tax rates" sub="VAT defaults for services and new charges" action={canEdit ? "+ Add tax rate" : undefined} onAction={onNewTaxRate}>
        <div className="record-list">
          {data.taxRates.map((tax) => <div key={tax.id}><span><b>{tax.code} · {tax.rate}%</b><small>{label(tax.category)} · from {tax.effectiveFrom}</small></span>{canEdit&&<button className="link-button" onClick={()=>onEditTaxRate(tax)}>Edit</button>}{onDelete && <button className="danger-link" type="button" onClick={() => onDelete("tax-rates", tax.id, tax.code)}>Delete</button>}</div>)}
        </div>
        <Detail label="Currencies" value={data.currencies.join(" · ")} />
      </Panel>
      <Panel title="Agents" sub="Commission partners used across shipments" action={canEdit ? "+ Add agent" : undefined} onAction={onNewAgent}>
        <div className="record-list">
          {data.agents.map((agent) => <div key={agent.id}>
            <span><b>{agent.name}</b><small>{[agent.phone, agent.email].filter(Boolean).join(" · ") || "No contact details"}</small></span>
            <Tag text={agent.active ? "ACTIVE" : "INACTIVE"} />
            {canEdit && <><button className="link-button" onClick={() => onEditAgent(agent)}>Edit</button><button className="danger-link" onClick={() => onToggleAgent(agent)}>{agent.active ? "Deactivate" : "Activate"}</button></>}
          </div>)}
          {!data.agents.length && <p className="empty-inline">No agents recorded yet.</p>}
        </div>
      </Panel>
    </div>
  );
}

function CostsReports({ session, viewStateKey }: { session: Session; viewStateKey: string }) {
  const [filters, setFilters, filtersLoaded] = usePersistedViewState(viewStateKey, { fromDate: "", toDate: "", agent: "" });
  const { fromDate, toDate, agent } = filters;
  const [report, setReport] = useState<InvoiceProfitReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  useEffect(() => {
    if (!filtersLoaded) return;
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    void api.invoiceCommissionReport(session, { fromDate, toDate, agent }).then((value) => {
      if (requestId.current === id) setReport(value);
    }).catch((reason: unknown) => {
      if (requestId.current === id) setError(message(reason));
    }).finally(() => {
      if (requestId.current === id) setLoading(false);
    });
    return () => { requestId.current += 1; };
  }, [session, fromDate, toDate, agent, filtersLoaded]);
  const downloadCsv = () => {
    if (!report) return;
    const rows = [
      ["Customer invoice / line", "Vendor invoice reference", "Invoice date", "Customer", "Agents", "Container count", "Vendor invoice total AED", "Customer invoice total AED", "Total profit AED", "Agent commission AED", "Company pure profit AED", "Buying price / unit AED", "Selling price / unit AED", "Commission / CNT AED", "Agent commission breakdown"],
      ...report.items.flatMap((item) => [
        [item.invoiceNumber, item.vendorInvoiceNumbers.join("; ") || "Not linked", item.invoiceDate, item.customerName, item.agentNames.join("; ") || (item.commissionAed === null ? "Not recorded" : "No agent"), String(item.containerCount), item.buyingCostAed ?? "Not recorded", item.salesRevenueAed, item.grossProfitAed ?? "Not recorded", item.commissionAed ?? "Not recorded", item.companyPureProfitAed ?? "Not recorded", "", "", "", item.agentCommissions.map((entry) => `${entry.agentName}: AED ${entry.commissionAed}`).join("; ")],
        ...item.lines.map((line) => [`${item.invoiceNumber} · ${line.serviceName}`, item.vendorInvoiceNumbers.join("; ") || "Not linked", item.invoiceDate, item.customerName, line.agentCommissions.map((entry) => entry.agentName).join("; ") || (line.agentCommissionAed === null ? "Not recorded" : "No agent"), String(line.quantity), line.buyingCostAed ?? "Not recorded", line.salesRevenueAed, line.grossProfitAed ?? "Not recorded", line.agentCommissionAed ?? "Not recorded", line.companyPureProfitAed ?? "Not recorded", line.buyingPricePerContainerAed ?? "Not recorded", line.sellingPricePerContainerAed, line.commissionPerContainerAed ?? "Not recorded", line.agentCommissions.map((entry) => `${entry.agentName}: AED ${entry.commissionPerContainerAed}/CNT · AED ${entry.totalCommissionAed}`).join("; ")]),
      ]),
      [`Filtered totals${report.totals.incompleteBuyingCostInvoiceCount || report.totals.incompleteCommissionInvoiceCount ? " · INCOMPLETE (known amounts only)" : ""}`, "", "", "", "", String(report.totals.containerCount), report.totals.buyingCostAed, report.totals.salesRevenueAed, report.totals.grossProfitAed, report.totals.commissionAed, report.totals.companyPureProfitAed],
      [],
      ["Agent summary", "Invoices", "Containers", "Commission earned AED", "Company pure profit AED"],
      ...report.byAgent.map((item) => [item.agentName, String(item.invoiceCount), String(item.containerCount), item.commissionAed ?? "Not recorded", item.companyPureProfitAed ?? "Not recorded"]),
    ];
    const csv = rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "costs-agent-profit-report.csv";
    link.click();
    URL.revokeObjectURL(url);
  };
  const formatMoney = (value: string | null) => value === null ? "Not recorded" : money.format(Number(value));
  const grossProfitIncomplete = Boolean(report?.totals.incompleteBuyingCostInvoiceCount);
  const totalsIncomplete = Boolean(grossProfitIncomplete || report?.totals.incompleteCommissionInvoiceCount);
  return <div className="agent-profit-report costs-report-view">
    <Panel title="Costs Reports" sub="Customer invoice total minus linked vendor invoice totals and agent commission · AED">
      <div className="agent-profit-filters">
        <Field label="Customer invoice date from"><input type="date" value={fromDate} onChange={(event) => setFilters((state) => ({ ...state, fromDate: event.target.value }))} /></Field>
        <Field label="Customer invoice date to"><input type="date" value={toDate} onChange={(event) => setFilters((state) => ({ ...state, toDate: event.target.value }))} /></Field>
        <Field label="Agent"><select value={agent} onChange={(event) => setFilters((state) => ({ ...state, agent: event.target.value }))}><option value="">All agents</option><option value="__none__">No agent</option><option value="__unrecorded__">Commission not recorded</option>{report?.agents.map((item) => <option key={item.id} value={item.id}>{item.name}{item.active ? "" : " · Inactive"}</option>)}</select></Field>
        <button type="button" className="soft" onClick={downloadCsv} disabled={!report?.items.length}>Export CSV</button>
      </div>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {loading && <p className="muted" role="status">Updating report…</p>}
      {report && <>
        {totalsIncomplete && <p className="form-help" role="status">Profit totals are incomplete: {report.totals.incompleteBuyingCostInvoiceCount} invoice(s) are missing vendor invoice totals and {report.totals.incompleteCommissionInvoiceCount} are missing commission records. Missing values are shown as “Not recorded”; totals below include known amounts only.</p>}
        <div className="metric-grid agent-profit-metrics costs-report-summary-metrics">
          <Metric label="Pure profit" value={money.format(Number(report.totals.companyPureProfitAed))} note="Total profit minus agent commission" good={Number(report.totals.companyPureProfitAed) >= 0} />
          <Metric label="Agent commission" value={money.format(Number(report.totals.commissionAed))} note="Per container × quantity" />
          <Metric label="Total profit" value={money.format(Number(report.totals.grossProfitAed))} note="Customer invoice total minus vendor invoice total" />
        </div>
        <div className="activity-table-scroll agent-profit-table-scroll"><table className="activity-table agent-profit-table costs-report-table"><thead><tr><th>Customer invoice</th><th>Vendor invoice</th><th>Date</th><th>Customer</th><th>Agents</th><th>Containers</th><th>Vendor invoice total</th><th>Customer invoice total</th><th>Total profit</th><th>Agent commission</th><th>Company pure profit</th></tr></thead><tbody>
          {report.items.map((item) => <Fragment key={item.invoiceId}>
            <tr className="cost-report-invoice-row"><td><b>{item.invoiceNumber}</b>{item.lines.length > 0 && <details className="cost-report-line-details"><summary>Service breakdown</summary><div className="cost-report-line-scroll"><table><thead><tr><th>Line</th><th>Qty</th><th>Buying / unit</th><th>Selling / unit</th><th>Gross margin</th><th>Agent commission / CNT</th><th>Total commission</th><th>Pure profit</th></tr></thead><tbody>{item.lines.map((line) => <tr key={line.invoiceLineId}><td>{line.serviceName}{line.agentCommissions.length > 0 && <small className="agent-line-commissions">{line.agentCommissions.map((entry) => `${entry.agentName}: ${formatMoney(entry.commissionPerContainerAed)} / CNT`).join(" · ")}</small>}</td><td>{line.quantity}</td><td>{formatMoney(line.buyingPricePerContainerAed)}</td><td>{formatMoney(line.sellingPricePerContainerAed)}</td><td>{formatMoney(line.grossProfitAed)}</td><td>{formatMoney(line.commissionPerContainerAed)}</td><td>{formatMoney(line.agentCommissionAed)}</td><td>{formatMoney(line.companyPureProfitAed)}</td></tr>)}</tbody></table></div></details>}</td><td>{item.vendorInvoiceNumbers.join(", ") || "Not linked"}</td><td>{item.invoiceDate}</td><td>{item.customerName}</td><td>{item.agentNames.join(", ") || (item.commissionAed === null ? "Not recorded" : "No agent")}</td><td>{item.containerCount}</td><td>{formatMoney(item.buyingCostAed)}</td><td>{formatMoney(item.salesRevenueAed)}</td><td>{formatMoney(item.grossProfitAed)}</td><td>{formatMoney(item.commissionAed)}</td><td>{formatMoney(item.companyPureProfitAed)}</td></tr>
          </Fragment>)}
          {!report.items.length && <tr><td colSpan={11}>No invoices match these filters.</td></tr>}
        </tbody><tfoot><tr><th colSpan={5}>Filtered totals{totalsIncomplete ? " · INCOMPLETE (known amounts only)" : ""}</th><th>{report.totals.containerCount}</th><th>{money.format(Number(report.totals.buyingCostAed))}</th><th>{money.format(Number(report.totals.salesRevenueAed))}</th><th>{money.format(Number(report.totals.grossProfitAed))}</th><th>{money.format(Number(report.totals.commissionAed))}</th><th>{money.format(Number(report.totals.companyPureProfitAed))}</th></tr></tfoot></table></div>
        <h2>Agent breakdown</h2>
        <div className="activity-table-scroll agent-profit-table-scroll"><table className="activity-table agent-profit-table"><thead><tr><th>Agent</th><th>Total containers</th><th>Agent commission</th><th>Pure profit</th></tr></thead><tbody>
          {report.byAgent.map((item) => <tr key={item.agentId ?? item.agentName}><td><b>{item.agentName}</b></td><td>{item.containerCount}</td><td>{formatMoney(item.commissionAed)}</td><td>{formatMoney(item.companyPureProfitAed)}</td></tr>)}
          {!report.byAgent.length && <tr><td colSpan={4}>No agent commissions recorded for this period.</td></tr>}
        </tbody></table></div>
      </>}
    </Panel>
  </div>;
}

function ActivityLogs({ session, users, viewStateKey }: { session: Session; users: ManagedUser[]; viewStateKey: string }) {
  const [viewState, setViewState, viewStateLoaded] = usePersistedViewState(viewStateKey, {
    search: "", actionFilter: "all", entityFilter: "all", actorFilter: "all",
    fromDate: "", toDate: "", pageSize: 10, currentPage: 1,
  });
  const { search, actionFilter, entityFilter, actorFilter, fromDate, toDate, pageSize, currentPage } = viewState;
  const updateViewState = <K extends keyof typeof viewState>(key: K, value: (typeof viewState)[K]) =>
    setViewState((state) => ({ ...state, [key]: value }));
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const lastDebouncedSearch = useRef("");
  const actionTypes = ["created", "updated", "deleted", "login", "logout", "other"];
  const entityTypes = ["job", "invoice", "customers", "vendors", "vendor_bill", "vendor_bills", "vendor_bill_lines", "invoice_lines", "shipments", "job_services", "containers", "job_charges", "services", "tax_rates", "branches", "ports", "auth"];
  const hasFilters = Boolean(search || actionFilter !== "all" || entityFilter !== "all" || actorFilter !== "all" || fromDate || toDate);
  useEffect(() => {
    if (lastDebouncedSearch.current === search) return;
    const timeout = window.setTimeout(() => {
      lastDebouncedSearch.current = search;
      setDebouncedSearch(search);
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [search]);
  useEffect(() => {
    if (viewStateLoaded) setDebouncedSearch(search);
  }, [viewStateLoaded]);
  const clearFilters = () => {
    setViewState((state) => ({ ...state, search: "", actionFilter: "all", entityFilter: "all", actorFilter: "all", fromDate: "", toDate: "", currentPage: 1 }));
  };
  return (
    <Panel title="Activity log" sub="Review company changes">
      <div className="activity-filters">
        <label className="activity-search">Search activity<input type="search" value={search} onChange={(event) => setViewState((state) => ({ ...state, search: event.target.value, currentPage: 1 }))} placeholder="Search actions or record types" /></label>
        <label>Action<select value={actionFilter} onChange={(event) => setViewState((state) => ({ ...state, actionFilter: event.target.value, currentPage: 1 }))}><option value="all">All actions</option>{actionTypes.map((action) => <option key={action} value={action}>{({ login: "Logged in", logout: "Logged out" } as Record<string, string>)[action] ?? action[0].toUpperCase() + action.slice(1)}</option>)}</select></label>
        <label>Record type<select value={entityFilter} onChange={(event) => setViewState((state) => ({ ...state, entityFilter: event.target.value, currentPage: 1 }))}><option value="all">All records</option><option value="jobs">Jobs</option><option value="invoices">Invoices</option><option value="costs">Costs</option><option value="masters">Masters</option><option value="other">Other activity</option><optgroup label="Individual record types">{entityTypes.map((entity) => <option key={entity} value={entity}>{activityRecordTypeLabel(entity)}</option>)}</optgroup></select></label>
        <label>Changed by<select value={actorFilter} onChange={(event) => setViewState((state) => ({ ...state, actorFilter: event.target.value, currentPage: 1 }))}><option value="all">Everyone</option>{users.map((item) => <option key={item.id} value={item.id}>{item.name || item.email}</option>)}</select></label>
        <label>From<input type="date" value={fromDate} onChange={(event) => setViewState((state) => ({ ...state, fromDate: event.target.value, currentPage: 1 }))} /></label>
        <label>To<input type="date" value={toDate} onChange={(event) => setViewState((state) => ({ ...state, toDate: event.target.value, currentPage: 1 }))} /></label>
        {hasFilters && <button className="soft activity-clear" onClick={clearFilters}>Clear filters</button>}
      </div>
      {viewStateLoaded ? <ActivityResults
        key={`${actionFilter}|${entityFilter}|${actorFilter}|${fromDate}|${toDate}|${debouncedSearch}`}
        session={session}
        users={users}
        currentPage={currentPage}
        onCurrentPageChange={(value) => updateViewState("currentPage", value)}
        pageSize={pageSize}
        onPageSizeChange={(value) => setViewState((state) => ({ ...state, pageSize: value, currentPage: 1 }))}
        actionFilter={actionFilter}
        entityFilter={entityFilter}
        actorFilter={actorFilter}
        fromDate={fromDate}
        toDate={toDate}
        search={debouncedSearch}
      /> : <p className="empty-panel">Restoring your activity view…</p>}
    </Panel>
  );
}

const ActivityResults = memo(function ActivityResults({
  session, users, currentPage, onCurrentPageChange, pageSize, onPageSizeChange, actionFilter, entityFilter, actorFilter, fromDate, toDate, search,
}: {
  session: Session; users: ManagedUser[]; currentPage: number; onCurrentPageChange(value: number): void; pageSize: number; onPageSizeChange(value: number): void;
  actionFilter: string; entityFilter: string; actorFilter: string; fromDate: string; toDate: string; search: string;
}) {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const userNames = new Map(users.map((item) => [item.id, item.name || item.email]));
  const localDateBoundary = (date: string, endOfDay = false) => date
    ? new Date(`${date}T${endOfDay ? "23:59:59.999" : "00:00:00"}`).toISOString()
    : undefined;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const pageWindowStart = Math.max(1, Math.min(currentPage - 2, pageCount - 4));
  const visiblePages = Array.from({ length: Math.min(5, pageCount) }, (_, index) => pageWindowStart + index);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    void api.auditLogs(session, {
      page: currentPage, pageSize,
      action: actionFilter === "all" ? undefined : actionFilter,
      entityType: entityFilter === "all" ? undefined : entityFilter,
      actorUserId: actorFilter === "all" ? undefined : actorFilter,
      fromDate: localDateBoundary(fromDate),
      toDate: localDateBoundary(toDate, true),
      search: search.trim() || undefined,
    }).then((result) => {
      if (!active) return;
      setLogs(result.items);
      setTotal(result.total);
    }).catch((reason: unknown) => {
      if (active) setLoadError(message(reason));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [session, currentPage, pageSize, actionFilter, entityFilter, actorFilter, fromDate, toDate, search, refreshKey]);
  useEffect(() => {
    if (currentPage > pageCount) onCurrentPageChange(pageCount);
  }, [currentPage, pageCount, onCurrentPageChange]);

  const displayValue = (value: unknown) => {
    if (value === null || value === undefined || value === "") return "—";
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
  };
  const renderEventRow = (entry: AuditLog) => {
    const details = entry.details ?? {};
    const changes = details.changes;
    const fields = changes && typeof changes === "object" && !Array.isArray(changes) ? Object.entries(changes as Record<string, unknown>) : [];
    const snapshot = (details.after ?? details.before) as Record<string, unknown> | undefined;
    const recognizable = ["jobNumber", "invoiceNumber", "vendorInvoiceNumber", "companyName", "legalName", "email", "name", "code"]
      .map((key) => details[key] ?? snapshot?.[key]).find((value) => typeof value === "string" && value.trim());
    const title = typeof recognizable === "string" ? recognizable : `${label(entry.entityType)} · ${entry.entityId.slice(0, 8)}`;
    const actionKind = entry.action.toLowerCase().endsWith("_deleted") ? "deleted" : entry.action.toLowerCase().endsWith("_created") ? "created" : entry.action.toLowerCase().endsWith("_updated") ? "updated" : "other";
    const summaryRows = [
      ...Object.entries(details).filter(([key]) => key !== "before" && key !== "after" && key !== "changes"),
      ...(snapshot ? Object.entries(snapshot).filter(([key]) => !["id", "company_id", "created_at", "updated_at"].includes(key)).slice(0, 8) : []),
    ];
    return <tr key={entry.id}>
      <td><time dateTime={entry.createdAt}>{new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(entry.createdAt))}</time></td>
      <td><span className={`activity-badge activity-${actionKind}`}>{label(entry.action)}</span></td>
      <td><strong>{title}</strong></td>
      <td><span className={`activity-record-type activity-record-${entry.entityType.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`}>{activityRecordTypeLabel(entry.entityType)}</span></td>
      <td>{userNames.get(entry.actorUserId) ?? "Former or unknown user"}</td>
      <td>{fields.length > 0 || summaryRows.length > 0 ? <details className="activity-details">
        <summary>{fields.length ? `${fields.length} field${fields.length === 1 ? "" : "s"} changed` : "View details"}</summary>
        {fields.length > 0 ? <dl className="activity-change-list">{fields.map(([field, value]) => {
          const pair = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
          return <div key={field}><dt>{label(field)}</dt><dd><span>{displayValue(pair.before)}</span><b aria-hidden="true">→</b><span>{displayValue(pair.after)}</span></dd></div>;
        })}</dl> : <dl className="activity-change-list">{summaryRows.map(([key, value]) => <div key={key}><dt>{label(key)}</dt><dd>{displayValue(value)}</dd></div>)}</dl>}
      </details> : <span className="muted">No detail recorded</span>}</td>
    </tr>;
  };

  if (loading && logs.length === 0) return <div className="activity-loading">Loading activity…</div>;
  if (loadError) return <div className="error-banner" role="alert">{loadError}</div>;
  if (!loading && total === 0) return <div className="empty-panel">No activity has been recorded yet.</div>;
  if (!loading && logs.length === 0) return <div className="empty-panel">No changes match these filters. Adjust your search or clear the filters.</div>;
  return <section className="activity-results" aria-busy={loading}>
    {loading && <div className="activity-table-loading">Updating results…</div>}
    <div className="activity-table-toolbar"><label className="activity-page-size">Rows per page<select value={pageSize} onChange={(event) => onPageSizeChange(Number(event.target.value))}><option value={10}>10</option><option value={20}>20</option><option value={50}>50</option><option value={100}>100</option></select></label><button className="soft activity-refresh" onClick={() => setRefreshKey((key) => key + 1)}>Refresh activity</button></div>
    <div className="activity-table-scroll"><table className="activity-table"><thead><tr><th>Date and time</th><th>Action</th><th>Record</th><th>Record type</th><th>Changed by</th><th>Change details</th></tr></thead><tbody>{logs.map(renderEventRow)}</tbody></table></div>
    <nav className="activity-pagination" aria-label="Activity log pages">
      <span>Showing {Math.min(total, (currentPage - 1) * pageSize + 1)}–{Math.min(total, currentPage * pageSize)} of {total}</span>
      <div className="activity-page-buttons"><button className="soft" disabled={loading || currentPage <= 1} onClick={() => onCurrentPageChange(Math.max(1, currentPage - 1))}>Previous</button>{visiblePages.map((page) => <button key={page} className={page === currentPage ? "activity-page-current" : "soft"} aria-current={page === currentPage ? "page" : undefined} disabled={loading} onClick={() => onCurrentPageChange(page)}>{page}</button>)}<button className="soft" disabled={loading || currentPage >= pageCount} onClick={() => onCurrentPageChange(Math.min(pageCount, currentPage + 1))}>Next</button></div>
    </nav>
  </section>;
});

function Users({
  users,
  currentUserId,
  canManageOwners,
  onNew,
  onEdit,
  onToggle,
}: {
  users: ManagedUser[];
  currentUserId: string;
  canManageOwners: boolean;
  onNew(): void;
  onEdit(user: ManagedUser): void;
  onToggle(user: ManagedUser): void;
}) {
  return (
    <Panel
      title="Portal users"
      sub={`${users.length} company account${users.length === 1 ? "" : "s"}`}
      action="+ Add user"
      onAction={onNew}
    >
      <p className="form-help">
        Owners, administrators and operations users can create accounts, assign
        non-owner roles and suspend access. Only an owner can grant or change owner access.
      </p>
      <div className="user-table">
        <div className="user-row heading">
          <span>User</span>
          <span>Role</span>
          <span>Last sign-in</span>
          <span>Status</span>
          <span>Actions</span>
        </div>
        {users.map((user) => (
          <div className="user-row" key={user.id}>
            <span>
              <b>{user.name}</b>
              <small>
                {user.email}
                {user.id === currentUserId ? " · You" : ""}
              </small>
            </span>
            <Tag text={label(user.role)} />
            <span>
              {user.lastSignInAt
                ? new Date(user.lastSignInAt).toLocaleString()
                : "Never"}
            </span>
            <Tag text={user.active ? "ACTIVE" : "INACTIVE"} />
            <span className="service-actions">
              {(canManageOwners || user.role !== "OWNER") && (
                <button className="link-button" onClick={() => onEdit(user)}>
                  Edit
                </button>
              )}
              {user.id !== currentUserId &&
                (canManageOwners || user.role !== "OWNER") && (
                  <button
                    className="danger-link"
                    onClick={() => onToggle(user)}
                  >
                    {user.active ? "Deactivate" : "Activate"}
                  </button>
                )}
            </span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

function CustomerDialog({
  initial,
  currencies,
  close,
  save,
  loading = false,
  error,
}: {
  initial: Customer | null;
  currencies: string[];
  close(): void;
  save(v: SaveCustomer): void;
  loading?: boolean;
  error?: string;
}) {
  return (
    <Modal title={initial ? "Edit customer" : "Create customer"} close={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const d = new FormData(event.currentTarget);
          save({
            name: String(d.get("name")),
            trn: nullable(d, "trn"),
            vatNumber: nullable(d, "vatNumber"),
            email: nullable(d, "email"),
            phone: nullable(d, "phone"),
            billingAddress: nullable(d, "address"),
            defaultCurrency: String(d.get("currency")),
            paymentTermsDays: Number(d.get("terms")),
            active: initial?.active ?? true,
          });
        }}
      >
        <div className="auto-number">
          <span>Customer ID</span>
          <b>{initial?.code || "Created automatically"}</b>
          <small>
            {initial
              ? "This permanent customer ID cannot be changed."
              : "The next CST/YYYY/00000 reference is assigned when you save."}
          </small>
        </div>
        <Field label="Company name">
          <input name="name" required defaultValue={initial?.name} />
        </Field>
        <div className="two">
          <Field label="TRN number">
            <input
              name="trn"
              maxLength={32}
              defaultValue={initial?.trn || ""}
            />
            <small className="input-help">Customer Tax Registration Number.</small>
          </Field>
          <Field label="VAT number">
            <input
              name="vatNumber"
              maxLength={32}
              defaultValue={initial?.vatNumber || ""}
            />
          </Field>
        </div>
        <Field label="Billing email">
          <input name="email" type="email" defaultValue={initial?.email || ""} />
        </Field>
        <Field label="Billing address">
          <input name="address" defaultValue={initial?.billingAddress || ""} />
        </Field>
        <div className="two">
          <Field label="Phone">
            <input name="phone" defaultValue={initial?.phone || ""} />
          </Field>
          <Field label="Currency">
            <select
              name="currency"
              defaultValue={initial?.defaultCurrency || "USD"}
            >
              {currencies.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Payment terms (days)">
          <input
            name="terms"
            type="number"
            min="0"
            max="365"
            defaultValue={initial?.paymentTermsDays ?? 0}
          />
        </Field>
        {error && <p className="error-banner" role="alert">{error}</p>}
        <FormButtons label="Save customer" close={close} loading={loading} />
      </form>
    </Modal>
  );
}

function JobEditor({
  initial,
  data,
  session,
  updateMasters,
  draftOwner,
  close,
  save,
}: {
  initial: JobDetail | null;
  data: MasterData;
  session: Session;
  updateMasters(update: (current: MasterData) => MasterData): void;
  draftOwner: string;
  close(): void;
  save(v: SaveJob): Promise<boolean>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [masterDialog, setMasterDialog] = useState<"customerId" | "branchId" | "pol" | "tp" | "pod" | "service" | null>(null);
  const [masterSaving, setMasterSaving] = useState(false);
  const [masterError, setMasterError] = useState("");
  const masterSavingRef = useRef(false);
  const [pendingSelection, setPendingSelection] = useState<{ field: NonNullable<typeof masterDialog>; id: string } | null>(null);
  const restoredDraftOwner = useRef<string | null>(null);
  const [serviceIds, setServiceIds] = useState(
    initial?.services.map((s) => s.id) ?? [],
  );
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [detectedContainers, setDetectedContainers] = useState(
    initial?.containers.length ?? 0,
  );

  useEffect(() => {
    if (initial || !formRef.current || restoredDraftOwner.current === draftOwner) return;
    restoredDraftOwner.current = draftOwner;
    const draft = readJobFormDraft(draftOwner);
    if (!draft) return;
    for (const [name, value] of Object.entries(draft.values)) {
      const control = formRef.current.elements.namedItem(name);
      if (control && "value" in control) control.value = value;
    }
    const availableServices = new Set(
      data.services.map((service) => service.id),
    );
    setServiceIds(draft.serviceIds.filter((id) => availableServices.has(id)));
    setDraftSavedAt(draft.savedAt);
    const detected = parseContainerManifest(
      draft.values.containerNumbers ?? "",
    ).length;
    setDetectedContainers(detected);
    const countInput = formRef.current.elements.namedItem(
      "count",
    ) as HTMLInputElement | null;
    if (countInput && detected) countInput.value = String(detected);
  }, [data.services, draftOwner, initial]);

  function persistDraft(form: HTMLFormElement, nextServiceIds = serviceIds) {
    if (initial) return;
    const values = Object.fromEntries(
      Array.from(new FormData(form).entries()).flatMap(([name, value]) =>
        typeof value === "string" ? [[name, value]] : [],
      ),
    );
    setDraftSavedAt(
      saveJobFormDraft(draftOwner, values, nextServiceIds).savedAt,
    );
  }

  function toggleService(id: string, checked: boolean) {
    const next = checked
      ? [...new Set([...serviceIds, id])]
      : serviceIds.filter((item) => item !== id);
    setServiceIds(next);
    if (formRef.current) persistDraft(formRef.current, next);
  }

  useEffect(() => {
    if (!pendingSelection || !formRef.current) return;
    const { field, id } = pendingSelection;
    if (field === "service") {
      if (!data.services.some((service) => service.id === id)) return;
      toggleService(id, true);
    } else {
      const control = formRef.current.elements.namedItem(field);
      if (!(control instanceof HTMLSelectElement) || !Array.from(control.options).some((option) => option.value === id)) return;
      control.value = id;
      persistDraft(formRef.current);
    }
    setPendingSelection(null);
  }, [pendingSelection, data]);

  function openMaster(field: NonNullable<typeof masterDialog>) {
    setMasterError("");
    setMasterDialog(field);
  }

  function closeMaster() {
    if (!masterSavingRef.current) setMasterDialog(null);
  }

  async function createMaster<T extends { id: string }>(work: () => Promise<T>, update: (current: MasterData, value: T) => MasterData) {
    if (!masterDialog || masterSavingRef.current) return;
    masterSavingRef.current = true;
    setMasterSaving(true);
    setMasterError("");
    try {
      const value = await work();
      updateMasters((current) => update(current, value));
      setPendingSelection({ field: masterDialog, id: value.id });
      setMasterDialog(null);
    } catch (reason) {
      setMasterError(message(reason));
    } finally {
      masterSavingRef.current = false;
      setMasterSaving(false);
    }
  }

  function discardDraft() {
    clearJobFormDraft(draftOwner);
    formRef.current?.reset();
    setServiceIds([]);
    setDraftSavedAt(null);
    setDetectedContainers(0);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const d = new FormData(event.currentTarget);
    const containerManifest = String(d.get("containerNumbers") || "");
    const containerNumbers = parseContainerManifest(containerManifest);
    if (containerManifest.trim() && !containerNumbers.length) {
      const input = event.currentTarget.elements.namedItem(
        "containerNumbers",
      ) as HTMLTextAreaElement | null;
      input?.setCustomValidity(
        "No valid container numbers found. Use four letters followed by seven digits, for example DOLU2008497.",
      );
      input?.reportValidity();
      return;
    }
    setSubmitting(true);
    void save({
      customerId: String(d.get("customerId")),
      branchId: String(d.get("branchId")),
      transportMode: String(d.get("mode")) as SaveJob["transportMode"],
      status: String(d.get("status")) as SaveJob["status"],
      plannedContainerType: String(d.get("equipment")),
      plannedContainerCount: Number(d.get("count")),
      polId: String(d.get("pol")),
      podId: String(d.get("pod")),
      transshipmentPortId: nullable(d, "tp"),
      vessel: nullable(d, "vessel"),
      voyage: nullable(d, "voyage"),
      sailedDate: nullable(d, "sailedDate"),
      originPort: nullable(d, "originPort"),
      placeOfDelivery: nullable(d, "placeOfDelivery"),
      shipper: nullable(d, "shipper"),
      consignee: nullable(d, "consignee"),
      notifyName: nullable(d, "notifyName"),
      commodity: nullable(d, "commodity"),
      salesPerson: nullable(d, "salesPerson"),
      customerReference: nullable(d, "customerReference"),
      packageCount: nullableNumber(d, "packageCount"),
      weightKg: weightInKg(d, "weightKg", "weightUnit"),
      volumeCbm: nullableNumber(d, "volumeCbm"),
      chargeableWeightKg: weightInKg(
        d,
        "chargeableWeightKg",
        "chargeableWeightUnit",
      ),
      customsDocReference: nullable(d, "customsDocReference"),
      shipmentTerms: nullable(d, "shipmentTerms"),
      hbl: nullable(d, "hbl"),
      mbl: nullable(d, "mbl"),
      containerNumbers,
      serviceIds,
    }).then((success) => {
      if (success && !initial) clearJobFormDraft(draftOwner);
      if (!success) setSubmitting(false);
    }).catch(() => {
      setSubmitting(false);
    });
  }
  const form = (
    <form
      ref={formRef}
      className="job-form"
      onChange={(event) => {
        const target = event.target as HTMLInputElement | HTMLTextAreaElement;
        if (target.name === "containerNumbers") {
          const detected = parseContainerManifest(target.value).length;
          setDetectedContainers(detected);
          const countInput = event.currentTarget.elements.namedItem(
            "count",
          ) as HTMLInputElement | null;
          if (countInput && detected) countInput.value = String(detected);
        }
        if (target.type !== "checkbox") persistDraft(event.currentTarget);
      }}
      onSubmit={submit}
    >
      {!initial && (
        <div className="draft-notice" role="status">
          <span>
            {draftSavedAt
              ? `Draft saved in this browser at ${new Date(draftSavedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
              : "Your entries will be saved automatically in this browser."}
          </span>
          {draftSavedAt && (
            <button type="button" onClick={discardDraft}>
              Discard draft
            </button>
          )}
        </div>
      )}
      <div className="auto-number">
        <span>Job reference</span>
        <b>{initial?.jobNumber || "Created automatically"}</b>
        <small>
          {initial
            ? "Assigned automatically and cannot be changed."
            : "The next reference will be assigned when you save this job."}
        </small>
      </div>
      <FormSection title="Customer and route" note="Billing party and movement">
        <div className="two">
          <div className="job-master-field"><Field label="Customer">
            <select
              name="customerId"
              required
              defaultValue={initial?.customerId}
            >
              <option value="">Select customer</option>
              {data.customers
                .filter((c) => c.active || c.id === initial?.customerId)
                .map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.name} · {c.code}
                  </option>
                ))}
            </select>
          </Field><button className="link-button job-master-add" type="button" onClick={() => openMaster("customerId")}>+ Add customer</button></div>
          <div className="job-master-field"><Field label="Branch">
            <select
              name="branchId"
              required
              defaultValue={initial?.branchId || data.branches[0]?.id}
            >
              {data.branches
                .filter((b) => b.active || b.id === initial?.branchId)
                .map((b) => (
                  <option value={b.id} key={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </Field><button className="link-button job-master-add" type="button" onClick={() => openMaster("branchId")}>+ Add branch</button></div>
        </div>
        <div className="route-fields">
          <div className="job-master-field"><Field label="POL">
            <PortSelect
              name="pol"
              ports={data.ports}
              initial={initial?.polId}
            />
          </Field><button className="link-button job-master-add" type="button" onClick={() => openMaster("pol")}>+ Add port</button></div>
          <div className="job-master-field"><Field label="Transshipment port">
            <PortSelect
              name="tp"
              ports={data.ports}
              initial={initial?.transshipmentPortId || ""}
              optional
            />
          </Field><button className="link-button job-master-add" type="button" onClick={() => openMaster("tp")}>+ Add port</button></div>
          <div className="job-master-field"><Field label="POD">
            <PortSelect
              name="pod"
              ports={data.ports}
              initial={initial?.podId}
            />
          </Field><button className="link-button job-master-add" type="button" onClick={() => openMaster("pod")}>+ Add port</button></div>
        </div>
        <div className="two">
          <Field label="Origin port">
            <input
              name="originPort"
              maxLength={160}
              defaultValue={initial?.originPort || ""}
            />
          </Field>
          <Field label="Place of delivery">
            <input
              name="placeOfDelivery"
              maxLength={200}
              defaultValue={initial?.placeOfDelivery || ""}
            />
          </Field>
        </div>
      </FormSection>
      <FormSection
        title="Transport and references"
        note="Vessel, dates and documents"
      >
        <div className="three">
          <Field label="Mode">
            <select name="mode" defaultValue={initial?.transportMode || "SEA"}>
              {["SEA", "AIR", "ROAD", "MULTIMODAL"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
          <Field label="Status">
            <select name="status" defaultValue={initial?.status || "DRAFT"}>
              {[
                "DRAFT",
                "OPEN",
                "COMPLETED",
                "READY_TO_INVOICE",
                "CANCELLED",
              ].map((v) => (
                <option value={v} key={v}>
                  {label(v)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Sailed date">
            <input
              name="sailedDate"
              type="date"
              defaultValue={initial?.sailedDate || ""}
            />
          </Field>
        </div>
        <div className="two">
          <Field label="Vessel">
            <input
              name="vessel"
              maxLength={160}
              defaultValue={initial?.vessel || ""}
            />
          </Field>
          <Field label="Voyage">
            <input
              name="voyage"
              maxLength={80}
              defaultValue={initial?.voyage || ""}
            />
          </Field>
          <Field label="Customer reference">
            <input
              name="customerReference"
              maxLength={120}
              defaultValue={initial?.customerReference || ""}
            />
          </Field>
          <Field label="Sales person">
            <input
              name="salesPerson"
              maxLength={160}
              defaultValue={initial?.salesPerson || ""}
            />
          </Field>
          <Field label="HBL">
            <input
              name="hbl"
              maxLength={100}
              defaultValue={initial?.hbl || ""}
            />
          </Field>
          <Field label="MBL">
            <input
              name="mbl"
              maxLength={100}
              defaultValue={initial?.mbl || ""}
            />
          </Field>
          <Field label="Customs document reference">
            <input
              name="customsDocReference"
              maxLength={160}
              defaultValue={initial?.customsDocReference || ""}
            />
          </Field>
          <Field label="Terms of shipment">
            <input
              name="shipmentTerms"
              maxLength={80}
              placeholder="PREPAID"
              defaultValue={initial?.shipmentTerms || ""}
            />
          </Field>
        </div>
      </FormSection>
      <FormSection title="Parties" note="Shipment parties shown on the invoice">
        <div className="two">
          <Field label="Shipper">
            <input
              name="shipper"
              maxLength={200}
              defaultValue={initial?.shipper || ""}
            />
          </Field>
          <Field label="Consignee">
            <input
              name="consignee"
              maxLength={200}
              defaultValue={initial?.consignee || ""}
            />
          </Field>
          <Field label="Notify name">
            <input
              name="notifyName"
              maxLength={200}
              defaultValue={initial?.notifyName || ""}
            />
          </Field>
          <Field label="Commodity">
            <input
              name="commodity"
              maxLength={300}
              defaultValue={initial?.commodity || ""}
            />
          </Field>
        </div>
      </FormSection>
      <FormSection
        title="Cargo and equipment"
        note="Package totals and container plan"
      >
        <div className="three">
          <Field label="Package type / equipment">
            <select
              name="equipment"
              defaultValue={initial?.plannedContainerType || "20GP"}
            >
              {["20GP", "20SD", "40GP", "40HC", "45HC", "LCL"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
          <Field label="Number of containers">
            <input
              name="count"
              type="number"
              min="1"
              max="999"
              defaultValue={initial?.plannedContainerCount || 1}
            />
          </Field>
          <Field label="No. of packages (PKGS)">
            <input
              name="packageCount"
              type="number"
              min="0"
              step="1"
              defaultValue={initial?.packageCount ?? ""}
            />
          </Field>
          <WeightField
            label="Weight"
            name="weightKg"
            unitName="weightUnit"
            defaultValue={initial?.weightKg}
          />
          <Field label="Volume (CBM)">
            <input
              name="volumeCbm"
              type="number"
              min="0"
              step="0.001"
              defaultValue={initial?.volumeCbm ?? ""}
            />
          </Field>
          <WeightField
            label="Chargeable weight"
            name="chargeableWeightKg"
            unitName="chargeableWeightUnit"
            defaultValue={initial?.chargeableWeightKg}
          />
        </div>
        <Field label="Container manifest">
          <textarea
            name="containerNumbers"
            rows={5}
            placeholder="DOLU2008497 / 20SD   CRXU3126290 / 20SD"
            defaultValue={initial?.containers
              .map((container) => container.containerNumber)
              .join("\n")}
            onInput={(event) => event.currentTarget.setCustomValidity("")}
          />
          <small className="input-help">
            {detectedContainers
              ? `${detectedContainers} unique container${detectedContainers === 1 ? "" : "s"} detected. `
              : ""}
            Paste or update the complete container list. Existing seal numbers
            are preserved for container numbers that remain in the list.
          </small>
        </Field>
      </FormSection>
      <FormSection title="Services required" note="Select one or more services">
        <div className="service-picker-head">
          <div>
            <b>Job services</b>
            <small>
              Click a service card to select it. Charges are entered after
              saving the job.
            </small>
          </div>
          <div className="job-service-actions"><span>{serviceIds.length} selected</span><button className="link-button job-master-add" type="button" onClick={() => openMaster("service")}>+ Add service</button></div>
        </div>
        <div className="service-picker">
          {data.services
            .filter((s) => s.active || serviceIds.includes(s.id))
            .map((s) => {
              const selected = serviceIds.includes(s.id);
              return (
                <button
                  type="button"
                  aria-pressed={selected}
                  className={
                    selected ? "service-choice selected" : "service-choice"
                  }
                  key={s.id}
                  onClick={() => toggleService(s.id, !selected)}
                >
                  <i>{selected ? "✓" : "+"}</i>
                  <span>
                    <b>{s.name}</b>
                    <small>
                      {s.code} · Charged per {s.defaultUom}
                    </small>
                  </span>
                </button>
              );
            })}
        </div>
      </FormSection>
      {!serviceIds.length && (
        <p className="form-help validation-help">
          Select at least one service to continue.
        </p>
      )}
      <FormButtons
        label={initial ? "Update job" : "Create job"}
        close={close}
        disabled={!serviceIds.length}
        loading={submitting}
        loadingLabel={initial ? "Saving job…" : "Creating job…"}
      />
    </form>
  );
  const masterModal = masterDialog && createPortal(<InlineEditorContext.Provider value={false}>
    {masterDialog === "customerId" ? <CustomerDialog initial={null} currencies={data.currencies} close={closeMaster} loading={masterSaving} error={masterError} save={(input) => void createMaster(() => api.createCustomer(session, input), (current, value) => ({ ...current, customers: [...current.customers, value] }))} />
      : masterDialog === "branchId" ? <BranchDialog initial={null} close={closeMaster} loading={masterSaving} error={masterError} save={(input) => void createMaster(() => api.createBranch(session, input), (current, value) => ({ ...current, branches: [...current.branches, value] }))} />
      : masterDialog === "service" ? <ServiceDialog initial={null} data={data} close={closeMaster} loading={masterSaving} error={masterError} save={(input) => void createMaster(() => api.createService(session, input), (current, value) => ({ ...current, services: [...current.services, value] }))} />
      : <PortDialog initial={null} close={closeMaster} loading={masterSaving} error={masterError} save={(input) => void createMaster(() => api.createPort(session, input), (current, value) => ({ ...current, ports: [...current.ports, value] }))} />}
  </InlineEditorContext.Provider>, document.body);
  return <>{initial ? (
    <Modal title={`Edit ${initial.jobNumber}`} wide close={close}>
      {form}
    </Modal>
  ) : (
    <section className="panel job-form-page">
      <div className="job-page-intro">
        <div>
          <h2>New logistics job</h2>
          <p>
            Complete the shipment details below. Your browser draft remains
            available if the page refreshes.
          </p>
        </div>
        <span className="tag amber">DRAFT</span>
      </div>
      {form}
    </section>
  )}{masterModal}</>;
}

function ContainerDialog({
  close,
  save,
}: {
  close(): void;
  save(v: {
    containerNumber: string;
    size: "20" | "40" | "45";
    containerType: string;
    sealNumber: string | null;
  }): void;
}) {
  return (
    <Modal title="Add actual container" close={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const d = new FormData(event.currentTarget);
          save({
            containerNumber: String(d.get("number")).toUpperCase(),
            size: String(d.get("size")) as "20" | "40" | "45",
            containerType: String(d.get("type")),
            sealNumber: nullable(d, "seal"),
          });
        }}
      >
        <Field label="Container number">
          <input
            name="number"
            required
            maxLength={64}
            placeholder="Enter the container reference"
          />
          <small className="input-help">Any carrier container reference is accepted.</small>
        </Field>
        <div className="two">
          <Field label="Size">
            <select name="size">
              <option>20</option>
              <option>40</option>
              <option>45</option>
            </select>
          </Field>
          <Field label="Type">
            <select name="type">
              <option>GP</option>
              <option>HC</option>
              <option>RF</option>
              <option>OT</option>
              <option>FR</option>
            </select>
          </Field>
        </div>
        <Field label="Seal number">
          <input name="seal" />
        </Field>
        <FormButtons label="Add container" close={close} />
      </form>
    </Modal>
  );
}

function ChargeDialog({
  item,
  plannedContainerCount,
  taxes,
  currencies,
  close,
  save,
}: {
  item: { service: AssignedService; charge?: Charge };
  plannedContainerCount: number;
  taxes: MasterData["taxRates"];
  currencies: string[];
  close(): void;
  save(v: {
    jobServiceId: string;
    description: string;
    quantity: string;
    uom: string;
    currency: "AED" | "USD";
    exchangeRate: string;
    unitRate: string;
    taxRateId: string;
  }): Promise<boolean>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const supportedCurrencies = currencies.filter(
    (value): value is ChargeCurrency => value === "AED" || value === "USD",
  );
  const [currency, setCurrency] = useState<ChargeCurrency>(
    (item.charge?.currency ?? "USD") as ChargeCurrency,
  );
  const isOceanFreight = item.service.code.toUpperCase() === "OCEAN" || item.service.name.toLowerCase() === "ocean freight";
  const [quantity, setQuantity] = useState(
    isOceanFreight ? String(plannedContainerCount) : item.charge?.quantity || "1",
  );
  const [unitRate, setUnitRate] = useState(item.charge?.unitRate || "");
  const [exchangeRate, setExchangeRate] = useState(
    item.charge
      ? item.charge.currency === "USD"
        ? item.charge.exchangeRate
        : "1"
      : "3.685",
  );
  const [taxId, setTaxId] = useState(
    taxes.find((t) => t.rate === item.charge?.taxRate)?.id ||
      taxes[0]?.id ||
      "",
  );
  const taxRate = Number(taxes.find((t) => t.id === taxId)?.rate || 0);
  const amounts = chargeAmounts(
    Number(quantity) || 0,
    Number(unitRate) || 0,
    currency === "AED" ? 1 : Number(exchangeRate) || 0,
    taxRate,
  );
  const changeCurrency = (value: ChargeCurrency) => {
    setCurrency(value);
    setExchangeRate(
      value === "AED"
        ? "1"
        : item.charge?.currency === "USD"
          ? item.charge.exchangeRate
          : "3.685",
    );
  };
  return (
    <Modal
      title={item.charge ? "Edit job charge" : "Add job charge"}
      close={close}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (submitting) return;
          const d = new FormData(event.currentTarget);
          setSubmitting(true);
          void save({
            jobServiceId: item.service.jobServiceId,
            description: String(d.get("description")),
            quantity,
            uom: String(d.get("uom")),
            currency,
            exchangeRate: currency === "AED" ? "1" : exchangeRate,
            unitRate,
            taxRateId: taxId,
          }).then((success) => {
            if (!success) setSubmitting(false);
          });
        }}
      >
        <Field label="Service">
          <input value={item.service.name} readOnly />
        </Field>
        <Field label="Description">
          <input
            name="description"
            required
            defaultValue={item.charge?.description || item.service.name}
          />
        </Field>
        <div className="two">
          <Field label="Quantity">
            <input
              name="quantity"
              required
              type="number"
              min="0.001"
              step="0.001"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
          </Field>
          <Field label="Unit">
            <input
              name="uom"
              required
              list="charge-units"
              readOnly={isOceanFreight}
              defaultValue={isOceanFreight ? "CNT" : item.charge?.uom || item.service.defaultUom}
            />
            <datalist id="charge-units">
              <option value="CNT" />
              <option value="CNTR" />
              <option value="JOB" />
              <option value="PCS" />
              <option value="PKG" />
            </datalist>
          </Field>
        </div>
        <div className="three">
          <Field label="Currency">
            <select
              name="currency"
              value={currency}
              onChange={(event) =>
                changeCurrency(event.target.value as ChargeCurrency)
              }
            >
              {(supportedCurrencies.length
                ? supportedCurrencies
                : (["AED", "USD"] as ChargeCurrency[])
              ).map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </Field>
          <Field label={`Rate (${currency})`}>
            <input
              name="rate"
              required
              type="number"
              min="0"
              step="0.01"
              value={unitRate}
              onChange={(event) => setUnitRate(event.target.value)}
            />
          </Field>
          <Field label="AED exchange rate">
            <input
              name="exchangeRate"
              required
              type="number"
              min="0.00000001"
              step="0.00000001"
              value={currency === "AED" ? "1" : exchangeRate}
              disabled={currency === "AED"}
              onChange={(event) => setExchangeRate(event.target.value)}
            />
            <small className="input-help">
              AED received for 1 {currency}. Confirm the agreed rate before
              saving.
            </small>
          </Field>
        </div>
        <Field label="VAT">
          <select
            name="tax"
            value={taxId}
            onChange={(event) => setTaxId(event.target.value)}
          >
            {taxes.map((t) => (
              <option value={t.id} key={t.id}>
                {t.code} · {t.rate}%
              </option>
            ))}
          </select>
        </Field>
        <div className="charge-preview">
          <span>
            <small>Charge amount</small>
            <b>{formatChargeRate(currency, amounts.foreignAmount)}</b>
          </span>
          <span>
            <small>Converted amount</small>
            <b>{money.format(amounts.netAed)}</b>
          </span>
          <span>
            <small>VAT</small>
            <b>{money.format(amounts.vatAed)}</b>
          </span>
          <span>
            <small>Total in AED</small>
            <b>{money.format(amounts.totalAed)}</b>
          </span>
        </div>
        {item.charge?.invoiceStatus === "DRAFT" && (
          <p className="form-help">
            This charge is on a draft invoice. Saving will update that draft and
            recalculate its AED totals.
          </p>
        )}
        <FormButtons
          label={item.charge ? "Update charge" : "Save charge"}
          close={close}
          loading={submitting}
          loadingLabel={item.charge ? "Updating charge…" : "Saving charge…"}
        />
      </form>
    </Modal>
  );
}

function InvoiceDialog({
  charges,
  containerCount,
  oceanServiceIds,
  close,
  save,
}: {
  charges: Charge[];
  containerCount: number;
  oceanServiceIds: string[];
  close(): void;
  save(ids: string[]): Promise<boolean>;
}) {
  const [ids, setIds] = useState(charges.map((c) => c.id));
  const [submitting, setSubmitting] = useState(false);
  const total = charges
    .filter((c) => ids.includes(c.id))
    .reduce((sum, c) => {
      const quantity = oceanServiceIds.includes(c.serviceId) ? containerCount : Number(c.quantity);
      return sum + chargeAmounts(quantity, Number(c.unitRate), Number(c.exchangeRate), Number(c.taxRate)).totalAed;
    }, 0);
  return (
    <Modal title="Create draft invoice" close={close}>
      <form
        className="invoice-draft-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (submitting) return;
          setSubmitting(true);
          void save(ids).then((success) => {
            if (!success) setSubmitting(false);
          });
        }}
      >
        <p className="muted">
          Select the unbilled charges to snapshot into this draft.
        </p>
        <div className="review-lines">
          {charges.map((c) => (
            <div className="invoice-draft-profit-row" key={c.id}>
              <label>
                <input
                  type="checkbox"
                  checked={ids.includes(c.id)}
                  onChange={(event) => setIds((current) => event.target.checked ? [...current, c.id] : current.filter((id) => id !== c.id))}
                />
                <span>{c.serviceName}<small>{oceanServiceIds.includes(c.serviceId) ? containerCount : c.quantity} {oceanServiceIds.includes(c.serviceId) ? "CNT" : c.uom} × {formatChargeRate(c.currency, c.unitRate)}</small></span>
                <b>{money.format(chargeAmounts(oceanServiceIds.includes(c.serviceId) ? containerCount : Number(c.quantity), Number(c.unitRate), Number(c.exchangeRate), Number(c.taxRate)).totalAed)}</b>
              </label>
            </div>
          ))}
        </div>
        <div className="dialog-total">
          <span>Selected total</span>
          <b>{money.format(total)}</b>
        </div>
        <div className="form-actions">
          <button type="button" className="soft" onClick={close} disabled={submitting}>
            Cancel
          </button>
          <button type="submit" className="button" disabled={!ids.length || submitting}>
            {submitting && <span className="button-spinner" aria-hidden="true" />}
            {submitting ? "Creating invoice…" : "Create draft"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function InvoiceEditDialog({
  invoice,
  customers,
  taxes,
  saveError,
  close,
  save,
}: {
  invoice: Invoice;
  customers: Customer[];
  taxes: MasterData["taxRates"];
  saveError: string;
  close(): void;
  save(value: UpdateInvoice): Promise<boolean>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [lines, setLines] = useState(
    invoice.lines.map((line) => ({
      id: line.id,
      description: line.description,
      quantity: line.quantity,
      uom: line.serviceCode.toUpperCase() === "OCEAN" ? "CNT" : line.uom,
      currency: line.currency as "AED" | "USD",
      exchangeRate: line.exchangeRate,
      unitRate: line.unitRate,
      buyingCostPerContainerAed: line.profitDetails?.buyingCostPerContainerAed ?? "",
      sellingPricePerContainerAed: line.profitDetails?.sellingPricePerContainerAed ?? "",
      commissionPerContainerAed: line.profitDetails?.commissionPerContainerAed ?? "0.00",
      taxRateId:
        taxes.find(
          (tax) => tax.code === line.taxCode && tax.rate === line.taxRate,
        )?.id || taxes[0]?.id || "",
    })),
  );
  const matchingCustomer = customers.find(
    (customer) =>
      customer.name === invoice.customerName &&
      (customer.trn || null) === (invoice.customerTrn || null),
  );
  const [customerId, setCustomerId] = useState(matchingCustomer?.id || "");
  const [customerName, setCustomerName] = useState(invoice.customerName);
  const [customerTrn, setCustomerTrn] = useState(invoice.customerTrn || "");
  const [customerVatNumber, setCustomerVatNumber] = useState(
    invoice.customerVatNumber || "",
  );
  const [customerAddress, setCustomerAddress] = useState(
    invoice.customerAddress || "",
  );
  const [containers, setContainers] = useState(invoice.containers);
  const selectCustomer = (id: string) => {
    setCustomerId(id);
    const customer = customers.find((item) => item.id === id);
    if (!customer) return;
    setCustomerName(customer.name);
    setCustomerTrn(customer.trn || "");
    setCustomerVatNumber(customer.vatNumber || "");
    setCustomerAddress(customer.billingAddress || "");
  };
  const updateLine = (
    index: number,
    field: keyof (typeof lines)[number],
    value: string,
  ) =>
    setLines((current) =>
      current.map((line, lineIndex) =>
        lineIndex === index
          ? {
              ...line,
              [field]: value,
              ...(field === "currency" && value === "AED"
                ? { exchangeRate: "1" }
                : {}),
            }
          : line,
      ),
    );
  const updateContainer = <K extends keyof Invoice["containers"][number]>(
    index: number,
    field: K,
    value: Invoice["containers"][number][K],
  ) =>
    setContainers((current) =>
      current.map((container, containerIndex) =>
        containerIndex === index ? { ...container, [field]: value } : container,
      ),
    );
  return (
    <Modal
      title={`Edit ${invoice.invoiceNumber || invoice.draftReference}`}
      wide
      close={close}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (submitting) return;
          const data = new FormData(event.currentTarget);
          setSubmitting(true);
          const weightMt = nullableNumber(data, "weightMt");
          const chargeableWeightMt = nullableNumber(data, "chargeableWeightMt");
          void save({
            invoiceDate: String(data.get("invoiceDate")),
            dueDate: nullable(data, "dueDate"),
            paymentDate: nullable(data, "paymentDate"),
            customerName,
            customerTrn: customerTrn.trim() || null,
            customerVatNumber: customerVatNumber.trim() || null,
            customerAddress: customerAddress.trim() || null,
            transportMode: String(data.get("transportMode")) as Invoice["transportMode"],
            polName: String(data.get("polName")),
            podName: String(data.get("podName")),
            transshipmentPortName: nullable(data, "transshipmentPortName"),
            vessel: nullable(data, "vessel"),
            voyage: nullable(data, "voyage"),
            sailedDate: nullable(data, "sailedDate"),
            originPort: nullable(data, "originPort"),
            placeOfDelivery: nullable(data, "placeOfDelivery"),
            shipper: nullable(data, "shipper"),
            consignee: nullable(data, "consignee"),
            notifyName: nullable(data, "notifyName"),
            commodity: nullable(data, "commodity"),
            salesPerson: nullable(data, "salesPerson"),
            customerReference: nullable(data, "customerReference"),
            packageCount: nullableNumber(data, "packageCount"),
            weightKg: weightMt === null ? null : weightMt * 1000,
            volumeCbm: nullableNumber(data, "volumeCbm"),
            chargeableWeightKg:
              chargeableWeightMt === null ? null : chargeableWeightMt * 1000,
            customsDocReference: nullable(data, "customsDocReference"),
            shipmentTerms: nullable(data, "shipmentTerms"),
            hbl: nullable(data, "hbl"),
            mbl: nullable(data, "mbl"),
            plannedContainerType: String(data.get("plannedContainerType")),
            plannedContainerCount: Number(data.get("plannedContainerCount")),
            containers,
            remarks: nullable(data, "remarks"),
            lines,
            agentName: invoice.agentName,
            profitDetailsRecorded: invoice.profitRecorded,
          }).then((success) => { if (!success) setSubmitting(false); }).catch(() => setSubmitting(false));
        }}
      >
        <p className="form-help">
          The invoice number is fixed. For issued invoices, set or change the payment received date here. Invoice revisions are audit logged.
        </p>
        {saveError && <div className="error-banner invoice-edit-error" role="alert"><span>{saveError}</span></div>}
        <div className="two">
          <Field label="Invoice date">
            <input
              name="invoiceDate"
              type="date"
              required
              defaultValue={invoice.invoiceDate || new Date().toISOString().slice(0, 10)}
            />
          </Field>
          <Field label="Due date">
            <input name="dueDate" type="date" defaultValue={invoice.dueDate || ""} />
          </Field>
        </div>
        <Field label="Payment received date">
          <input
            name="paymentDate"
            type="date"
            disabled={invoice.status !== "ISSUED"}
            defaultValue={invoice.paymentDate || ""}
          />
          <small className="input-help">
            {invoice.status === "ISSUED"
              ? "Set a date to mark this invoice paid, or change the date it was received. Leave blank if it is unpaid."
              : "Payment can be recorded after the invoice is issued."}
          </small>
        </Field>
        <Field label="Select billing customer">
          <select value={customerId} onChange={(event) => selectCustomer(event.target.value)}>
            <option value="">Use custom invoice details</option>
            {customers
              .filter((customer) => customer.active || customer.id === customerId)
              .map((customer) => (
                <option key={customer.id} value={customer.id}>
                  {customer.name} · {customer.code}
                </option>
              ))}
          </select>
          <small className="input-help">
            Selecting a customer fills its name, tax details and billing address. You can still revise the copied details below.
          </small>
        </Field>
        <Field label="Bill to">
          <input
            name="customerName"
            required
            value={customerName}
            onChange={(event) => setCustomerName(event.target.value)}
          />
        </Field>
        <div className="two">
          <Field label="TRN number">
            <input name="customerTrn" maxLength={32} value={customerTrn} onChange={(event) => setCustomerTrn(event.target.value)} />
          </Field>
          <Field label="VAT number">
            <input name="customerVatNumber" maxLength={32} value={customerVatNumber} onChange={(event) => setCustomerVatNumber(event.target.value)} />
          </Field>
        </div>
        <Field label="Billing address">
          <textarea name="customerAddress" rows={3} value={customerAddress} onChange={(event) => setCustomerAddress(event.target.value)} />
        </Field>
        <FormSection title="Shipment details" note="These values appear on this invoice only">
          <div className="three">
            <Field label="Transport mode">
              <select name="transportMode" defaultValue={invoice.transportMode}>
                <option>SEA</option><option>AIR</option><option>ROAD</option><option>MULTIMODAL</option>
              </select>
            </Field>
            <Field label="Vessel"><input name="vessel" maxLength={160} defaultValue={invoice.vessel || ""} /></Field>
            <Field label="Voyage"><input name="voyage" maxLength={80} defaultValue={invoice.voyage || ""} /></Field>
          </div>
          <div className="three">
            <Field label="Port of loading (POL)"><input name="polName" required maxLength={160} defaultValue={invoice.polName} /></Field>
            <Field label="Transshipment port"><input name="transshipmentPortName" maxLength={160} defaultValue={invoice.transshipmentPortName || ""} /></Field>
            <Field label="Port of discharge (POD)"><input name="podName" required maxLength={160} defaultValue={invoice.podName} /></Field>
          </div>
          <div className="three">
            <Field label="Sailed date"><input name="sailedDate" type="date" defaultValue={invoice.sailedDate || ""} /></Field>
            <Field label="Origin port"><input name="originPort" maxLength={160} defaultValue={invoice.originPort || ""} /></Field>
            <Field label="Place of delivery"><input name="placeOfDelivery" maxLength={200} defaultValue={invoice.placeOfDelivery || ""} /></Field>
          </div>
          <div className="three">
            <Field label="Shipper"><input name="shipper" maxLength={200} defaultValue={invoice.shipper || ""} /></Field>
            <Field label="Consignee"><input name="consignee" maxLength={200} defaultValue={invoice.consignee || ""} /></Field>
            <Field label="Notify name"><input name="notifyName" maxLength={200} defaultValue={invoice.notifyName || ""} /></Field>
          </div>
          <div className="three">
            <Field label="Commodity"><input name="commodity" maxLength={300} defaultValue={invoice.commodity || ""} /></Field>
            <Field label="Sales person"><input name="salesPerson" maxLength={160} defaultValue={invoice.salesPerson || ""} /></Field>
            <Field label="Customer reference"><input name="customerReference" maxLength={120} defaultValue={invoice.customerReference || ""} /></Field>
          </div>
          <div className="three">
            <Field label="HBL"><input name="hbl" maxLength={100} defaultValue={invoice.hbl || ""} /></Field>
            <Field label="MBL"><input name="mbl" maxLength={100} defaultValue={invoice.mbl || ""} /></Field>
            <Field label="Customs document reference"><input name="customsDocReference" maxLength={160} defaultValue={invoice.customsDocReference || ""} /></Field>
          </div>
        </FormSection>
        <FormSection title="Cargo and equipment" note="Weights are entered and printed in metric tonnes">
          <div className="three">
            <Field label="Package type / equipment"><input name="plannedContainerType" required maxLength={24} defaultValue={invoice.plannedContainerType} /></Field>
            <Field label="No. of packages"><input name="packageCount" type="number" min="0" step="1" defaultValue={invoice.packageCount ?? ""} /></Field>
            <Field label="Terms of shipment"><input name="shipmentTerms" maxLength={80} defaultValue={invoice.shipmentTerms || ""} /></Field>
          </div>
          <div className="three">
            <Field label="Weight (MT)"><input name="weightMt" type="number" min="0" step="0.001" defaultValue={invoice.weightKg === null ? "" : invoice.weightKg / 1000} /></Field>
            <Field label="Volume (CBM)"><input name="volumeCbm" type="number" min="0" step="0.001" defaultValue={invoice.volumeCbm ?? ""} /></Field>
            <Field label="Chargeable weight (MT)"><input name="chargeableWeightMt" type="number" min="0" step="0.001" defaultValue={invoice.chargeableWeightKg === null ? "" : invoice.chargeableWeightKg / 1000} /></Field>
          </div>
          <Field label="Planned container count">
            <input name="plannedContainerCount" required type="number" min={Math.max(1, containers.length)} max="999" step="1" defaultValue={invoice.plannedContainerCount} />
          </Field>
          <div className="invoice-container-editor">
            <div className="section-heading">
              <div><h3>Container list</h3><p>Edit the container number, size, type, or seal shown on this invoice.</p></div>
              <button
                type="button"
                className="soft compact"
                onClick={() => setContainers((current) => [...current, { id: crypto.randomUUID(), containerNumber: "", size: "20", containerType: "GP", sealNumber: null }])}
              >
                + Add container
              </button>
            </div>
            {containers.map((container, index) => (
              <div className="invoice-container-row" key={container.id}>
                <Field label="Container number"><input required maxLength={64} value={container.containerNumber} onChange={(event) => updateContainer(index, "containerNumber", event.target.value.toUpperCase())} /></Field>
                <Field label="Size"><select value={container.size} onChange={(event) => updateContainer(index, "size", event.target.value as "20" | "40" | "45")}><option>20</option><option>40</option><option>45</option></select></Field>
                <Field label="Type"><input required maxLength={24} value={container.containerType} onChange={(event) => updateContainer(index, "containerType", event.target.value)} /></Field>
                <Field label="Seal number"><input maxLength={64} value={container.sealNumber || ""} onChange={(event) => updateContainer(index, "sealNumber", event.target.value || null)} /></Field>
                <button type="button" className="danger-link" onClick={() => setContainers((current) => current.filter((_, containerIndex) => containerIndex !== index))}>Remove</button>
              </div>
            ))}
            {!containers.length && <p className="empty-inline">No containers are listed on this invoice.</p>}
          </div>
        </FormSection>
        <div className="invoice-edit-lines">
          <h3>Invoice charges</h3>
          {lines.map((line, index) => {
            const tax = taxes.find((item) => item.id === line.taxRateId);
            const serviceName = invoice.lines.find((item) => item.id === line.id)?.serviceName || "Invoice service";
            const amounts = chargeAmounts(
              Number(line.quantity),
              Number(line.unitRate),
              Number(line.exchangeRate),
              Number(tax?.rate || 0),
            );
            return (
              <section className="invoice-edit-line" key={line.id}>
                <div className="invoice-edit-line-heading">
                  <b>{serviceName}</b>
                  <button
                    type="button"
                    className="danger-link"
                    disabled={lines.length <= 1}
                    aria-label={`Remove ${serviceName} service`}
                    onClick={() => setLines((current) => current.filter((item) => item.id !== line.id))}
                  >Remove service</button>
                </div>
                <Field label="Description">
                  <input required value={line.description} onChange={(event) => updateLine(index, "description", event.target.value)} />
                </Field>
                <div className="invoice-line-fields">
                  <Field label="Quantity">
                    <input required type="number" min="0.001" step="0.001" value={line.quantity} onChange={(event) => updateLine(index, "quantity", event.target.value)} />
                  </Field>
                  <Field label="Unit">
                    <input required maxLength={16} readOnly={invoice.lines[index]?.serviceCode.toUpperCase() === "OCEAN"} value={line.uom} onChange={(event) => updateLine(index, "uom", event.target.value)} />
                  </Field>
                  <Field label="Currency">
                    <select value={line.currency} onChange={(event) => updateLine(index, "currency", event.target.value)}><option>AED</option><option>USD</option></select>
                  </Field>
                  <Field label={`Rate (${line.currency})`}>
                    <input required type="number" min="0" step="0.01" value={line.unitRate} onChange={(event) => updateLine(index, "unitRate", event.target.value)} />
                  </Field>
                  <Field label="AED exchange rate">
                    <input required type="number" min="0.00000001" step="0.00000001" disabled={line.currency === "AED"} value={line.currency === "AED" ? "1" : line.exchangeRate} onChange={(event) => updateLine(index, "exchangeRate", event.target.value)} />
                  </Field>
                  <Field label="VAT">
                    <select required value={line.taxRateId} onChange={(event) => updateLine(index, "taxRateId", event.target.value)}>{taxes.map((item) => <option key={item.id} value={item.id}>{item.rate}%</option>)}</select>
                  </Field>
                </div>
                <small className="input-help">Revised total: {money.format(amounts.totalAed)}</small>
              </section>
            );
          })}
        </div>
        <Field label="Additional remarks">
          <textarea name="remarks" rows={3} maxLength={1500} defaultValue={invoice.remarks || ""} />
        </Field>
        <FormButtons label="Save invoice revision" close={close} loading={submitting} loadingLabel="Saving invoice revision…" />
      </form>
    </Modal>
  );
}

function PortDialog({
  initial,
  close,
  save,
  loading = false,
  error,
}: {
  initial: Port | null;
  close(): void;
  loading?: boolean;
  error?: string;
  save(v: {
    unLocode: string | null;
    name: string;
    countryCode: string;
    active: boolean;
  }): void;
}) {
  return (
    <Modal title={initial ? "Edit port" : "Add company port"} close={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const d = new FormData(event.currentTarget);
          save({
            unLocode: nullable(d, "locode")?.toUpperCase() || null,
            name: String(d.get("name")),
            countryCode: String(d.get("country")).toUpperCase(),
            active: initial?.active ?? true,
          });
        }}
      >
        <Field label="Port name">
          <input name="name" required defaultValue={initial?.name} />
        </Field>
        <div className="two">
          <Field label="UN/LOCODE">
            <input
              name="locode"
              pattern="[A-Za-z]{2}[A-Za-z0-9]{3}"
              placeholder="AEJEA"
              defaultValue={initial?.unLocode || ""}
            />
          </Field>
          <Field label="Country code">
            <input
              name="country"
              required
              pattern="[A-Za-z]{2}"
              placeholder="AE"
              defaultValue={initial?.countryCode}
            />
          </Field>
        </div>
        {error && <p className="error-banner" role="alert">{error}</p>}
        <FormButtons label="Save port" close={close} loading={loading} />
      </form>
    </Modal>
  );
}

function ServiceDialog({
  initial,
  data,
  close,
  save,
  loading = false,
  error,
}: {
  initial: MasterData["services"][number] | null;
  data: MasterData;
  close(): void;
  loading?: boolean;
  error?: string;
  save(v: {
    code: string;
    name: string;
    defaultUom: string;
    defaultCurrency: string;
    defaultTaxRateId: string;
    active: boolean;
  }): void;
}) {
  return (
    <Modal title={initial ? "Edit service" : "Add service"} close={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const d = new FormData(event.currentTarget);
          save({
            code: String(d.get("code")).toUpperCase(),
            name: String(d.get("name")),
            defaultUom: String(d.get("uom")).toUpperCase(),
            defaultCurrency: String(d.get("currency")),
            defaultTaxRateId: String(d.get("tax")),
            active: initial?.active ?? true,
          });
        }}
      >
        <div className="two">
          <Field label="Service code">
            <input name="code" required defaultValue={initial?.code} />
          </Field>
          <Field label="Service name">
            <input name="name" required defaultValue={initial?.name} />
          </Field>
        </div>
        <div className="three">
          <Field label="Default unit">
            <input
              name="uom"
              required
              defaultValue={initial?.defaultUom || "JOB"}
            />
          </Field>
          <Field label="Currency">
            <select
              name="currency"
              defaultValue={initial?.defaultCurrency || "USD"}
            >
              {data.currencies.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
          <Field label="VAT">
            <select name="tax" defaultValue={initial?.defaultTaxRateId}>
              {data.taxRates.map((t) => (
                <option value={t.id} key={t.id}>
                  {t.code} · {t.rate}%
                </option>
              ))}
            </select>
          </Field>
        </div>
        <p className="form-help">
          Every job keeps its own agreed charge; this stores entry defaults
          only.
        </p>
        {error && <p className="error-banner" role="alert">{error}</p>}
        <FormButtons label="Save service" close={close} loading={loading} />
      </form>
    </Modal>
  );
}

function BranchDialog({ initial, close, save, loading = false, error }: { initial: MasterData["branches"][number] | null; close(): void; save(value: SaveBranch): void; loading?: boolean; error?: string }) {
  return <Modal title={initial ? "Edit branch" : "Add branch"} close={close}>
    <form onSubmit={(event) => { event.preventDefault(); const d = new FormData(event.currentTarget); save({ code: String(d.get("code")).toUpperCase(), name: String(d.get("name")), emirate: String(d.get("emirate")), address: nullable(d, "address"), trn: nullable(d, "trn"), active: initial?.active ?? true }); }}>
      <div className="two"><Field label="Branch code"><input name="code" required defaultValue={initial?.code}/></Field><Field label="Branch name"><input name="name" required defaultValue={initial?.name}/></Field></div>
      <Field label="Emirate"><input name="emirate" required defaultValue={initial?.emirate}/></Field>
      <Field label="TRN (optional)"><input name="trn" defaultValue={initial?.trn || ""}/></Field>
      <Field label="Address (optional)"><textarea name="address" rows={3} defaultValue={initial?.address || ""}/></Field>
      {error && <p className="error-banner" role="alert">{error}</p>}
      <FormButtons label="Save branch" close={close} loading={loading}/>
    </form>
  </Modal>;
}

function TaxRateDialog({ initial, close, save }: { initial: MasterData["taxRates"][number] | null; close(): void; save(value: SaveTaxRate): void }) {
  return <Modal title={initial ? "Edit tax rate" : "Add tax rate"} close={close}>
    <form onSubmit={(event) => { event.preventDefault(); const d = new FormData(event.currentTarget); save({ code: String(d.get("code")).toUpperCase(), category: String(d.get("category")) as SaveTaxRate["category"], rate: Number(d.get("rate")), effectiveFrom: String(d.get("effectiveFrom")), effectiveTo: nullable(d, "effectiveTo") }); }}>
      <div className="two"><Field label="Tax code"><input name="code" required defaultValue={initial?.code}/></Field><Field label="Rate (%)"><input name="rate" required type="number" min="0" max="100" step="0.01" defaultValue={initial?.rate}/></Field></div>
      <Field label="Category"><select name="category" defaultValue={initial?.category || "STANDARD"}><option value="STANDARD">Standard</option><option value="ZERO_RATED">Zero rated</option><option value="EXEMPT">Exempt</option><option value="OUT_OF_SCOPE">Out of scope</option></select></Field>
      <div className="two"><Field label="Effective from"><input name="effectiveFrom" required type="date" defaultValue={initial?.effectiveFrom || new Date().toISOString().slice(0,10)}/></Field><Field label="Effective to (optional)"><input name="effectiveTo" type="date" min={initial?.effectiveFrom} defaultValue={initial?.effectiveTo || ""}/></Field></div>
      <p className="form-help">Issued invoices keep their saved tax values. This default applies to future charges.</p>
      <FormButtons label="Save tax rate" close={close}/>
    </form>
  </Modal>;
}

function AgentDialog({ initial, close, save }: { initial: Agent | null; close(): void; save(value: SaveAgent): void }) {
  return <Modal title={initial ? "Edit agent" : "Add agent"} close={close}>
    <form onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      save({
        name: String(data.get("name")),
        email: nullable(data, "email"),
        phone: nullable(data, "phone"),
        notes: nullable(data, "notes"),
        active: initial?.active ?? true,
      });
    }}>
      <Field label="Agent name"><input name="name" required maxLength={160} defaultValue={initial?.name} /></Field>
      <div className="two"><Field label="Phone (optional)"><input name="phone" maxLength={32} defaultValue={initial?.phone || ""} /></Field><Field label="Email (optional)"><input name="email" type="email" defaultValue={initial?.email || ""} /></Field></div>
      <Field label="Notes (optional)"><textarea name="notes" rows={3} maxLength={1000} defaultValue={initial?.notes || ""} /></Field>
      <p className="form-help">Agents can be made inactive but are never deleted, so historical commission reports remain complete.</p>
      <FormButtons label="Save agent" close={close} />
    </form>
  </Modal>;
}

function UserDialog({
  initial,
  canAssignOwner,
  close,
  save,
}: {
  initial: ManagedUser | null;
  canAssignOwner: boolean;
  close(): void;
  save(value: CreateManagedUser | UpdateManagedUser): void;
}) {
  const roles = (
    canAssignOwner
      ? ["OWNER", "ADMIN", "OPERATIONS", "FINANCE", "VIEWER"]
      : ["ADMIN", "OPERATIONS", "FINANCE", "VIEWER"]
  ) as ManagedUser["role"][];
  return (
    <Modal
      title={initial ? "Edit portal user" : "Add portal user"}
      close={close}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const d = new FormData(event.currentTarget);
          if (initial)
            save({
              name: String(d.get("name")),
              role: String(d.get("role")) as ManagedUser["role"],
            });
          else
            save({
              name: String(d.get("name")),
              email: String(d.get("email")),
              role: String(d.get("role")) as ManagedUser["role"],
              temporaryPassword: String(d.get("password")),
            });
        }}
      >
        <Field label="Full name">
          <input
            name="name"
            required
            minLength={2}
            defaultValue={initial?.name}
          />
        </Field>
        <Field label="Email">
          <input
            name="email"
            type="email"
            required={!initial}
            disabled={Boolean(initial)}
            defaultValue={initial?.email}
          />
        </Field>
        <Field label="Role">
          <select name="role" defaultValue={initial?.role || "OPERATIONS"}>
            {roles.map((role) => (
              <option key={role} value={role}>
                {label(role)}
              </option>
            ))}
          </select>
        </Field>
        {!initial && (
          <Field label="Temporary password">
            <input
              name="password"
              type="password"
              minLength={12}
              required
              autoComplete="new-password"
            />
            <small className="input-help">
              Use at least 12 characters. If this email already exists in
              Supabase, its current password is kept and the account is linked
              to this company.
            </small>
          </Field>
        )}
        <div className="role-guide">
          <b>Role access</b>
          <small>
            Owner: full control including owner access · Admin/Operations: users,
            operations, billing and setup · Finance: job charges and invoices · Viewer: read only
          </small>
        </div>
        <FormButtons
          label={initial ? "Update user" : "Create account"}
          close={close}
        />
      </form>
    </Modal>
  );
}

const printAmount = (value: string | number) =>
  Number(value).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const printDate = (value: string | null) =>
  value
    ? new Date(`${value.slice(0, 10)}T00:00:00`)
        .toLocaleDateString("en-GB", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        })
        .replaceAll(" ", "-")
    : "—";
function PersistedPrint({ invoice }: { invoice: Invoice }) {
  const containerText =
    invoice.containers
      .map((c) => `${c.containerNumber} / ${c.size}${c.containerType}`)
      .join("  ") || "—";
  const taxGroups = Array.from(
    invoice.lines
      .reduce((map, line) => {
        const key = `${line.taxCode}|${line.taxRate}`;
        const item = map.get(key) || {
          code: line.taxCode,
          rate: line.taxRate,
          taxable: 0,
          vat: 0,
        };
        item.taxable += Number(line.netAmount);
        item.vat += Number(line.vatAmount);
        map.set(key, item);
        return map;
      }, new Map<string, { code: string; rate: string; taxable: number; vat: number }>())
      .values(),
  );
  return (
    <article className="print-invoice" aria-hidden="true">
      <header className="invoice-brand">
        <div className="invoice-logo">
          <img
            src="/images/tsw-logo.png"
            alt="TransWave Shipping and Logistics"
          />
        </div>
        <strong>ORIGINAL FOR RECIPIENT</strong>
      </header>
      <h1 className="invoice-title">Tax Invoice</h1>
      <div className="party-grid">
        <section>
          <b>{invoice.companyName}</b>
          <p>{invoice.companyAddress || "—"}</p>
          <dl>
            <dt>Office VAT ID (TRN):</dt>
            <dd>{invoice.companyTrn || "—"}</dd>
            <dt>Invoice Ref:</dt>
            <dd>{invoice.invoiceNumber || invoice.draftReference}</dd>
            <dt>Invoice Date:</dt>
            <dd>{printDate(invoice.invoiceDate)}</dd>
          </dl>
        </section>
        <section>
          <h2>Bill To</h2>
          <b>{invoice.customerName}</b>
          <p>{invoice.customerAddress || "—"}</p>
          <dl>
            <dt>Region</dt>
            <dd>{invoice.branchName}</dd>
            <dt>TRN</dt>
            <dd>{invoice.customerTrn || "—"}</dd>
            <dt>VAT ID</dt>
            <dd>{invoice.customerVatNumber || "—"}</dd>
            <dt>Place of Supply</dt>
            <dd>{invoice.branchName}</dd>
            <dt>Due Date</dt>
            <dd>{invoice.dueDate ? printDate(invoice.dueDate) : ""}</dd>
          </dl>
        </section>
      </div>
      <h2 className="section-bar">
        Shipment Details For{" "}
        <span>
          {invoice.transportMode === "SEA"
            ? "LINER - FREIGHT SERVICE"
            : invoice.transportMode}
        </span>
      </h2>
      <div className="shipment-grid">
        <dl>
          <dt>Vessel/Voyage</dt>
          <dd>
            {[invoice.vessel, invoice.voyage].filter(Boolean).join("/") || "—"}
          </dd>
          <dt>Sailed Date</dt>
          <dd>{printDate(invoice.sailedDate)}</dd>
          <dt>Port of Loading</dt>
          <dd>{invoice.polName}</dd>
          <dt>Port of Discharge</dt>
          <dd>{invoice.podName}</dd>
          <dt>Origin Port</dt>
          <dd>{invoice.originPort || "—"}</dd>
          <dt>Place of Delivery</dt>
          <dd>{invoice.placeOfDelivery || "—"}</dd>
          <dt>Shipper</dt>
          <dd>{invoice.shipper || "—"}</dd>
          <dt>Consignee</dt>
          <dd>{invoice.consignee || "—"}</dd>
          <dt>Notify Name</dt>
          <dd>{invoice.notifyName || "—"}</dd>
          <dt>Commodity</dt>
          <dd>{invoice.commodity || "—"}</dd>
          <dt>Sales Person</dt>
          <dd>{invoice.salesPerson || "—"}</dd>
          <dt>Container No.</dt>
          <dd className="container-manifest">{containerText}</dd>
        </dl>
        <dl>
          <dt>Job Ref</dt>
          <dd>{invoice.jobNumber}</dd>
          <dt>Customer Ref</dt>
          <dd>{invoice.customerReference || "—"}</dd>
          <dt>Package Type</dt>
          <dd>{invoice.plannedContainerType}</dd>
          <dt>No. of Packages</dt>
          <dd>{invoice.packageCount === null ? "—" : `${invoice.packageCount} PKGS`}</dd>
          <dt>HBL</dt>
          <dd>{invoice.hbl || "—"}</dd>
          <dt>MBL</dt>
          <dd>{invoice.mbl || "—"}</dd>
          <dt>Weight (MT)</dt>
          <dd>{invoice.weightKg === null ? "—" : metricTonnes(invoice.weightKg)}</dd>
          <dt>Volume (CBM)</dt>
          <dd>{invoice.volumeCbm ?? "—"}</dd>
          <dt>Chargeable Weight (MT)</dt>
          <dd>{invoice.chargeableWeightKg === null ? "—" : metricTonnes(invoice.chargeableWeightKg)}</dd>
          <dt>Customs Doc Ref</dt>
          <dd>{invoice.customsDocReference || "—"}</dd>
          <dt>Terms of Shipment</dt>
          <dd>
            {invoice.shipmentTerms ||
              (invoice.paymentTermsDays === 0
                ? "PREPAID"
                : `${invoice.paymentTermsDays} DAYS`)}
          </dd>
          <dt>Equipment</dt>
          <dd>
            {invoice.plannedContainerCount} × {invoice.plannedContainerType}
          </dd>
        </dl>
      </div>
      <table className="invoice-charge-grid">
        <thead>
          <tr>
            <th>Description of Service</th>
            <th>Qty/UOM</th>
            <th>Rate</th>
            <th>
              Curr./
              <br />
              Ex.Rate
            </th>
            <th>
              Invoice
              <br />
              Amount (FC)
            </th>
            <th>
              Invoice
              <br />
              Amount (AED)
            </th>
            <th>
              Taxable
              <br />
              Value
            </th>
            <th>VAT Group</th>
            <th>
              VAT
              <br />
              Rate
            </th>
            <th>
              VAT
              <br />
              Amt.
            </th>
            <th>
              Total Amount
              <br />
              (AED)
            </th>
          </tr>
        </thead>
        <tbody>
          {invoice.lines.map((line, index) => (
            <tr key={line.id}>
              <td>
                {index + 1}) {line.description}
              </td>
              <td>
                {line.quantity}/{line.uom}
              </td>
              <td>{printAmount(line.unitRate)}</td>
              <td>
                {line.currency}
                <br />
                {line.exchangeRate}
              </td>
              <td>
                {printAmount(Number(line.quantity) * Number(line.unitRate))}
              </td>
              <td>{printAmount(line.netAmount)}</td>
              <td>
                {printAmount(line.netAmount)}
              </td>
              <td>
                {Number(line.taxRate) === 0
                  ? "VAT 0%"
                  : line.taxCode || `VAT ${line.taxRate}%`}
              </td>
              <td>{line.taxRate}%</td>
              <td>{printAmount(line.vatAmount)}</td>
              <td>{printAmount(line.totalAmount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={5}></td>
            <td>{printAmount(invoice.subtotal)}</td>
            <td>{printAmount(invoice.subtotal)}</td>
            <td></td>
            <td></td>
            <td>{printAmount(invoice.vatAmount)}</td>
            <td>{printAmount(invoice.total)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="summary-grid">
        <table>
          <thead>
            <tr>
              <th>Tax Summary</th>
              <th>Taxable Amt</th>
              <th>VAT %</th>
              <th>Amount</th>
            </tr>
          </thead>
          <tbody>
            {taxGroups.map((group) => (
              <tr key={`${group.code}-${group.rate}`}>
                <td>{Number(group.rate) === 0 ? "0% VAT" : `VAT ${group.rate}%`}</td>
                <td>{printAmount(group.taxable)}</td>
                <td>{group.rate}</td>
                <td>{printAmount(group.vat)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl>
          <dt>Total Invoice:</dt>
          <dd>{printAmount(invoice.total)} AED</dd>
          <dt>Rounded:</dt>
          <dd>0.00</dd>
          <dt>Net Total:</dt>
          <dd>{printAmount(invoice.total)} AED</dd>
        </dl>
        <p>
          <b>In Words:</b> AED {aedAmountInWords(invoice.total)}
        </p>
      </div>
      <footer className="invoice-footer">
        <section>
          <h2>Remarks</h2>
          {invoice.remarks && <p>{invoice.remarks}</p>}
          <ul>
            <li>This is a system-generated invoice. No signature or stamp is required.</li>
            <li>The company is not responsible for any cash settlement made without an official receipt.</li>
          </ul>
        </section>
        <section>
          <h2>Bank Details</h2>
          <dl>
            <dt>A/C Name</dt>
            <dd>TRANSWAVE SHIPPING AND LOGISTICS LLC</dd>
            <dt>A/C Number</dt>
            <dd>019102069975</dd>
            <dt>IBAN</dt>
            <dd>AE170330000019102069975</dd>
            <dt>Bank</dt>
            <dd>MASHREQ BANK</dd>
          </dl>
        </section>
      </footer>
      <small className="page-number">Page 1 of 1</small>
    </article>
  );
}

function JobTable({
  jobs,
  onOpen,
}: {
  jobs: JobSummary[];
  onOpen(id: string): void;
}) {
  return (
    <div className="table">
      <div className="thead">
        <span>Job</span>
        <span>Customer</span>
        <span>Route</span>
        <span>Mode</span>
        <span>Status</span>
      </div>
      {jobs.map((j) => (
        <button
          className="trow row-button"
          key={j.id}
          onClick={() => onOpen(j.id)}
        >
          <b>{j.jobNumber}</b>
          <span>{j.customerName}</span>
          <span>{route(j)}</span>
          <span>{j.transportMode}</span>
          <Tag text={label(j.status)} />
        </button>
      ))}
    </div>
  );
}
function Panel({
  title,
  sub,
  action,
  onAction,
  secondaryAction,
  onSecondaryAction,
  children,
}: {
  title: string;
  sub: string;
  action?: string;
  onAction?: () => void;
  secondaryAction?: string;
  onSecondaryAction?: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>{title}</h2>
          <p>{sub}</p>
        </div>
        {(action || secondaryAction) && <div className="panel-actions">
          {action && (
            <button className="link-button" onClick={onAction}>
              {action}
            </button>
          )}
          {secondaryAction && (
            <button className="danger-link" onClick={onSecondaryAction}>
              {secondaryAction}
            </button>
          )}
        </div>}
      </div>
      {children}
    </section>
  );
}
function Metric({
  label: heading,
  value,
  note,
  good,
}: {
  label: string;
  value: string;
  note: string;
  good?: boolean;
}) {
  return (
    <article className={good ? "metric good" : "metric"}>
      <p>{heading}</p>
      <strong>{value}</strong>
      <small>{note}</small>
    </article>
  );
}
function Tag({ text }: { text: string }) {
  const tone = ["ACTIVE", "ISSUED", "COMPLETED", "PAID"].includes(text)
    ? "green"
    : text.includes("DRAFT") || text.includes("READY")
      ? "amber"
      : "blue";
  return <span className={`tag ${tone}`}>{text}</span>;
}
function Detail({ label: heading, value }: { label: string; value: string }) {
  return (
    <div className="detail">
      <small>{heading}</small>
      <b>{value}</b>
    </div>
  );
}
function EditorSurface({
  inline,
  visible,
  children,
}: {
  inline: boolean;
  visible: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={inline ? "editor-host" : "dialog-host"}
      hidden={inline && !visible}
    >
      <InlineEditorContext.Provider value={inline}>
        {children}
      </InlineEditorContext.Provider>
    </div>
  );
}
function Modal({
  title,
  wide,
  className,
  close,
  children,
}: {
  title: string;
  wide?: boolean;
  className?: string;
  close(): void;
  children: React.ReactNode;
}) {
  const inline = useContext(InlineEditorContext);
  return (
    <div className={inline ? "page-form" : "overlay"}>
      <section
        className={`modal ${wide ? "wide-modal" : ""} ${className || ""}`}
        role={inline ? undefined : "dialog"}
        aria-modal={inline ? undefined : true}
      >
        <div className="panel-head">
          <div>
            <h2>{title}</h2>
          </div>
          <button className="x" aria-label="Close" onClick={close}>
            ×
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
function ConfirmationDialog({
  title,
  message: description,
  confirmLabel,
  danger,
  run,
  cancel,
}: Confirmation) {
  const [running, setRunning] = useState(false);
  return (
    <div className="overlay confirmation-overlay">
      <section
        className="modal confirmation-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirmation-title"
        aria-describedby="confirmation-description"
      >
        <div className={danger ? "confirmation-icon danger" : "confirmation-icon"}>
          {danger ? "!" : "✓"}
        </div>
        <h2 id="confirmation-title">{title}</h2>
        <p id="confirmation-description">{description}</p>
        <div className="confirmation-actions">
          <button className="soft" onClick={cancel} disabled={running}>Cancel</button>
          <button className={danger ? "button danger-button" : "button"} disabled={running} onClick={() => {
            setRunning(true);
            void run();
          }}>
            {running && <span className="button-spinner" aria-hidden="true" />}
            {running ? "Saving…" : confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
function Field({
  label: heading,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label>
      {heading}
      {children}
    </label>
  );
}
function WeightField({
  label: heading,
  name,
  unitName,
  defaultValue,
}: {
  label: string;
  name: string;
  unitName: string;
  defaultValue?: number | null;
}) {
  return (
    <Field label={heading}>
      <div className="measurement-input">
        <input
          name={name}
          type="number"
          min="0"
          step="0.001"
          inputMode="decimal"
          defaultValue={defaultValue == null ? "" : defaultValue / 1000}
        />
        <select
          name={unitName}
          defaultValue="MT"
          aria-label={`${heading} unit`}
        >
          <option value="MT">MT</option>
          <option value="KG">KG</option>
        </select>
      </div>
      <small className="input-help">
        Decimals are accepted. Metric tonnes are selected by default.
      </small>
    </Field>
  );
}
function FormSection({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section className="form-section">
      <div className="form-section-head">
        <h3>{title}</h3>
        <small>{note}</small>
      </div>
      {children}
    </section>
  );
}
function FormButtons({
  label: heading,
  close,
  disabled,
  loading = false,
  loadingLabel,
}: {
  label: string;
  close(): void;
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
}) {
  return (
    <div className="form-actions">
      <button className="soft" type="button" onClick={close} disabled={loading}>
        Cancel
      </button>
      <button className="button" disabled={disabled || loading}>
        {loading && <span className="button-spinner" aria-hidden="true" />}
        {loading ? loadingLabel || "Saving…" : heading}
      </button>
    </div>
  );
}
function PortSelect({
  name,
  ports,
  initial,
  optional,
}: {
  name: string;
  ports: Port[];
  initial?: string;
  optional?: boolean;
}) {
  return (
    <select name={name} required={!optional} defaultValue={initial}>
      <option value="">{optional ? "Direct shipment" : "Select port"}</option>
      {ports
        .filter((p) => p.active || p.id === initial)
        .map((p) => (
          <option value={p.id} key={p.id}>
            {p.name}
            {p.unLocode ? ` (${p.unLocode})` : ""}
          </option>
        ))}
    </select>
  );
}
