import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { InstallCommands } from "@/app/install/install-commands";
import Login from "@/app/login/page";
import Machines from "@/app/(legacy)/machines/page";
import Quality from "@/app/(legacy)/quality/page";
import Spend from "@/app/(legacy)/spend/page";
import { REDIRECTS } from "../next.config";

vi.mock("@/components/shell/frame", () => ({ Frame: () => null }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));

it("preserves a valid account but drops unrelated parameters from old bookmarks", async () => {
  const accounts = "a".repeat(32);
  for (const [page, path] of [[Quality, "/"], [Machines, "/devices"], [Spend, "/history"]] as const) {
    await expect(page({ searchParams: Promise.resolve({ accounts, query: "ignored" }) })).rejects.toThrow(new Error(path + "?accounts=" + accounts));
    await expect(page({ searchParams: Promise.resolve({ accounts: "invalid" }) })).rejects.toThrow(new Error(path));
  }
  const destinations = new Set(["/", "/history", "/devices", "/sources"]);
  for (const route of REDIRECTS) expect(destinations.has(route.destination)).toBe(true);
});

it("keeps sign-in in a password field, submits by POST and reports a failed login", async () => {
  const html = renderToStaticMarkup(await Login({ searchParams: Promise.resolve({ next: "/history", error: "invalid" }) }));
  expect(html).toContain('action="/api/login"');
  expect(html).toContain('method="post"');
  expect(html).toContain('type="password"');
  expect(html).toContain('value="/history"');
  expect(html).toContain('role="alert"');
});

it("keeps both install commands masked and explains what copying does", () => {
  const html = renderToStaticMarkup(createElement(InstallCommands, { initialKey: "fixture", origin: "" }));
  const blocks = [...html.matchAll(/<pre>([\s\S]*?)<\/pre>/g)];
  expect(blocks).toHaveLength(2);
  for (const [, code] of blocks) {
    expect(code).toContain("••••••••");
    expect(code).not.toContain("fixture");
  }
  expect(html).toContain("Copy includes your key");
});
