// 사진 인식(OCR) 헤더 (next.config.ts): 업로드 화면은 전체 CSP 보다 좁게만, wasm 은 워커 진입 파일 한 경로에만,
// /ocr/* 자산은 불변 캐시, 그 밖의 경로는 헤더가 그대로다. 워커 진입 파일 경로가 "업로드 화면 밖 헤더 불변"의 유일한 예외다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import nextConfig from "../next.config.ts";
import { root } from "./source-contract-helpers.ts";

type Rule = { source: string; headers: { key: string; value: string }[] };

const UPLOAD = "/app/import/photo";
const ASSETS = "/ocr/:path*";
// 같은 진입 파일이 로컬 빌드에서는 /_next/static/chunks/, 불변 정적 자산을 켠 빌드(Vercel 어댑터)에서는 /_next/static/immutable/chunks/ 로 나간다
const WORKER_FILE = ":file(turbopack-worker-[^/]+\\.js)";
const WORKERS = [`/_next/static/chunks/${WORKER_FILE}`, `/_next/static/immutable/chunks/${WORKER_FILE}`];
const WORKER_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
const OCR_SOURCES = [UPLOAD, ASSETS, ...WORKERS];

async function rules(): Promise<Rule[]> {
  return ((await nextConfig.headers?.()) ?? []) as Rule[];
}

// 이 설정이 쓰는 형태(/:path*, /x/:path*, /x/:slug, /x/:file(정규식), 정확한 경로)만 해석하는 작은 매처. 다른 형태가 생기면 시험이 실패해 알린다.
function matches(source: string, path: string): boolean {
  if (source.endsWith("/:path*")) {
    const base = source.slice(0, -"/:path*".length);
    return base === "" || path === base || path.startsWith(`${base}/`);
  }
  if (source.endsWith("/:slug")) {
    const base = source.slice(0, -"/:slug".length);
    const rest = path.startsWith(`${base}/`) ? path.slice(base.length + 1) : "";
    return rest.length > 0 && !rest.includes("/");
  }
  const param = /^(.*)\/:file\((.+)\)$/.exec(source);
  if (param) {
    const [, base, pattern] = param as unknown as [string, string, string];
    return path.startsWith(`${base}/`) && new RegExp(`^(?:${pattern})$`).test(path.slice(base.length + 1));
  }
  assert.doesNotMatch(source, /[:*()?]/, `지원하지 않는 패턴: ${source}`);
  return source === path;
}

// 같은 키는 뒤 규칙이 앞 규칙을 덮어쓴다 (Next headers 의 동작)
function effective(list: Rule[], path: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rule of list) if (matches(rule.source, path)) for (const h of rule.headers) map.set(h.key, h.value);
  return map;
}

function directives(csp: string): Map<string, string> {
  return new Map(csp.split("; ").map((d) => [d.split(" ")[0]!, d]));
}

test("업로드 화면 CSP: 전체 규칙보다 뒤, CSP 하나만, 전체보다 좁게만(wasm·blob·https 이미지 없음)", async () => {
  const list = await rules();
  const allIndex = list.findIndex((r) => r.source === "/:path*");
  const index = list.findIndex((r) => r.source === UPLOAD);
  assert.ok(index > allIndex && allIndex >= 0);
  assert.equal(list[index]!.headers.length, 1, "CSP 외의 헤더는 바꾸지 않는다");
  const csp = list[index]!.headers[0]!;
  assert.equal(csp.key, "Content-Security-Policy");
  const d = directives(csp.value);
  assert.equal(d.get("script-src"), "script-src 'self' 'unsafe-inline'");
  assert.equal(d.get("worker-src"), "worker-src 'self'");
  assert.equal(d.get("connect-src"), "connect-src 'self'", "사진·결과를 외부로 보내지 못하게 같은 출처만");
  assert.equal(d.get("img-src"), "img-src 'self' data: blob:");
  assert.equal(d.get("default-src"), "default-src 'self'");
  assert.equal(d.get("object-src"), "object-src 'none'");
  assert.equal(d.get("base-uri"), "base-uri 'self'");
  assert.equal(d.get("frame-ancestors"), "frame-ancestors 'none'");
  assert.doesNotMatch(csp.value, /wasm-unsafe-eval|'unsafe-eval'|\*/);
  assert.doesNotMatch(d.get("worker-src")!, /blob:/);
  // 전체 CSP 에 없는 출처를 더하지 않는다 (지시어별 출처가 전체 CSP 의 같은 지시어(없으면 default-src)의 부분집합)
  const global = directives(effective(list, "/app").get("Content-Security-Policy") ?? "");
  for (const [name, value] of d) {
    const base = (global.get(name) ?? global.get("script-src") ?? "").split(" ").slice(1);
    for (const src of value.split(" ").slice(1)) assert.ok(base.includes(src), `${name} ${src}`);
  }
});

