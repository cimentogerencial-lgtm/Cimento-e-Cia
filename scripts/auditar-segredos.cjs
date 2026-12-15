const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { basename } = require("node:path");
const { jwtRole } = require("../supabase/functions/_shared/security.mjs");

const textFile =
  /\.(?:[cm]?js|ts|json|md|html|css|ya?ml|toml|sql|env|pem|key)$|(?:^|\/)\.env(?:\.|$)/i;
const placeholder =
  /^(?:fictitious|fict[ií]ci[oa]|test|teste|password|\.{3})$|substitua|placeholder|your[-_]|example\.test/i;

function scanText(source) {
  const findings = [];
  const rules = [
    ["secret-api-key", /\bsb_secret_[A-Za-z0-9_-]{16,}\b/g],
    ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
    ["github-token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g],
    [
      "database-password",
      /postgres(?:ql)?:\/\/[^\s'"`:@]+:([^\s'"`@]+)@[^\s'"`]+/gi,
    ],
    [
      "literal-password",
      /\b(?:password|senha|pass|pwd|PGPASSWORD)["']?\s*[:=]\s*["'`]([^"'`\r\n]+)["'`]/gi,
    ],
  ];
  const add = (rule, index) =>
    findings.push({ rule, line: source.slice(0, index).split("\n").length });
  for (const [rule, expression] of rules) {
    for (const match of source.matchAll(expression)) {
      if (
        ["database-password", "literal-password"].includes(rule) &&
        placeholder.test(match[1])
      )
        continue;
      if (
        ["database-password", "literal-password"].includes(rule) &&
        match[1].includes("${")
      )
        continue;
      add(rule, match.index);
    }
  }
  for (const match of source.matchAll(
    /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  )) {
    if (jwtRole(match[0]) === "service_role")
      add("service-role-jwt", match.index);
  }
  return findings.sort(
    (a, b) => a.line - b.line || a.rule.localeCompare(b.rule),
  );
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 100 * 1024 * 1024,
    windowsHide: true,
  });
}

function scanRepository(root = process.cwd(), { history = false } = {}) {
  const paths = [
    ...new Set(
      git(root, ["ls-files", "-c", "-o", "--exclude-standard", "-z"])
        .split("\0")
        .filter(Boolean),
    ),
  ];
  const findings = [];
  let scanned = 0;
  for (const file of paths) {
    if (
      basename(file).toLowerCase().startsWith(".env") &&
      basename(file).toLowerCase() !== ".env.example"
    ) {
      findings.push({ file, rule: "environment-file", line: 1 });
    }
    if (!textFile.test(file) || file.endsWith("package-lock.json")) continue;
    let source;
    try {
      source = readFileSync(require("node:path").resolve(root, file), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    scanned++;
    findings.push(...scanText(source).map((finding) => ({ file, ...finding })));
  }
  const historical = [];
  let blobs = 0;
  if (history) {
    const objects = git(root, ["rev-list", "--objects", "--all"])
      .trim()
      .split("\n");
    for (const object of objects) {
      const split = object.indexOf(" ");
      if (split < 0) continue;
      const id = object.slice(0, split),
        file = object.slice(split + 1);
      if (!textFile.test(file) || file.endsWith("package-lock.json")) continue;
      const source = git(root, ["cat-file", "blob", id]);
      blobs++;
      const hits = scanText(source);
      if (hits.length)
        historical.push({ file, object: id.slice(0, 12), findings: hits });
    }
  }
  // O relatório contém somente arquivo, localização e tipo; nunca os valores encontrados.
  return {
    clean: findings.length === 0 && historical.length === 0,
    scanned,
    findings,
    history: { scanned: blobs, findings: historical },
  };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.some((arg) => arg !== "--historico"))
      throw new Error("Uso: npm run check:secrets -- [--historico]");
    const result = scanRepository(process.cwd(), {
      history: args.includes("--historico"),
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.clean) process.exitCode = 1;
  } catch {
    console.error(
      "Não foi possível concluir a auditoria de segredos. Confira o repositório e os argumentos.",
    );
    process.exitCode = 1;
  }
}

module.exports = { scanText, scanRepository };
