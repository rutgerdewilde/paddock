import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { check } from "./check.js";
import { SpecSchema, type Spec } from "./schema.js";

/** Parses, validates and reference-checks a spec file. Throws on any error. */
export function loadSpec(file: string): Spec {
  const parsed = SpecSchema.safeParse(parse(readFileSync(file, "utf8")));
  if (!parsed.success) {
    throw new Error(`${file} is not a valid spec:\n` + parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"));
  }
  const errors = check(parsed.data).filter((i) => i.level === "error");
  if (errors.length) throw new Error(`${file} has errors:\n` + errors.map((i) => `  ${i.where}: ${i.message}`).join("\n"));
  return parsed.data;
}
