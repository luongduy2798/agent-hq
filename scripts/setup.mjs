import { createHmac, randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

const path = ".env";
if (existsSync(path)) {
  console.error(".env exists. Preserve it; edit settings manually.");
  process.exit(1);
}
const readline = createInterface({ input: stdin, output: stdout });
try {
  const password = await readline.question("Choose admin password: ");
  if (password.length < 1 || password.length > 500)
    throw Error("Password must be 1–500 characters.");
  const salt = randomBytes(16);
  let hash = createHmac("sha256", password).update(salt).digest();
  for (let count = 1; count < 1000; count++)
    hash = createHmac("sha256", password).update(hash).digest();
  const encoded = (value) =>
    value
      .toString("base64")
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
  const apiToken = encoded(randomBytes(32));
  const vars =
    [
      `APP_ORIGIN=${process.env.APP_ORIGIN || "http://127.0.0.1:8790"}`,
      `ADMIN_PASSWORD_HASH=hmac1:${encoded(salt)}:${encoded(hash)}`,
      `SESSION_SECRET=${randomBytes(32).toString("base64")}`,
      `API_TOKEN=${apiToken}`,
      "NOTION_TOKEN=",
      "PORT=8790",
      "DB_PATH=./data/agent-hq-board.sqlite",
      "TRUSTED_PROXY_IP=",
    ].join("\n") + "\n";
  writeFileSync(path, vars, { mode: 0o600, flag: "wx" });
  console.log(
    `Created ${path} (0600). Copy API_TOKEN from .env into AHQ_TOKEN in agent-hq/config.env.`,
  );
} finally {
  readline.close();
}
