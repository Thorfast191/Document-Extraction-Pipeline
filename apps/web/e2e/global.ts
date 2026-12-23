import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

const reset = () => execFileSync("npx", ["--no-install", "tsx", "e2e/reset.ts"], { cwd: path.resolve(__dirname, "..") });

export default function setup(): () => void {
  reset();
  return () => {
    reset();
    rmSync(process.env.E2E_STORAGE_DIR ?? "", { recursive: true, force: true });
  };
}
