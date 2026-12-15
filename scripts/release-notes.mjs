import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

function git(...args) {
  try {
    return execFileSync("git", args, { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

function formatList(items) {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function humanizeFile(file) {
  const exact = {
    "esbuild.config.mjs": "build configuration",
    "tsconfig.json": "TypeScript configuration",
    "tsconfig.web.json": "web TypeScript configuration",
    "vitest.config.mts": "test runner configuration",
    "LEGAL.md": "legal terms",
    "PRIVACY.md": "privacy policy",
    "SECURITY.md": "security policy",
    "THIRD_PARTY_NOTICES.md": "third-party notices",
    "README.md": "project documentation",
    "README.it.md": "Italian documentation",
    "src/main.ts": "plugin entry point",
    "src/settings.ts": "plugin settings",
    "src/settingsTab.ts": "the settings interface",
    "src/styles.css": "plugin styles",
    "src/templates.ts": "page templates",
    "src/canvas.ts": "canvas tools",
    "src/ai/inline.ts": "inline AI actions",
    "src/ai/local.ts": "local AI",
    "src/ai/manager.ts": "the AI provider manager",
    "src/ai/chatView.ts": "the AI chat view",
    "src/calendar/itemModal.ts": "calendar item modal",
    "src/calendar/store.ts": "calendar storage",
    "src/calendar/view.ts": "calendar view",
    "src/db/view.ts": "database views",
    "src/editor/imageTools.ts": "editor image tools",
    "src/editor/slash.ts": "editor slash commands",
    "src/sync/obsidianLocal.ts": "local Obsidian sync",
    "src/sync/pairLink.ts": "device pairing links",
    "src/sync/engine.ts": "the sync engine",
    "src/sync/manager.ts": "the sync manager",
    "src/sync/crypto.ts": "end-to-end encryption",
    "src/ui/floatingBar.ts": "the floating selection bar"
  };
  if (exact[file]) return exact[file];
  if (file.startsWith("web/")) return "web entry points";
  if (file.startsWith("docs/pair/") || file.startsWith("docs/share/")) return "compiled pairing and sharing scripts";
  if (file.startsWith("tests/")) return "automated test coverage";
  if (file.startsWith("i18n/") || file.startsWith("src/i18n/")) return "localization packs";
  if (file.startsWith("scripts/")) return "build and release scripts";
  if (file.startsWith(".github/")) return "CI/CD workflows";
  const base = file.split("/").pop().replace(/\.[^.]+$/, "");
  return base.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
}

function classify(file) {
  if (file.startsWith("web/") || file.startsWith("docs/") || file.startsWith("scripts/") || file.startsWith(".github/") || file === "esbuild.config.mjs" || file.startsWith("tsconfig")) {
    return "web";
  }
  if (file.startsWith("src/ai/")) return "ai";
  if (file.startsWith("src/sync/") || file.startsWith("src/share/")) return "sync";
  if (file.startsWith("i18n/") || file.startsWith("src/i18n/")) return "i18n";
  if (file.startsWith("src/")) return "core";
  if (file.startsWith("tests/") || file === "vitest.config.mts" || /^(README|LEGAL|PRIVACY|SECURITY|THIRD_PARTY_NOTICES|LICENSE)/.test(file)) {
    return "docs";
  }
  return "other";
}

const GROUPS = [
  ["web", "Standalone Web Bundles & Build Setup"],
  ["ai", "AI Assistant & Vault Operations"],
  ["sync", "Sync, Sharing & Device Pairing"],
  ["core", "Editor, Calendar, Databases & UI"],
  ["i18n", "Localization & Translations"],
  ["docs", "Documentation, Compliance & Test Suite"],
  ["other", "Additional Improvements"]
];

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const version = process.env.GITHUB_REF_NAME || manifest.version;
const shortSha = git("rev-parse", "--short", "HEAD");
const tags = git("tag", "--sort=-v:refname").split(/\r?\n/).filter(Boolean);
const prevTag = tags.find((t) => t !== version) || "";

let prevVersion = "";
if (prevTag) {
  const prevManifestRaw = git("show", `${prevTag}:manifest.json`);
  if (prevManifestRaw) {
    try {
      prevVersion = JSON.parse(prevManifestRaw).version || "";
    } catch {}
  }
  if (!prevVersion) prevVersion = prevTag.replace(/^v/, "");
}

const rawDiff = prevTag
  ? git("diff", "--name-status", `${prevTag}..HEAD`)
  : git("ls-files").split(/\r?\n/).filter(Boolean).map((f) => `A\t${f}`).join("\n");

const versionFilesSet = new Set(["manifest.json", "versions.json", "package.json", "package-lock.json"]);
const bumpedFiles = [];
const grouped = new Map();
const touchedAreas = new Set();

for (const line of rawDiff.split(/\r?\n/).filter(Boolean)) {
  const parts = line.split("\t");
  const status = parts[0][0];
  const file = parts[parts.length - 1];
  if (versionFilesSet.has(file)) {
    bumpedFiles.push(file);
    continue;
  }
  const cat = classify(file);
  if (!grouped.has(cat)) grouped.set(cat, []);
  grouped.get(cat).push({ status, file });

  if (file.startsWith("src/")) touchedAreas.add("source");
  else if (file.startsWith("web/") || file.startsWith("docs/")) touchedAreas.add("web bundles");
  else if (file.startsWith("i18n/")) touchedAreas.add("localization");
  else if (file.startsWith("tests/")) touchedAreas.add("test files");
  else if (/\.md$/i.test(file)) touchedAreas.add("documentation");
}

const featureBullets = [];
for (const [key, title] of GROUPS) {
  const entries = grouped.get(key);
  if (!entries || entries.length === 0) continue;

  const byVerbAndLabel = new Map();
  for (const { status, file } of entries) {
    const verb = status === "A" ? "Added" : status === "D" ? "Removed" : key === "core" || key === "ai" || key === "sync" ? "Refined" : "Updated";
    const label = humanizeFile(file);
    const bucketKey = `${verb}::${label}`;
    if (!byVerbAndLabel.has(bucketKey)) byVerbAndLabel.set(bucketKey, { verb, label, files: [] });
    byVerbAndLabel.get(bucketKey).files.push(`\`${file}\``);
  }

  const phrases = [];
  let currentVerb = "";
  for (const { verb, label, files } of byVerbAndLabel.values()) {
    const item = `${label} (${files.join(", ")})`;
    if (!currentVerb) {
      currentVerb = verb;
      phrases.push(`${verb} ${item}`);
    } else if (verb === currentVerb) {
      phrases.push(item);
    } else {
      currentVerb = verb;
      phrases.push(`${verb.toLowerCase()} ${item}`);
    }
  }
  featureBullets.push(`- **${title}:** ${formatList(phrases)}.`);
}

if (featureBullets.length === 0) {
  featureBullets.push(`- **Maintenance & Release:** Prepared release \`${version}\` (\`${shortSha}\`).`);
}

const packageBullets = [];
if (bumpedFiles.length > 0 && prevVersion && prevVersion !== version) {
  const orderedBumps = ["manifest.json", "versions.json", "package.json", "package-lock.json"].filter((f) => bumpedFiles.includes(f));
  packageBullets.push(`- Bumped plugin version from \`${prevVersion}\` to \`${version}\` in ${formatList(orderedBumps.map((f) => `\`${f}\``))}.`);
}
const areaList = touchedAreas.size > 0 ? Array.from(touchedAreas) : ["source files"];
if (areaList.length === 1 && !areaList[0].endsWith("files")) areaList[0] = `${areaList[0]} files`;
else if (areaList.length > 1 && !areaList[areaList.length - 1].endsWith("files")) areaList[areaList.length - 1] = `${areaList[areaList.length - 1]} files`;
packageBullets.push(`- Updated ${formatList(areaList)} (\`${shortSha}\`), with standalone release assets (\`main.js\`, \`manifest.json\`, \`styles.css\`) built and attested via \`.github/workflows/release.yml\`.`);

const output = `## New Features & Improvements\n\n${featureBullets.join("\n")}\n\n## Package Details\n\n${packageBullets.join("\n")}\n`;

const outIdx = process.argv.indexOf("--out");
if (outIdx !== -1 && process.argv[outIdx + 1]) {
  writeFileSync(process.argv[outIdx + 1], output, "utf8");
} else {
  process.stdout.write(output);
}
