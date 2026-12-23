import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Agent, Customer, MasterData, Port, SaveAgent, SaveBranch, SaveCustomer, SavePort, SaveService, SaveTaxRate, SaveVendor, Vendor } from "@transwave/contracts";
import type { Database, TransWaveDatabaseClient } from "@transwave/database";
import { requireData, throwDatabaseError } from "../common/database-error.js";
import { decimal } from "../common/format.js";
import { requireTenantRole, resolveTenant } from "../common/tenant.js";

type CustomerRow = Database["public"]["Tables"]["customers"]["Row"];
type PortRow = Database["public"]["Tables"]["ports"]["Row"];
type ServiceRow = Database["public"]["Tables"]["services"]["Row"];
type VendorRow = Database["public"]["Tables"]["vendors"]["Row"];
type AgentRow = Database["public"]["Tables"]["agents"]["Row"];
const mapCustomer = (row: CustomerRow): Customer => ({ id: row.id, code: row.customer_code, name: row.company_name, trn: row.trn, vatNumber: row.vat_number, email: row.email, phone: row.phone, billingAddress: row.billing_address, defaultCurrency: row.default_currency, paymentTermsDays: row.payment_terms_days, active: row.active });
const mapPort = (row: PortRow, companyId: string): Port => ({ id: row.id, unLocode: row.un_locode?.trim() || null, name: row.name, countryCode: row.country_code.trim(), active: row.active, editable: row.company_id === companyId });
const mapService = (row: ServiceRow) => ({ id: row.id, code: row.code, name: row.name, defaultUom: row.default_uom, defaultCurrency: row.default_currency, defaultTaxRateId: row.default_tax_rate_id, active: row.active });
const mapVendor = (row: VendorRow): Vendor => ({ id: row.id, code: row.vendor_code, name: row.legal_name, trn: row.trn, email: row.email, phone: row.phone, address: row.address, defaultCurrency: row.default_currency.trim(), paymentTermsDays: row.payment_terms_days, active: row.active });
const mapAgent = (row: AgentRow): Agent => ({ id: row.id, name: row.name, email: row.email, phone: row.phone, notes: row.notes, active: row.active });

