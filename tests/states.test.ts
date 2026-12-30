import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
import { AccountsGate } from "../src/components/dashboard/states";

describe("AccountsGate", () => {
  it("shows the empty state with Check again when no account exists", () => {
    const out = renderToString(h(AccountsGate, { accounts: [], children: "body" }));
    expect(out).toContain("No usage uploaded yet.");
    expect(out).toContain("Check again");
  });
  it("shows an alert with Retry when the account list failed", () => {
    const out = renderToString(h(AccountsGate, { accounts: null, children: "body" }));
    expect(out).toContain("Could not load the accounts.");
    expect(out).toContain('role="alert"');
    expect(out).toContain("Retry");
  });
  it("renders the page when accounts exist", () => {
    expect(renderToString(h(AccountsGate, { accounts: [{}], children: "body" }))).toContain("body");
  });
});