test("워커 진입 파일(두 서빙 경로의 같은 파일)에만 워커 전용 CSP: wasm 컴파일만 열고 'unsafe-inline'·'unsafe-eval'·blob 없음", async () => {
  const list = await rules();
  const allIndex = list.findIndex((r) => r.source === "/:path*");
  for (const source of WORKERS) {
    const index = list.findIndex((r) => r.source === source);
    assert.ok(index > allIndex && allIndex >= 0, source);
    assert.deepEqual(list[index]!.headers, [{ key: "Content-Security-Policy", value: WORKER_CSP }], source);
  }
  assert.doesNotMatch(WORKER_CSP, /'unsafe-inline'|'unsafe-eval'|blob:|https:|\*/);
  // wasm 을 여는 규칙은 이 두 개뿐(파일 이름 정규식 같음)
  const wasmRules = list.filter((r) => r.headers.some((h) => h.value.includes("wasm-unsafe-eval")));
  assert.deepEqual(wasmRules.map((r) => r.source), WORKERS);
  for (const dir of ["/_next/static/chunks", "/_next/static/immutable/chunks"]) {
    for (const name of ["turbopack-worker-2ru9m5gbh1na6.js", "turbopack-worker-a_b-c.js"]) {
      assert.equal(effective(list, `${dir}/${name}`).get("Content-Security-Policy"), WORKER_CSP, `${dir}/${name}`);
    }
  }
});

test("다른 경로의 헤더는 OCR 규칙이 없을 때와 같다 (/_next/static 의 다른 파일·페이지·API 포함)", async () => {
  const list = await rules();
  const without = list.filter((r) => !OCR_SOURCES.includes(r.source));
  assert.equal(list.length - without.length, OCR_SOURCES.length);
  const paths = [
    "/", "/login", "/app", "/app/import", "/app/import/photos", "/app/import/photo/x", "/app/share", "/s/abc", "/join/abc", "/guide/abc",
    "/api/health", "/api/auth/session", "/ocrx",
    "/_next/static/chunks/a.js", "/_next/static/chunks/turbopack-1yuwv6457b8y0.js", "/_next/static/chunks/turbopack-worker-a.js.map",
    "/_next/static/chunks/sub/turbopack-worker-a.js", "/_next/static/chunks/xturbopack-worker-a.js", "/_next/static/media/turbopack-worker-a.js",
    "/_next/static/media/ort-wasm-simd-threaded.38dh_vup27riw.wasm", "/_next/static/css/a.css",
    "/_next/static/immutable/chunks/a.js", "/_next/static/immutable/chunks/turbopack-worker-a.js.map", "/_next/static/immutable/media/x.wasm",
    "/_next/static/immutable/turbopack-worker-a.js", "/_next/static/immutable/chunks/sub/turbopack-worker-a.js",
    "/_next/static/immutable/css/a.css", "/_next/static/immutable/media/turbopack-worker-a.js", "/_next/static/immutable/chunks/xturbopack-worker-a.js",
  ];
  for (const path of paths) assert.deepEqual(effective(list, path), effective(without, path), path);
  const global = effective(list, "/app").get("Content-Security-Policy") ?? "";
  assert.doesNotMatch(global, /wasm-unsafe-eval|worker-src/);
  // 업로드 화면도 CSP 외의 보안 헤더는 전체 규칙 그대로
  const upload = effective(list, UPLOAD);
  const app = effective(list, "/app");
  for (const key of ["X-Frame-Options", "X-Content-Type-Options", "Referrer-Policy", "Strict-Transport-Security", "Permissions-Policy"]) {
    assert.equal(upload.get(key), app.get(key), key);
  }
});