@Injectable()
export class MastersService {
  async deleteRecord(database: TransWaveDatabaseClient, userId: string, table: "customers" | "vendors" | "ports" | "services" | "branches" | "tax_rates", id: string) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN"]);
    const result = await database.from(table).delete().eq("company_id", tenant.companyId).eq("id", id).select("id").maybeSingle();
    if (result.error?.code === "23503") {
      throw new ConflictException(result.error.message.includes("LAST_ACTIVE_BRANCH")
        ? "The last active branch cannot be deleted."
        : "This record is linked to existing records and cannot be deleted.");
    }
    requireData(result.data, result.error, "Master record not found");
    return { deleted: true };
  }
  async list(database: TransWaveDatabaseClient, userId: string): Promise<MasterData> {
    const tenant = await resolveTenant(database, userId);
    const [customers, vendors, agents, ports, services, taxRates, branches, currencies] = await Promise.all([
      database.from("customers").select("*").order("company_name"),
      database.from("vendors").select("*").order("legal_name"),
      database.from("agents").select("*").order("name"),
      database.from("ports").select("*").order("name"),
      database.from("services").select("*").order("name"),
      database.from("tax_rates").select("id, code, category, rate, effective_from, effective_to").order("rate"),
      database.from("branches").select("id, code, name, emirate, address, trn, active").order("code"),
      database.from("currencies").select("code").order("code")
    ]);
    for (const result of [customers, vendors, agents, ports, services, taxRates, branches, currencies]) if (result.error) throwDatabaseError(result.error);
    return {
      customers: (customers.data ?? []).map(mapCustomer),
      vendors: (vendors.data ?? []).map(mapVendor),
      agents: (agents.data ?? []).map(mapAgent),
      ports: (ports.data ?? []).map(row => mapPort(row, tenant.companyId)),
      services: (services.data ?? []).map(mapService),
      taxRates: (taxRates.data ?? []).map(row => ({ id: row.id, code: row.code, category: row.category, rate: decimal(row.rate), effectiveFrom: row.effective_from, effectiveTo: row.effective_to })),
      branches: branches.data ?? [],
      currencies: (currencies.data ?? []).map(row => row.code.trim())
    };
  }

  async createAgent(database: TransWaveDatabaseClient, userId: string, input: SaveAgent) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS", "FINANCE"]);
    const result = await database.from("agents").insert({ company_id: tenant.companyId, name: input.name, email: input.email, phone: input.phone, notes: input.notes, active: input.active }).select("*").single();
    return mapAgent(requireData(result.data, result.error, "Agent was not created"));
  }

  async updateAgent(database: TransWaveDatabaseClient, userId: string, id: string, input: Partial<SaveAgent>) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS", "FINANCE"]);
    const values: Database["public"]["Tables"]["agents"]["Update"] = {};
    if (input.name !== undefined) values.name = input.name;
    if (input.email !== undefined) values.email = input.email;
    if (input.phone !== undefined) values.phone = input.phone;
    if (input.notes !== undefined) values.notes = input.notes;
    if (input.active !== undefined) values.active = input.active;
    const result = await database.from("agents").update(values).eq("id", id).eq("company_id", tenant.companyId).select("*").maybeSingle();
    return mapAgent(requireData(result.data, result.error, "Agent not found"));
  }

  async createVendor(database: TransWaveDatabaseClient, userId: string, input: SaveVendor) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS", "FINANCE"]);
    const result = await database.from("vendors").insert({ company_id: tenant.companyId, legal_name: input.name, trn: input.trn, email: input.email, phone: input.phone, address: input.address, default_currency: input.defaultCurrency, payment_terms_days: input.paymentTermsDays, active: input.active }).select("*").single();
    return mapVendor(requireData(result.data, result.error, "Vendor was not created"));
  }

  async updateVendor(database: TransWaveDatabaseClient, userId: string, id: string, input: Partial<SaveVendor>) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS", "FINANCE"]);
    const values: Database["public"]["Tables"]["vendors"]["Update"] = {};
    if (input.name !== undefined) values.legal_name = input.name;
    if (input.trn !== undefined) values.trn = input.trn;
    if (input.email !== undefined) values.email = input.email;
    if (input.phone !== undefined) values.phone = input.phone;
    if (input.address !== undefined) values.address = input.address;
    if (input.defaultCurrency !== undefined) values.default_currency = input.defaultCurrency;
    if (input.paymentTermsDays !== undefined) values.payment_terms_days = input.paymentTermsDays;
    if (input.active !== undefined) values.active = input.active;
    const result = await database.from("vendors").update(values).eq("id", id).eq("company_id", tenant.companyId).select("*").maybeSingle();
    return mapVendor(requireData(result.data, result.error, "Vendor not found"));
  }

  async createCustomer(database: TransWaveDatabaseClient, userId: string, input: SaveCustomer) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const result = await database.from("customers").insert({ company_id: tenant.companyId, customer_code: "", company_name: input.name, trn: input.trn, vat_number: input.vatNumber, email: input.email, phone: input.phone, billing_address: input.billingAddress, default_currency: input.defaultCurrency, payment_terms_days: input.paymentTermsDays, active: input.active }).select("*").single();
    return mapCustomer(requireData(result.data, result.error, "Customer was not created"));
  }

  async updateCustomer(database: TransWaveDatabaseClient, userId: string, id: string, input: Partial<SaveCustomer>) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const values: Database["public"]["Tables"]["customers"]["Update"] = {};
    if (input.name !== undefined) values.company_name = input.name;
    if (input.trn !== undefined) values.trn = input.trn;
    if (input.vatNumber !== undefined) values.vat_number = input.vatNumber;
    if (input.email !== undefined) values.email = input.email;
    if (input.phone !== undefined) values.phone = input.phone;
    if (input.billingAddress !== undefined) values.billing_address = input.billingAddress;
    if (input.defaultCurrency !== undefined) values.default_currency = input.defaultCurrency;
    if (input.paymentTermsDays !== undefined) values.payment_terms_days = input.paymentTermsDays;
    if (input.active !== undefined) values.active = input.active;
    const result = await database.from("customers").update(values).eq("id", id).eq("company_id", tenant.companyId).select("*").maybeSingle();
    return mapCustomer(requireData(result.data, result.error, "Customer not found"));
  }

  async createPort(database: TransWaveDatabaseClient, userId: string, input: SavePort) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const result = await database.from("ports").insert({ company_id: tenant.companyId, un_locode: input.unLocode, name: input.name, country_code: input.countryCode, active: input.active }).select("*").single();
    return mapPort(requireData(result.data, result.error, "Port was not created"), tenant.companyId);
  }

  async updatePort(database: TransWaveDatabaseClient, userId: string, id: string, input: Partial<SavePort>) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const values: Database["public"]["Tables"]["ports"]["Update"] = {};
    if (input.unLocode !== undefined) values.un_locode = input.unLocode;
    if (input.name !== undefined) values.name = input.name;
    if (input.countryCode !== undefined) values.country_code = input.countryCode;
    if (input.active !== undefined) values.active = input.active;
    const result = await database.from("ports").update(values).eq("id", id).eq("company_id", tenant.companyId).select("*").maybeSingle();
    if (!result.data && !result.error) throw new NotFoundException("Only company-created ports can be edited");
    return mapPort(requireData(result.data, result.error, "Port not found"), tenant.companyId);
  }

  async createService(database: TransWaveDatabaseClient, userId: string, input: SaveService) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const result = await database.from("services").insert({ company_id: tenant.companyId, code: input.code, name: input.name, default_uom: input.defaultUom, default_currency: input.defaultCurrency, default_tax_rate_id: input.defaultTaxRateId, active: input.active }).select("*").single();
    return mapService(requireData(result.data, result.error, "Service was not created"));
  }

  async updateService(database: TransWaveDatabaseClient, userId: string, id: string, input: Partial<SaveService>) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const values: Database["public"]["Tables"]["services"]["Update"] = {};
    if (input.code !== undefined) values.code = input.code;
    if (input.name !== undefined) values.name = input.name;
    if (input.defaultUom !== undefined) values.default_uom = input.defaultUom;
    if (input.defaultCurrency !== undefined) values.default_currency = input.defaultCurrency;
    if (input.defaultTaxRateId !== undefined) values.default_tax_rate_id = input.defaultTaxRateId;
    if (input.active !== undefined) values.active = input.active;
    const result = await database.from("services").update(values).eq("id", id).eq("company_id", tenant.companyId).select("*").maybeSingle();
    return mapService(requireData(result.data, result.error, "Service not found"));
  }

  async createBranch(database: TransWaveDatabaseClient, userId: string, input: SaveBranch) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const result = await database.from("branches").insert({ company_id: tenant.companyId, code: input.code, name: input.name, emirate: input.emirate, address: input.address, trn: input.trn, active: input.active }).select("id, code, name, emirate, address, trn, active").single();
    return requireData(result.data, result.error, "Branch was not created");
  }

  async updateBranch(database: TransWaveDatabaseClient, userId: string, id: string, input: Partial<SaveBranch>) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const values: Database["public"]["Tables"]["branches"]["Update"] = {};
    if (input.code !== undefined) values.code = input.code;
    if (input.name !== undefined) values.name = input.name;
    if (input.emirate !== undefined) values.emirate = input.emirate;
    if (input.address !== undefined) values.address = input.address;
    if (input.trn !== undefined) values.trn = input.trn;
    if (input.active !== undefined) values.active = input.active;
    const result = await database.from("branches").update(values).eq("id", id).eq("company_id", tenant.companyId).select("id, code, name, emirate, address, trn, active").maybeSingle();
    return requireData(result.data, result.error, "Branch not found");
  }

  async createTaxRate(database: TransWaveDatabaseClient, userId: string, input: SaveTaxRate) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const result = await database.from("tax_rates").insert({ company_id: tenant.companyId, code: input.code, category: input.category, rate: input.rate, effective_from: input.effectiveFrom, effective_to: input.effectiveTo }).select("id, code, category, rate, effective_from, effective_to").single();
    const row = requireData(result.data, result.error, "Tax rate was not created");
    return { id: row.id, code: row.code, category: row.category, rate: decimal(row.rate), effectiveFrom: row.effective_from, effectiveTo: row.effective_to };
  }

  async updateTaxRate(database: TransWaveDatabaseClient, userId: string, id: string, input: Partial<SaveTaxRate>) {
    const tenant = await requireTenantRole(database, userId, ["OWNER", "ADMIN", "OPERATIONS"]);
    const values: Database["public"]["Tables"]["tax_rates"]["Update"] = {};
    if (input.code !== undefined) values.code = input.code;
    if (input.category !== undefined) values.category = input.category;
    if (input.rate !== undefined) values.rate = input.rate;
    if (input.effectiveFrom !== undefined) values.effective_from = input.effectiveFrom;
    if (input.effectiveTo !== undefined) values.effective_to = input.effectiveTo;
    const result = await database.from("tax_rates").update(values).eq("id", id).eq("company_id", tenant.companyId).select("id, code, category, rate, effective_from, effective_to").maybeSingle();
    const row = requireData(result.data, result.error, "Tax rate not found");
    return { id: row.id, code: row.code, category: row.category, rate: decimal(row.rate), effectiveFrom: row.effective_from, effectiveTo: row.effective_to };
  }
}
