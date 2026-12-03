import { access, cp, mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const SUPPORTED_CLIENTS = ["pi", "claude", "codex", "agy"];
const USAGE = "Usage: node install.mjs [--adapters-only] [--replace] [pi] [claude] [codex] [agy]";

const exists = path => access(path).then(() => true, () => false);
const quote = value => process.platform === "win32" ? `"${value.replaceAll('"', '\\"')}"` : `'${value.replaceAll("'", "'\\''")}'`;
const command = (...args) => args.map(quote).join(" ");

async function jsonFile(path) {
  if (!await exists(path)) return {};
  const value = JSON.parse(await readFile(path, "utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Expected a JSON object: ${path}`);
  return value;
}

async function save(path, value, stamp) {
  await mkdir(dirname(path), { recursive: true });
  if (await exists(path)) {
    const backup = `${path}.backup-${stamp}`;
    await cp(path, backup, { errorOnExist: true, force: false });
    await chmod(backup, 0o600);
  }
  const temp = `${path}.tmp-${stamp}`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temp, path);
}

async function planStatuslineWrap({
  settingsPath,
  previousPath,
  wrapper,
  wrap,
  label,
  allowImplicitType = false,
  defaultStackWithDefault = false,
  writes,
}) {
  const settings = await jsonFile(settingsPath);
  const current = settings.statusLine;
  if (current !== undefined) {
    const isObj = Boolean(current) && typeof current === "object" && !Array.isArray(current);
    // agy writes an omitted type back as "".
    const validType = allowImplicitType ? [undefined, "", "command"].includes(current?.type) : current?.type === "command";
    const validCmd = allowImplicitType ? (current?.command === undefined || typeof current?.command === "string") : typeof current?.command === "string";
    if (!isObj || !validType || !validCmd) throw new Error(`Unsupported ${label} status line; left unchanged`);
    if (current.enabled === false) throw new Error(`${label} status line is disabled; left unchanged`);
  }
  // Any installed copy of the adapter counts, so switching install targets never wraps it twice.
  let previous = current ?? {};
  if (wrapper.test(current?.command ?? "")) {
    if (!await exists(previousPath)) throw new Error(`Original ${label} status line backup is missing; left unchanged`);
    previous = await jsonFile(previousPath);
  } else {
    writes.push([previousPath, previous]);
  }
  const nextStatusLine = { ...current, command: wrap(previous) };
  if (!allowImplicitType || current?.type) nextStatusLine.type = "command";
  if (defaultStackWithDefault && !current?.command) {
    nextStatusLine.stack_with_default = current?.stack_with_default ?? true;
  }
  const next = { ...settings, statusLine: nextStatusLine };
  if (JSON.stringify(settings) !== JSON.stringify(next)) writes.push([settingsPath, next]);
}

export function codexHooks(config, adapterPath, adapterCommand) {
  const result = structuredClone(config);
  result.hooks ??= {};
  if (typeof result.hooks !== "object" || Array.isArray(result.hooks)) throw new Error("Invalid Codex hooks configuration");
  for (const event of ["SessionStart", "UserPromptSubmit", "Stop", "PostCompact"]) {
    const groups = result.hooks[event] ??= [];
    if (!Array.isArray(groups) || groups.some(group => !Array.isArray(group?.hooks))) throw new Error(`Invalid ${event} hooks`);
    const installed = groups.flatMap(group => group.hooks).find(hook =>
      hook.command?.includes(quote(adapterPath))
      || /[/\\]integrations[/\\]codex\.mjs(?:['"\s]|$)/.test(hook.command ?? ""));
    if (installed) installed.command = adapterCommand;
    else groups.push({ hooks: [{ type: "command", command: adapterCommand, timeout: 10 }] });
  }
  return result;
}

export async function install(clients, paths = {}) {
  if (clients.some(client => !SUPPORTED_CLIENTS.includes(client))) throw new Error(USAGE);
  const adaptersOnly = Boolean(paths.adaptersOnly);
  if (adaptersOnly && clients.length === 0) throw new Error(`${USAGE} (--adapters-only requires at least one client)`);

  const home = paths.home ?? homedir();
  const appHome = paths.appHome ?? process.env.HERDR_APP_HOME ?? join(home, ".config/herdr-app");
  const piDir = paths.piDir ?? process.env.PI_CODING_AGENT_DIR ?? join(home, ".pi/agent");
  const claudeDir = paths.claudeDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude");
  const codexHome = paths.codexHome ?? process.env.CODEX_HOME ?? join(home, ".codex");
  const agyDir = paths.agyDir ?? join(home, ".gemini/antigravity-cli");
  const target = adaptersOnly
    ? (paths.adapterDir ?? process.env.HERDR_SESSION_DETAILS_DIR ?? join(home, ".local/share/herdr-session-details"))
    : join(appHome, "mods/session-details");
  const stamp = `${Date.now()}-${process.pid}`;
  const writes = [];
  if (await exists(target) && !await exists(join(target, ".session-details-installed")) && !paths.replace) {
    throw new Error(`A ${adaptersOnly ? "directory" : "mod"} already exists at ${target}. Review it, then use --replace to back it up and replace it.`);
  }

  // Validate existing configuration before touching installed code.
  if (clients.includes("claude")) {
    const previousPath = join(claudeDir, "herdr-session-details-statusline.json");
    await planStatuslineWrap({
      settingsPath: join(claudeDir, "settings.json"),
      previousPath,
      wrapper: /[/\\]integrations[/\\]claude\.mjs['"]/,
      wrap: () => command(process.execPath, join(target, "integrations/claude.mjs"), "--previous", previousPath),
      label: "Claude",
      writes,
    });
  }
  if (clients.includes("agy")) {
    await planStatuslineWrap({
      settingsPath: join(agyDir, "settings.json"),
      previousPath: join(agyDir, "herdr-session-details-statusline.json"),
      wrapper: /[/\\]integrations[/\\]agy\.(?:sh|mjs)['"]/,
      wrap: previous => command("sh", join(target, "integrations/agy.sh"), process.execPath, ...(previous.command ? [previous.command] : [])),
      label: "Antigravity",
      allowImplicitType: true,
      defaultStackWithDefault: true,
      writes,
    });
  }
  if (clients.includes("codex")) {
    const path = join(codexHome, "hooks.json");
    const settings = await jsonFile(path);
    const adapter = join(target, "integrations/codex.mjs");
    const next = codexHooks(settings, adapter, command(process.execPath, adapter));
    if (JSON.stringify(settings) !== JSON.stringify(next)) writes.push([path, next]);
  }

  const stageRoot = adaptersOnly ? dirname(target) : appHome;
  const staged = join(stageRoot, `.session-details-stage-${stamp}`);
  await mkdir(dirname(target), { recursive: true });
  if (adaptersOnly) {
    await mkdir(staged, { recursive: true });
    await cp(join(root, "mods/session-details/integrations"), join(staged, "integrations"), { recursive: true });
  } else {
    await cp(join(root, "mods/session-details"), staged, { recursive: true });
    await writeFile(join(staged, "README.md"), "# Session Details\n\n[Setup and documentation](https://github.com/filipores/herdr-session-details#readme)\n");
  }
  await cp(join(root, "LICENSE"), join(staged, "LICENSE"));
  await writeFile(join(staged, ".session-details-installed"), "1\n");
  if (await exists(target)) {
    const backupDir = adaptersOnly ? join(stageRoot, "herdr-session-details-backups") : join(appHome, "backups");
    const backupName = adaptersOnly ? stamp : `session-details-${stamp}`;
    await mkdir(backupDir, { recursive: true });
    await rename(target, join(backupDir, backupName));
  }
  await rename(staged, target);

  if (clients.includes("pi")) {
    const extension = join(piDir, "extensions/herdr-live-status");
    if (await exists(extension)) {
      await mkdir(join(piDir, "backups"), { recursive: true });
      await rename(extension, join(piDir, "backups", `herdr-live-status-${stamp}`));
    }
    await mkdir(extension, { recursive: true });
    const source = join(target, "integrations/pi/index.ts").replaceAll("\\", "/");
    await writeFile(join(extension, "index.ts"), `export { default } from ${JSON.stringify(source)};\n`);
  }
  for (const [path, value] of writes) await save(path, value, stamp);
  return target;
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const flags = new Set(args.filter(arg => arg.startsWith("--")));
    const unknownFlag = [...flags].find(flag => !["--replace", "--adapters-only"].includes(flag));
    if (unknownFlag) throw new Error(`Unknown option: ${unknownFlag}\n${USAGE}`);
    const clients = args.filter(arg => !arg.startsWith("--"));
    const target = await install(clients, {
      replace: flags.has("--replace"),
      adaptersOnly: flags.has("--adapters-only"),
    });
    console.log(`Installed: ${target}\nExisting files backed up. Reload Pi; restart Claude/Codex/AGY. Approve Codex hooks if prompted.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
