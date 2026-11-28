import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { envExampleKeys, envSchema, keysInEnvExample, loadEnv, RUNTIME_ENV_ALLOWLIST } from "../src/server/env";

const ROOT = path.resolve(".");

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry === "coverage") continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      found.push(...sourceFiles(full));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry)) found.push(full);
  }
  return found;
}

function processEnvNames(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/process\.env\.([A-Za-z0-9_]+)/g)) {
    const name = match[1];
    if (name) names.push(name);
  }
  for (const match of source.matchAll(/process\.env\[['"]([A-Za-z0-9_]+)['"]\]/g)) {
    const name = match[1];
    if (name) names.push(name);
  }
  return names;
}

const exampleText = readFileSync(path.join(ROOT, ".env.example"), "utf8");

describe("env example", () => {
  it("lists the same keys as the schema", () => {
    const fromFile = envExampleKeys(path.join(ROOT, ".env.example")).sort();
    const fromSchema = Object.keys(envSchema.shape).sort();
    expect(fromFile).toEqual(fromSchema);
  });

  it("parses the committed example", () => {
    const source: NodeJS.ProcessEnv = {};
    for (const key of keysInEnvExample(exampleText)) {
      const line = exampleText.split("\n").find((row) => row.startsWith(`${key}=`));
      source[key] = line?.slice(key.length + 1) ?? "";
    }
    expect(() => loadEnv(source)).not.toThrow();
  });

  it("allows 0.0.0.0 for cloud hosts (Railway/Fly)", () => {
    expect(loadEnv({ HOST: "0.0.0.0" }).HOST).toBe("0.0.0.0");
  });

  it("rejects an unknown mode", () => {
    expect(() => loadEnv({ CORTEX_MODE: "prod" })).toThrow(/CORTEX_MODE/);
  });

  it("keeps every process.env read inside the example or the runtime allowlist", () => {
    const allowed = new Set<string>([...Object.keys(envSchema.shape), ...RUNTIME_ENV_ALLOWLIST]);
    const offenders: string[] = [];
    const roots = ["src", "evals"].map((dir) => path.join(ROOT, dir));
    for (const file of roots.flatMap((dir) => sourceFiles(dir))) {
      const text = readFileSync(file, "utf8");
      for (const name of processEnvNames(text)) {
        if (!allowed.has(name)) offenders.push(`${path.relative(ROOT, file)}: ${name}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
