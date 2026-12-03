import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // 相对路径:平台以 /w/{cid}/term/ 子路径反代,绝对 /assets 会丢前缀
  base: "./",
  server: { proxy: { "/api": "http://127.0.0.1:7698" } },   // 开发热更:API 打到本地后端
});
