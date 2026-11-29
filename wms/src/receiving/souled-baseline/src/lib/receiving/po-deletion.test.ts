import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deletionSucceeded } from "./po-deletion";

describe("authoritative PO deletion outcomes", () => {
  it("never counts a nonexistent/zero-row PO as deleted", () => {
    assert.equal(deletionSucceeded({ state: "not_found", message: "No deletion occurred" }), false);
  });
  it("retains a PO on failure or concurrent change", () => {
    assert.equal(deletionSucceeded({ state: "blocked", message: "Active receipt" }), false);
    assert.equal(deletionSucceeded({ state: "changed", message: "Review again" }), false);
  });
  it("recognizes an authoritative archive and retry without another deletion", () => {
    assert.equal(deletionSucceeded({ state: "archived", message: "History retained" }), true);
    assert.equal(deletionSucceeded({ state: "already_resolved", message: "Already archived" }), true);
  });
});