import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, existsSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

const path = ".env";
if (existsSync(path) && statSync(path).size > 0) {
  console.error(".env exists. Preserve it; edit settings manually.");
  process.exit(1);
}

// Piped input (no terminal): one shared reader, so a second question still gets its line.
const piped = stdin.isTTY
  ? null
  : createInterface({ input: stdin, terminal: false })[Symbol.asyncIterator]();

/** Reads a line without echoing it to the terminal. */
async function askHidden(prompt) {
  stdout.write(prompt);
  if (piped) {
    const next = await piped.next();
    stdout.write("\n");
    return next.done ? "" : next.value;
  }
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          finish();
          return resolve(value);
        }
        if (char === "\u0003" || char === "\u0004") {
          finish();
          return reject(Error("Cancelled."));
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };
    stdin.on("data", onData);
  });
}

let origin = process.env.APP_ORIGIN || "";
if (!origin && stdin.isTTY) {
  const reader = createInterface({ input: stdin, output: stdout });
  origin = (
    await reader.question(
      "Board address, e.g. https://board.example.com (Enter: http://127.0.0.1:8790): ",
    )
  ).trim();
  reader.close();
}
origin ||= "http://127.0.0.1:8790";
if (!/^https?:\/\/[^\s/]+$/.test(origin))
  throw Error("Address must look like https://board.example.com");
const password = await askHidden("Choose admin password (hidden): ");
if (password.length < 8 || password.length > 500)
  throw Error("Password must be 8–500 characters.");
if ((await askHidden("Repeat admin password: ")) !== password)
  throw Error("Passwords do not match.");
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
const vars =
  [
    `APP_ORIGIN=${origin}`,
    `ADMIN_PASSWORD_HASH=hmac1:${encoded(salt)}:${encoded(hash)}`,
    `SESSION_SECRET=${randomBytes(32).toString("base64")}`,
    `API_TOKEN=${encoded(randomBytes(32))}`,
    "PORT=8790",
    "DB_PATH=./data/agent-hq-board.sqlite",
    "TRUSTED_PROXY_IP=",
  ].join("\n") + "\n";
writeFileSync(path, vars, { mode: 0o600 });
chmodSync(path, 0o600);
console.log(
  `Created ${path} (0600). Copy API_TOKEN from .env into AHQ_TOKEN in agent-hq/config.env.`,
);
