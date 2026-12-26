import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(__dirname, "..");

function loadConfigFile() {
  const candidates = [
    process.env.CDD_CONFIG,
    path.join(APP_ROOT, "config.json"),
    path.join(APP_ROOT, "config.example.json"),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return { path: p, data: JSON.parse(fs.readFileSync(p, "utf8")) };
    }
  }
  return { path: null, data: {} };
}

export function getConfig() {
  const { path: configPath, data } = loadConfigFile();
  const dataDirRaw = process.env.CDD_DATA_DIR || data.dataDir || "./data";
  const dataDir = path.isAbsolute(dataDirRaw)
    ? dataDirRaw
    : path.resolve(APP_ROOT, dataDirRaw);

  const agyPath = (process.env.CDD_AGY_PATH || data.agyPath || "").trim();
  const agyConfiguredFlag =
    process.env.CDD_AGY_CONFIGURED != null
      ? process.env.CDD_AGY_CONFIGURED === "1" || process.env.CDD_AGY_CONFIGURED === "true"
      : data.agyConfigured === true;
  const agyConfigured = Boolean(agyConfiguredFlag && agyPath);

  const deploymentLocation = (
    process.env.CDD_DEPLOYMENT_LOCATION != null
      ? process.env.CDD_DEPLOYMENT_LOCATION
      : (data.deploymentLocation ?? "")
  ).trim();

  return {
    configPath,
    host: data.host || "127.0.0.1",
    port: Number(process.env.CDD_PORT || data.port || 8765),
    dataDir,
    dbPath: path.join(dataDir, "dashboard.sqlite"),
    filesDir: path.join(dataDir, "files"),
    logsDir: path.join(dataDir, "logs"),
    promptsDir: path.join(APP_ROOT, "prompts"),
    agyPath,
    agyModel: data.agyModel || "gemini-4-neon-high",
    agyConfigured,
    deploymentLocation,
    publicDir: path.join(APP_ROOT, "public"),
  };
}

export function ensureDataDirs(cfg = getConfig()) {
  for (const d of [cfg.dataDir, cfg.filesDir, cfg.logsDir,
    path.join(cfg.filesDir, "originals"),
    path.join(cfg.filesDir, "analyses"),
    path.join(cfg.filesDir, "prompts"),
    path.join(cfg.filesDir, "roster")]) {
    fs.mkdirSync(d, { recursive: true });
  }
  return cfg;
}
