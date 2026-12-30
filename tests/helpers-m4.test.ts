// Pure-rule rows of HelperBranches7 (accounts-shared) and HelperBranches13 (db error classes), values taken from the frames.
import { describe, expect, it } from "vitest";
import {
  accountFromCookieHeader, accountIds, accountLabel, chooseAccount, isMultiAccount, normalizeAccount, normalizeAccountSpec, selectedAccounts,
  type AccountInfo,
} from "../src/lib/accounts-shared";
import { accountOf, CODEX, toolOf } from "../src/lib/tools";
import { DbUnavailable, isUnreachable } from "../src/lib/db";

const A = "a".repeat(32), B = "b".repeat(32);
const info = (account: string, email: string | null = null, displayName: string | null = null) => ({ account, email, displayName }) as AccountInfo;

describe("accounts-shared", () => {
  it("normalizeAccount accepts 16-64 lowercase hex or unknown", () => {
    expect(normalizeAccount(A)).toBe(A);
    expect(normalizeAccount("unknown")).toBe("unknown");
    for (const bad of ["A".repeat(32), "a".repeat(15), "a".repeat(65), "", 5, null]) expect(normalizeAccount(bad)).toBeNull();
  });
  it("accountLabel falls back email, name, Unknown account, Account + 8", () => {
    expect(accountLabel(info(A, "me@x", "Me"))).toBe("me@x");
    expect(accountLabel(info(A, "", "Me"))).toBe("Me");
    expect(accountLabel(info("unknown"))).toBe("Unknown account");
    expect(accountLabel(info(A))).toBe("Account aaaaaaaa");
  });
  it("normalizeAccountSpec sorts, dedupes, caps at 50, rejects bad parts", () => {
    expect(normalizeAccountSpec("all")).toBe("all");
    expect(normalizeAccountSpec("ALL")).toBeNull();
    expect(normalizeAccountSpec(5)).toBeNull();
    expect(normalizeAccountSpec(`${B},${A},${A}`)).toBe(`${A},${B}`);
    expect(normalizeAccountSpec(`unknown,${A}`)).toBe(`${A},unknown`);
    expect(normalizeAccountSpec(`${A},`)).toBeNull();
    expect(normalizeAccountSpec("")).toBeNull();
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i.toString(16).padStart(16, "0")).join(",");
    expect(normalizeAccountSpec(ids(50))).not.toBeNull();
    expect(normalizeAccountSpec(ids(51))).toBeNull();
  });
  it("accountIds, isMultiAccount", () => {
    expect([accountIds(null), accountIds(""), accountIds("all")]).toEqual([[], [], []]);
    expect(accountIds("a,,b")).toEqual(["a", "b"]);
    expect(isMultiAccount("all")).toBe(true);
    expect(isMultiAccount(`${A},${B}`)).toBe(true);
    expect(isMultiAccount(`${A},`)).toBe(false);
  });
  it("a Codex account is its own kind and never part of all", () => {
    const X = accountOf(CODEX, "d".repeat(64));
    expect([X, A, `${X.slice(0, 63)}'`, null].map((a) => toolOf(a).id)).toEqual(["codex", "claude", "claude", "claude"]);
    expect(selectedAccounts([{ account: A }, { account: X }], "all")).toEqual([{ account: A }]);
    expect(chooseAccount([{ account: X }, { account: A }], null)).toMatchObject({ account: A, why: "default" });
    expect(chooseAccount([{ account: X }, { account: A }], X)).toMatchObject({ account: X, why: "remembered" });
    expect(chooseAccount([{ account: X }, { account: A }], `${A},${X}`)).toMatchObject({ account: A, why: "default" });
  });
  it("chooseAccount", () => {
    const accs = [{ account: A }, { account: B }];
    expect(chooseAccount([], A).kind).toBe("none");
    expect(chooseAccount([{ account: A }], B)).toMatchObject({ why: "single" });
    expect(chooseAccount(accs, "all")).toMatchObject({ account: A, why: "default" });
    expect(chooseAccount(accs, `${B},zz`)).toMatchObject({ account: B, why: "remembered" });
    expect(chooseAccount(accs, "zz")).toMatchObject({ account: A, why: "default" });
    expect(chooseAccount(accs, null)).toMatchObject({ account: A, why: "default" });
  });
  it("accountFromCookieHeader", () => {
    expect(accountFromCookieHeader(`ctt_account=${A}`)).toBe(A);
    expect(accountFromCookieHeader(`a=1; ctt_account=${encodeURIComponent(`${B},${A}`)}`)).toBe(`${A},${B}`);
    expect(accountFromCookieHeader(`xctt_account=${A}`)).toBeNull();
    expect(accountFromCookieHeader("ctt_account=")).toBeNull();
    expect(accountFromCookieHeader("ctt_account=all")).toBe("all");
    expect(accountFromCookieHeader(undefined)).toBeNull();
    expect(accountFromCookieHeader("ctt_account=%E0%A4%A")).toBeNull();
  });
});

describe("db error classes", () => {
  const code = (c: unknown) => Object.assign(new Error("x"), { code: c });
  it("unreachable", () => {
    for (const c of ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "53300", "08006", "28P01", "3D000", "57P01"]) expect(isUnreachable(code(c))).toBe(true);
    expect(isUnreachable(new DbUnavailable("x"))).toBe(true);
    expect(isUnreachable(Object.assign(new Error("x"), { sourceError: new Error("y") }))).toBe(true);
    expect(isUnreachable(Object.assign(new AggregateError([new Error("a"), code("ECONNREFUSED")]), {}))).toBe(true);
    expect(isUnreachable(new Error("Connection terminated unexpectedly"))).toBe(true);
    expect(isUnreachable(new Error("timeout exceeded when trying to connect"))).toBe(true);
  });
  it("reachable errors and non-errors", () => {
    for (const c of ["57014", "42P01", "23505", 8006]) expect(isUnreachable(code(c))).toBe(false);
    expect(isUnreachable("ECONNREFUSED")).toBe(false);
    expect(isUnreachable(null)).toBe(false);
    expect(isUnreachable(new Error("syntax error"))).toBe(false);
    expect(isUnreachable(new AggregateError([new Error("a")]))).toBe(false);
  });
});
