import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

type Route = { GET: (request?: Request) => Promise<Response> };
type Release = {
  version: string;
  version_code: number;
  apk_url?: string;
  filename?: string;
  apk_sha256?: string;
  release_notes: string[];
};
type Metadata = Release & {
  release_history: Release[];
  rollback_releases: Release[];
};

const metadataFixture = JSON.parse(readFileSync(new URL("../app/api/mobile-version/release-history.json", import.meta.url), "utf8"));
const nextServer = {
  NextResponse: {
    json: (value: unknown, init?: ResponseInit) => Response.json(value, init),
    redirect: (url: string | URL, status = 307) => new Response(null, {
      status,
      headers: { location: String(url) },
    }),
  },
};

function loadRoute(path: string): Route {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} as Record<string, unknown> };
  new Function("module", "exports", "require", compiled)(module, module.exports, (name: string) => {
    if (name === "next/server") return nextServer;
    if (name === "./release-history.json") return metadataFixture;
    throw new Error(`Unexpected route dependency: ${name}`);
  });
  return module.exports as Route;
}

const versionRoute = loadRoute("../app/api/mobile-version/route.ts");
const apkRoute = loadRoute("../app/api/mobile-apk/route.ts");

async function readMetadata() {
  const response = await versionRoute.GET();
  return { response, body: await response.json() as Metadata };
}

function assertSignedCdnUrl(value: string) {
  assert.match(value, /^https:\/\//);
  assert.match(value, /\.apk\?Expires=/);
  assert.match(value, /Signature=/);
  assert.match(value, /Key-Pair-Id=/);
  assert.doesNotMatch(value, /\/api\/mobile-apk/);
}

test("version metadata publishes the exact forward release and a real SHA-256 filename", async () => {
  const { response, body } = await readMetadata();
  assert.equal(response.status, 200);
  assert.equal(body.version, "1.2.83");
  assert.equal(body.version_code, 1311);
  assert.equal(body.filename, "Caribex-Warehouse-Management-1.2.83-1311-release.apk");
  assert.equal(body.apk_sha256, "8ae5825164ce462383e7c9ea88f2a1e3fa933656fe99797555211917b30d2e92");
  assert.ok(body.release_notes.some((note) => /security|authentication/i.test(note)));
});

test("metadata puts the 1.2.82/code 1312 rollback first and retains the older rollback separately", async () => {
  const { body } = await readMetadata();
  const forward = body;
  const [rollback, olderRollback] = body.rollback_releases;
  assert.equal(rollback.version, "1.2.82");
  assert.equal(rollback.version_code, 1312);
  assert.equal(rollback.filename, "Caribex-Warehouse-Management-1.2.82-1312-rollback.apk");
  assert.equal(rollback.apk_sha256, "9e17b700fb1ee7748f1f32c81dcc00f7c99ba47692c000c551256aa35d4aece6");
  assert.notEqual(rollback.apk_sha256, forward.apk_sha256);
  assert.equal(rollback.apk_url, "https://www.caribexlogisticsgroup.com/api/mobile-apk?rollback=1");
  assert.equal(olderRollback.version, "1.2.81");
  assert.equal(olderRollback.version_code, 1310);
  assertSignedCdnUrl(olderRollback.apk_url ?? "");
});

test("the historical 1.2.82 entry keeps its old checksum and does not inherit forward security notes", async () => {
  const { body } = await readMetadata();
  const historical = body.release_history.find((release) => release.version === "1.2.82" && release.version_code === 1309);
  assert.ok(historical);
  assert.equal(historical.apk_sha256, "0894ea990ba9feb8cfa7e8135b3033af5517160c84270d5de7be25cafb603f40");
  assertSignedCdnUrl(historical.apk_url ?? "");
  const newSecurityNotes = body.release_notes.filter((note) => /security|authentication/i.test(note));
  assert.ok(newSecurityNotes.length > 0);
  assert.ok(newSecurityNotes.every((note) => !historical.release_notes.includes(note)));
});

test("version metadata is explicitly marked no-store", async () => {
  const { response } = await readMetadata();
  assert.equal(response.headers.get("cache-control"), "no-store, max-age=0");
});

test("forward APK redirect is a stable full signed CDN URL and ignores legacy parameters", async () => {
  const first = await apkRoute.GET(new Request("https://fixture.invalid/api/mobile-apk?download_attempt=1"));
  const second = await apkRoute.GET(new Request("https://fixture.invalid/api/mobile-apk?download_attempt=2&cacheBust=random"));
  assert.equal(first.status, 302);
  assert.equal(first.headers.get("cache-control"), "no-store, max-age=0");
  assert.equal(first.headers.get("location"), second.headers.get("location"));
  assertSignedCdnUrl(first.headers.get("location") ?? "");
});

test("rollback APK redirect is distinct, stable, secure, and ignores legacy parameters", async () => {
  const forward = await apkRoute.GET(new Request("https://fixture.invalid/api/mobile-apk"));
  const first = await apkRoute.GET(new Request("https://fixture.invalid/api/mobile-apk?rollback=1&download_attempt=1"));
  const second = await apkRoute.GET(new Request("https://fixture.invalid/api/mobile-apk?rollback=1&download_attempt=2"));
  assert.equal(first.status, 302);
  assert.equal(first.headers.get("cache-control"), "no-store, max-age=0");
  assert.equal(first.headers.get("location"), second.headers.get("location"));
  assert.notEqual(first.headers.get("location"), forward.headers.get("location"));
  assertSignedCdnUrl(first.headers.get("location") ?? "");
});
