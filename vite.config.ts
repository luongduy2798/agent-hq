import { defineConfig } from "vite";
export default defineConfig({
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    // Không nhúng font dạng data: (CSP của board chỉ cho tải font từ 'self')
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
  },
});
