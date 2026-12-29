import assert from "node:assert/strict";
import test from "node:test";
import { isFullyIssuedJob } from "./jobs.service.js";

void test("jobs with pending charges stay in the working list", () => {
  assert.equal(isFullyIssuedJob([]), false);
  for (const invoiceStatus of [null, "DRAFT", "VOID"]) {
    assert.equal(isFullyIssuedJob([{ invoiceStatus }]), false);
    assert.equal(isFullyIssuedJob([{ invoiceStatus: "ISSUED" }, { invoiceStatus }]), false);
  }
});

void test("all charges must be issued for a job to appear as fully invoiced", () => {
  assert.equal(isFullyIssuedJob([{ invoiceStatus: "ISSUED" }, { invoiceStatus: "ISSUED" }]), true);
});
