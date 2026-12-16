// Loaded with `node --import`: kills the process at its KILL_AT-th rename, before or after it is done.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const { KILL_AT, KILL_WHEN } = process.env;
const rename = fs.renameSync;
let count = 0;

function die() {
  process.kill(process.pid, "SIGKILL");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
}

fs.renameSync = (from, to) => {
  count += 1;
  if (count === Number(KILL_AT) && KILL_WHEN === "before") {
    die();
  }
  rename(from, to);
  if (count === Number(KILL_AT)) {
    die();
  }
};
syncBuiltinESMExports();
