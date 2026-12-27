import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const exe = path.resolve(dir, "..", "CreatorConsole.exe");

const child = spawn(exe, [], {
  detached: true,
  stdio: "ignore",
});
child.unref();
console.log(`CreatorConsole.exe iniciado: ${exe}`);
