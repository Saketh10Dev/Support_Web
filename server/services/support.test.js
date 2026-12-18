const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  ensureCustomerBank,
  getCustomerBankId,
  retainInteraction
} = require("./support");

test("customer bank IDs are scoped and validated", () => {
  assert.equal(getCustomerBankId("customer_42"), "orbitdesk-customer-customer_42");
  assert.throws(() => getCustomerBankId("customer/other"), /invalid ID/i);
});

test("concurrent bank initialization shares one in-flight request", async () => {
  let createCount = 0;
  const hindsight = {
    async createBank() {
      createCount++;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  const [first, second] = await Promise.all([
    ensureCustomerBank(hindsight, "parallel-customer"),
    ensureCustomerBank(hindsight, "parallel-customer")
  ]);
  assert.equal(first, "orbitdesk-customer-parallel-customer");
  assert.equal(second, first);
  assert.equal(createCount, 1);
});

test("an already-created remote bank is treated as success", async () => {
  const hindsight = {
    async createBank() {
      throw new Error("Bank already exists");
    }
  };
  assert.equal(
    await ensureCustomerBank(hindsight, "existing-customer"),
    "orbitdesk-customer-existing-customer"
  );
});

test("retained interactions use a stable replaceable document identifier", async () => {
  let retained;
  const hindsight = {
    async createBank() {},
    async retain(_bankId, content, options) {
      retained = { content, options };
    }
  };
  await retainInteraction({
    hindsight,
    customerId: "idempotent-customer",
    interactionId: "saved-message-29",
    customerMessage: "I need help with my order.",
    agentReply: "I can look into that."
  });
  assert.equal(retained.options.documentId, "saved-message-29");
  assert.equal(retained.options.updateMode, "replace");
});
