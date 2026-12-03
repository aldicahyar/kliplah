import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, "..");
const repoDir = path.resolve(frontendDir, "..");
const backendDir = path.join(repoDir, "backend");
const outputPath = path.join(frontendDir, "src", "api", "schema.d.ts");

const PYTHON_SNIPPET = [
  "import json, tempfile",
  "from pathlib import Path",
  "from app.api.main import create_app",
  "from app.core.config import Settings",
  "with tempfile.TemporaryDirectory() as tmp:",
  "    app = create_app(Settings(_env_file=None, data_dir=Path(tmp)))",
  "    print(json.dumps(app.openapi()))",
].join("\n");

const venvPython = "C:/Users/aldic/.venvs/klipper/Scripts/python.exe";
const useVenvPython = existsSync(venvPython);

const pyResult = useVenvPython
  ? spawnSync(venvPython, ["-c", PYTHON_SNIPPET], {
      cwd: backendDir,
      encoding: "utf-8",
      maxBuffer: 20 * 1024 * 1024,
    })
  : spawnSync("uv", ["run", "python", "-c", PYTHON_SNIPPET], {
      cwd: backendDir,
      encoding: "utf-8",
      shell: process.platform === "win32",
      maxBuffer: 20 * 1024 * 1024,
    });

if (pyResult.error) {
  console.error("Failed to run backend Python:", pyResult.error);
  process.exit(1);
}
if (pyResult.status !== 0) {
  console.error("Backend OpenAPI export failed:\n", pyResult.stderr);
  process.exit(pyResult.status ?? 1);
}

const tempSchemaPath = path.join(os.tmpdir(), `kliplah-openapi-${process.pid}.json`);

try {
  writeFileSync(tempSchemaPath, pyResult.stdout, "utf-8");
  mkdirSync(path.dirname(outputPath), { recursive: true });

  const cliEntry = path.join(frontendDir, "node_modules", "openapi-typescript", "bin", "cli.js");
  const tsResult = existsSync(cliEntry)
    ? spawnSync(process.execPath, [cliEntry, tempSchemaPath, "-o", outputPath], {
        cwd: frontendDir,
        encoding: "utf-8",
      })
    : spawnSync("npx", ["openapi-typescript", tempSchemaPath, "-o", outputPath], {
        cwd: frontendDir,
        encoding: "utf-8",
        shell: process.platform === "win32",
      });

  if (tsResult.error) {
    console.error("Failed to run openapi-typescript:", tsResult.error);
    process.exit(1);
  }
  if (tsResult.status !== 0) {
    console.error("openapi-typescript failed:\n", tsResult.stderr || tsResult.stdout);
    process.exit(tsResult.status ?? 1);
  }
  console.log(`Generated ${path.relative(frontendDir, outputPath)}`);
} finally {
  if (existsSync(tempSchemaPath)) {
    unlinkSync(tempSchemaPath);
  }
}
