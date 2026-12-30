import { describe, expect, it } from "vitest";
import manifest from "../src/app/manifest";

describe("web manifest", () => {
  it("installs standalone from / with both icons", () => {
    const m = manifest();
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/");
    expect(m.icons?.map((i) => i.src)).toEqual(["/icon", "/apple-icon"]);
  });
});
