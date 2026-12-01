import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const next = fileURLToPath(import.meta.resolve("next/dist/bin/next"));
const adapter = fileURLToPath(new URL("./immutable-assets-adapter.mjs", import.meta.url));

const build = spawnSync(process.execPath, [next, "build"], {
  stdio: "inherit",
  env: { ...process.env, NEXT_ADAPTER_PATH: adapter },
});
if (build.error) throw build.error;
process.exitCode = build.status ?? 1;
