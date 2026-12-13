import { readFileSync } from "node:fs";
import { test, expect } from "vite-plus/test";
import { versions } from "../harness/versions.ts";

test("the browser image matches the Playwright client", () => {
  const image = readFileSync("Dockerfile", "utf8").match(
    /^FROM mcr\.microsoft\.com\/playwright:v([\d.]+)-\S+ AS browser$/m,
  );
  expect(image?.[1]).toBe(versions.playwright);
});

test("harness pins match the declared dependency versions", () => {
  const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
  };
  const declared = { ...manifest.dependencies, ...manifest.devDependencies };
  expect({
    effect: declared["effect"],
    "@effect/platform-node": declared["@effect/platform-node"],
    "@playwright/test": declared["@playwright/test"],
    "stremio-addon-sdk": declared["stremio-addon-sdk"],
    "stremio-addon-client": declared["stremio-addon-client"],
    "stremio-addon-linter": declared["stremio-addon-linter"],
  }).toEqual({
    effect: versions.effect,
    "@effect/platform-node": versions.effect,
    "@playwright/test": versions.playwright,
    "stremio-addon-sdk": versions.sdk,
    "stremio-addon-client": versions.client,
    "stremio-addon-linter": versions.linter,
  });
});