test("/ocr/* 자산은 1년 불변 캐시(private, 공유 캐시 제외), 다른 경로에는 Cache-Control 을 붙이지 않는다", async () => {
  const list = await rules();
  const rule = list.find((r) => r.source === ASSETS);
  assert.ok(rule);
  assert.deepEqual(rule.headers, [{ key: "Cache-Control", value: "private, max-age=31536000, immutable" }]);
  assert.equal(effective(list, "/ocr/models/a.onnx").get("Cache-Control"), "private, max-age=31536000, immutable");
  assert.equal(effective(list, "/ocr/models/a.onnx").get("Content-Security-Policy"), effective(list, "/").get("Content-Security-Policy"));
  assert.equal(effective(list, UPLOAD).has("Cache-Control"), false);
  assert.equal(effective(list, "/app").has("Cache-Control"), false);
});

function run(args: string[], env: Record<string, string | undefined>) {
  const out = spawnSync(process.execPath, [path.join(root, "scripts/check-ocr-worker.mjs"), ...args], { encoding: "utf8", env: { ...process.env, VERCEL: undefined, ...env } });
  return { status: out.status, output: `${out.stdout}${out.stderr}` };
}

/** 가짜 작업 폴더(파일 경로 → 내용, 링크 경로 → 대상 경로)를 --root 로 넘겨 후보 탐색을 돌린다 */
function checkRoot(files: Record<string, string>, vercel: boolean, { env = {}, links = {} }: { env?: Record<string, string>; links?: Record<string, string> } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "myfp-ocr-root-"));
  try {
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), body);
    }
    for (const [link, target] of Object.entries(links)) {
      mkdirSync(path.dirname(path.join(dir, link)), { recursive: true });
      symlinkSync(path.join(dir, target), path.join(dir, link), process.platform === "win32" ? "junction" : "dir");
    }
    return run([`--root=${dir}`], { VERCEL: vercel ? "1" : undefined, ...env });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function checkWorker(files: Record<string, string> | null, srcFiles?: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "myfp-ocr-worker-"));
  try {
    const chunks = path.join(dir, "chunks");
    if (files) {
      mkdirSync(chunks);
      for (const [name, body] of Object.entries(files)) writeFileSync(path.join(chunks, name), body);
    }
    const args = [path.join(root, "scripts/check-ocr-worker.mjs"), chunks];
    if (srcFiles) {
      const src = path.join(dir, "src");
      mkdirSync(src);
      for (const [name, body] of Object.entries(srcFiles)) writeFileSync(path.join(src, name), body);
      args.push(src);
    }
    const out = spawnSync(process.execPath, args, { encoding: "utf8" });
    return { status: out.status, output: `${out.stdout}${out.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("빌드 뒤 확인: 진입 파일이 규칙과 맞고 앱이 참조할 때만 통과, 이름이 바뀌거나 여러 개·미참조·폴더 없음이면 실패", () => {
  const page = (entry: string) => `x("static/chunks/${entry}",["static/chunks/1.js"])`;
  assert.equal(checkWorker({ "turbopack-worker-abc123.js": "w", "41-page.js": page("turbopack-worker-abc123.js") }).status, 0);
  const renamed = checkWorker({ "worker-entry-abc123.js": "w", "41-page.js": page("worker-entry-abc123.js") });
  assert.equal(renamed.status, 1);
  assert.match(renamed.output, /이름이 바뀌었을 수/);
  assert.match(renamed.output, /worker-entry-abc123\.js/);
  const two = checkWorker({ "turbopack-worker-a.js": "w", "turbopack-worker-b.js": "w", "p.js": page("turbopack-worker-a.js") });
  assert.equal(two.status, 1);
  assert.match(two.output, /2개/);
  const orphan = checkWorker({ "turbopack-worker-abc123.js": "w", "41-page.js": "no reference" });
  assert.equal(orphan.status, 1);
  assert.match(orphan.output, /참조하는 청크가 없습니다/);
  const missing = checkWorker(null);
  assert.equal(missing.status, 1);
  assert.match(missing.output, /청크 폴더가 없습니다/);
});

test("빌드 뒤 확인: 워커 CSP 예외는 모든 Turbopack 워커에 적용되므로 소스에서 워커를 만드는 곳은 OCR 워커 한 곳뿐이어야 한다", () => {
  const chunks = { "turbopack-worker-abc123.js": "w", "41-page.js": `x("static/chunks/turbopack-worker-abc123.js")` };
  const ocr = `const w = new Worker(new URL("../../lib/ocr/ocr.worker.ts", import.meta.url), { type: "module" });`;
  assert.equal(checkWorker(chunks, { "a.tsx": ocr }).status, 0);
  const two = checkWorker(chunks, { "a.tsx": ocr, "b.ts": `new Worker(new URL("./other.worker.ts", import.meta.url));` });
  assert.equal(two.status, 1);
  assert.match(two.output, /OCR 워커 한 곳이어야 합니다\(지금 2곳/);
  assert.equal(checkWorker(chunks, { "b.ts": `new Worker(new URL("./other.worker.ts", import.meta.url));` }).status, 1, "OCR 워커가 아닌 워커");
});

const WORKER_JS = "turbopack-worker-abc123.js";
const builtChunks = (dir: string) => ({ [`${dir}/${WORKER_JS}`]: "w", [`${dir}/41-page.js`]: `x("static/chunks/${WORKER_JS}")` });

test("산출물 위치를 못 찾으면 로컬·Vercel 모두 실패(보안 가드라 건너뛰지 않음), 찾아본 곳과 진단을 출력", () => {
  const local = checkRoot({ "README.md": "x" }, false);
  assert.equal(local.status, 1);
  const order = [".next/static/chunks", ".next/static/immutable/chunks", ".vercel/output/static/_next/static/chunks", ".vercel/output/static/_next/static/immutable/chunks", "(.next·.vercel/output 아래 6단계 탐색"];
  const positions = order.map((c) => local.output.indexOf(c));
  assert.ok(positions.every((p, i) => p >= 0 && (i === 0 || p > positions[i - 1]!)), JSON.stringify(positions));
  assert.match(local.output, /진단\(최상위 목록\)/);
  const vercel = checkRoot({ "README.md": "x" }, true);
  assert.equal(vercel.status, 1);
  assert.match(vercel.output, /찾아본 곳/);
  assert.match(vercel.output, /VERCEL 환경변수: 있음/);
  assert.doesNotMatch(vercel.output, /건너뜁니다/);
});

test("산출물을 찾으면 Vercel 에서도 같은 검사: 불변 경로(immutable/chunks)도 규칙과 맞으면 통과, 미참조면 실패", () => {
  const ok = checkRoot(builtChunks(".next/static/immutable/chunks"), true);
  assert.equal(ok.status, 0, ok.output);
  assert.match(ok.output, /\/_next\/static\/immutable\/chunks/);
  const orphan = checkRoot({ [`.next/static/immutable/chunks/${WORKER_JS}`]: "w", ".next/static/immutable/chunks/41-page.js": "no reference" }, true);
  assert.equal(orphan.status, 1);
  assert.match(orphan.output, /참조하는 청크가 없습니다/);
});

const STANDARD = [
  [".next/static/chunks", "/_next/static/chunks"],
  [".next/static/immutable/chunks", "/_next/static/immutable/chunks"],
  [".vercel/output/static/_next/static/chunks", "/_next/static/chunks"],
  [".vercel/output/static/_next/static/immutable/chunks", "/_next/static/immutable/chunks"],
] as const;
const APPROVED = /가 워커 CSP 규칙과 맞고/;

test("후보 순서: 표준 위치 네 곳은 통과하고, .next/static/chunks 가 먼저", () => {
  for (const [dir, base] of STANDARD) {
    const out = checkRoot(builtChunks(dir), false);
    assert.equal(out.status, 0, `${dir}: ${out.output}`);
    assert.ok(out.output.includes(`${dir}/${WORKER_JS} (${base})`), out.output);
  }
  const both = checkRoot({ ...builtChunks(".next/static/chunks"), ...builtChunks(".next/static/immutable/chunks") }, false);
  assert.equal(both.status, 0, both.output);
  assert.match(both.output, /\.next\/static\/chunks\/turbopack-worker-abc123\.js \(\/_next\/static\/chunks\)/);
});

test("표준 위치 밖 진입 파일은 승인하지 않는다: .next·.vercel/output 안이면 「추정 위치」로 알리고 실패, 그 밖(저장소의 우연한 chunks 폴더)은 보지 않는다", () => {
  for (const dir of [".next/static/weird/chunks", ".vercel/output/static/_next/static/x/chunks"]) {
    const out = checkRoot(builtChunks(dir), false);
    assert.equal(out.status, 1, out.output);
    assert.match(out.output, /승인하지 않습니다/);
    assert.ok(out.output.includes(`추정 위치:\n  - ${dir}/${WORKER_JS}`), out.output);
    assert.doesNotMatch(out.output, APPROVED);
  }
  for (const dir of ["custom-dist/static/immutable/chunks", "src/x/chunks", "public/static/chunks", "node_modules/pkg/static/chunks", ".next/node_modules/pkg/static/chunks"]) {
    const out = checkRoot(builtChunks(dir), false);
    assert.equal(out.status, 1, `${dir}: ${out.output}`);
    assert.match(out.output, /찾지 못했습니다/);
    assert.doesNotMatch(out.output, /추정 위치:\n|가 워커 CSP 규칙과 맞고/);
  }
});

test("표준 위치 밖 탐색은 심볼릭 링크를 따라가지 않는다", () => {
  const elsewhere = builtChunks("elsewhere/static/chunks");
  const nested = checkRoot(elsewhere, false, { links: { ".next/linked": "elsewhere" } });
  assert.equal(nested.status, 1, nested.output);
  assert.doesNotMatch(nested.output, /추정 위치:\n|가 워커 CSP 규칙과 맞고/);
  const base = checkRoot(builtChunks("elsewhere/weird/chunks"), false, { links: { ".vercel/output": "elsewhere" } });
  assert.equal(base.status, 1, base.output);
  assert.doesNotMatch(base.output, /추정 위치:\n|가 워커 CSP 규칙과 맞고/);
});

test("환경변수로는 산출물 위치를 바꿀 수 없다(CHECK_OCR_ROOT 는 더 이상 읽지 않음)", () => {
  const built = mkdtempSync(path.join(tmpdir(), "myfp-ocr-built-"));
  try {
    for (const [rel, body] of Object.entries(builtChunks(".next/static/chunks"))) {
      mkdirSync(path.dirname(path.join(built, rel)), { recursive: true });
      writeFileSync(path.join(built, rel), body);
    }
    const env = { CHECK_OCR_ROOT: built, NEXT_ADAPTER_PATH: path.join(built, "adapter.mjs") };
    const empty = checkRoot({ "README.md": "x" }, true, { env });
    assert.equal(empty.status, 1, empty.output);
    assert.doesNotMatch(empty.output, APPROVED);
    assert.ok(!empty.output.includes(built), empty.output);
    for (const [dir, base] of STANDARD) {
      const out = checkRoot(builtChunks(dir), true, { env });
      assert.equal(out.status, 0, `${dir}: ${out.output}`);
      assert.ok(out.output.includes(`${dir}/${WORKER_JS} (${base})`), out.output);
    }
  } finally {
    rmSync(built, { recursive: true, force: true });
  }
});

test("진단 출력은 최대 50줄", () => {
  const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`.next/file-${String(i).padStart(2, "0")}.txt`, "x"]));
  const out = checkRoot(many, false);
  assert.equal(out.status, 1);
  const diagnostic = out.output.split("진단(최상위 목록):\n")[1] ?? "";
  const lines = diagnostic.split("\n").filter((l) => l.trim().length > 0);
  assert.ok(lines.length > 0 && lines.length <= 50, String(lines.length));
});

test("불변 자산 재현 어댑터는 build:vercel-like 에만: 운영 build 스크립트·vercel.json 에는 NEXT_ADAPTER_PATH 가 없다", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const vercel = readFileSync(path.join(root, "vercel.json"), "utf8");
  for (const text of [pkg.scripts.build ?? "", vercel]) {
    assert.doesNotMatch(text, /NEXT_ADAPTER_PATH|immutable-assets-adapter|adapterPath/);
  }
  assert.doesNotMatch(readFileSync(path.join(root, "next.config.ts"), "utf8"), /adapterPath|immutable-assets-adapter/);
  const like = pkg.scripts["build:vercel-like"] ?? "";
  const wrapper = readFileSync(path.join(root, "scripts/dev/build-vercel-like.mjs"), "utf8");
  assert.match(wrapper, /immutable-assets-adapter\.mjs/);
  assert.match(wrapper, /NEXT_ADAPTER_PATH: adapter/);
  assert.match(wrapper, /\[next, "build"\]/);
  const order = ["node scripts/copy-ort.mjs", "node scripts/dev/build-vercel-like.mjs", "node scripts/check-ocr-worker.mjs"].map((step) => like.indexOf(step));
  assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1]!)), JSON.stringify(order));
  // 운영 build 도 같은 세 단계
  const build = pkg.scripts.build ?? "";
  assert.equal(build, "node scripts/copy-ort.mjs && next build && node scripts/check-ocr-worker.mjs");
});
