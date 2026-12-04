// Renders build/icon.svg to build/icon.png (1024×1024) with Electron's own Chromium.
// Run: npx electron scripts/render-icon.cjs
const { app, BrowserWindow } = require("electron");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const dir = join(__dirname, "..", "build");
  const svg = readFileSync(join(dir, "icon.svg"), "utf8");
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    transparent: true,
    frame: false,
    useContentSize: true,
    webPreferences: { offscreen: true, zoomFactor: 1 },
  });
  win.webContents.setZoomFactor(1);
  const html = `<html><body style="margin:0;background:transparent">${svg}</body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((r) => setTimeout(r, 300));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const size = image.getSize();
  const png = (size.width === 1024 ? image : image.resize({ width: 1024, height: 1024, quality: "best" })).toPNG();
  writeFileSync(join(dir, "icon.png"), png);
  console.log("wrote build/icon.png", size);
  app.quit();
});
