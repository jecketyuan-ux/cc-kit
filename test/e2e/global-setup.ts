import { execSync } from "node:child_process";
import { REPO_ROOT } from "./helpers.js";

/** The end-to-end tests run the shipped CLI, so build it once first. */
export default function setup(): void {
  execSync("npm run build --silent", { cwd: REPO_ROOT, stdio: "inherit" });
}
