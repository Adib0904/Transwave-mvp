import { BadRequestException, Body, Controller, Delete, Get, Inject, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { saveAgentSchema, saveBranchSchema, saveCustomerSchema, savePortSchema, saveServiceSchema, saveTaxRateSchema, saveVendorSchema, updateTaxRateSchema, type SaveAgent, type SaveBranch, type SaveCustomer, type SavePort, type SaveService, type SaveTaxRate, type SaveVendor } from "@transwave/contracts";
import { SupabaseAuthGuard } from "../auth/supabase-auth.guard.js";
import type { AuthenticatedRequest } from "../auth/authenticated-request.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
import { MastersService } from "./masters.service.js";

@ApiTags("master data")
@ApiBearerAuth()
@UseGuards(SupabaseAuthGuard)
@Controller("masters")
export class MastersController {
  constructor(@Inject(MastersService) private readonly masters: MastersService) {}
  @Get() list(@Req() request: AuthenticatedRequest) { return this.masters.list(request.database, request.auth.userId); }
  @Delete(":kind/:id") deleteRecord(@Req() request: AuthenticatedRequest, @Param("kind") kind: string, @Param("id", ParseUUIDPipe) id: string) {
    switch (kind) {
      case "customers": case "vendors": case "ports": case "services": case "branches":
        return this.masters.deleteRecord(request.database, request.auth.userId, kind, id);
      case "tax-rates":
        return this.masters.deleteRecord(request.database, request.auth.userId, "tax_rates", id);
      default: throw new BadRequestException("This master record type cannot be deleted");
    }
  }
  @Post("customers") createCustomer(@Req() request: AuthenticatedRequest, @Body(new ZodValidationPipe(saveCustomerSchema)) input: SaveCustomer) { return this.masters.createCustomer(request.database, request.auth.userId, input); }
  @Patch("customers/:id") updateCustomer(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(saveCustomerSchema.partial())) input: Partial<SaveCustomer>) { return this.masters.updateCustomer(request.database, request.auth.userId, id, input); }
  @Post("vendors") createVendor(@Req() request: AuthenticatedRequest, @Body(new ZodValidationPipe(saveVendorSchema)) input: SaveVendor) { return this.masters.createVendor(request.database, request.auth.userId, input); }
  @Patch("vendors/:id") updateVendor(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(saveVendorSchema.partial())) input: Partial<SaveVendor>) { return this.masters.updateVendor(request.database, request.auth.userId, id, input); }
  @Post("agents") createAgent(@Req() request: AuthenticatedRequest, @Body(new ZodValidationPipe(saveAgentSchema)) input: SaveAgent) { return this.masters.createAgent(request.database, request.auth.userId, input); }
  @Patch("agents/:id") updateAgent(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(saveAgentSchema.partial())) input: Partial<SaveAgent>) { return this.masters.updateAgent(request.database, request.auth.userId, id, input); }
  @Post("ports") createPort(@Req() request: AuthenticatedRequest, @Body(new ZodValidationPipe(savePortSchema)) input: SavePort) { return this.masters.createPort(request.database, request.auth.userId, input); }
  @Patch("ports/:id") updatePort(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(savePortSchema.partial())) input: Partial<SavePort>) { return this.masters.updatePort(request.database, request.auth.userId, id, input); }
  @Post("services") createService(@Req() request: AuthenticatedRequest, @Body(new ZodValidationPipe(saveServiceSchema)) input: SaveService) { return this.masters.createService(request.database, request.auth.userId, input); }
  @Patch("services/:id") updateService(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(saveServiceSchema.partial())) input: Partial<SaveService>) { return this.masters.updateService(request.database, request.auth.userId, id, input); }
  @Post("branches") createBranch(@Req() request: AuthenticatedRequest, @Body(new ZodValidationPipe(saveBranchSchema)) input: SaveBranch) { return this.masters.createBranch(request.database, request.auth.userId, input); }
  @Patch("branches/:id") updateBranch(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(saveBranchSchema.partial())) input: Partial<SaveBranch>) { return this.masters.updateBranch(request.database, request.auth.userId, id, input); }
  @Post("tax-rates") createTaxRate(@Req() request: AuthenticatedRequest, @Body(new ZodValidationPipe(saveTaxRateSchema)) input: SaveTaxRate) { return this.masters.createTaxRate(request.database, request.auth.userId, input); }
  @Patch("tax-rates/:id") updateTaxRate(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(updateTaxRateSchema)) input: Partial<SaveTaxRate>) { return this.masters.updateTaxRate(request.database, request.auth.userId, id, input); }
}
