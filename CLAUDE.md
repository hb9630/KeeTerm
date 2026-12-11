# KeeTerm 项目规则

## 前端发布三步链(踩过两次的坑,必须牢记)

前端改完 **必须走全三步** 才会生效,缺一不可:

```bash
cd web && npm run build        # 1. 产出 web/dist
cd .. && cargo build --release # 2. rust-embed 编译时把 dist 嵌进二进制
sudo systemctl restart keeterm # 3. 重启服务加载新二进制
```

- rust-embed 是**编译时**嵌入 `web/dist`:只跑 `npm run build` 线上还是旧前端,改动"看起来没生效"多半是漏了第 2/3 步
- `web/dist` 不入库(.gitignore),本地保留供嵌入;`web/node_modules` 历史上已入库(离线部署用),勿动
- 浏览器侧无需强刷:index.html 是 no-cache,js/css 带 hash 文件名,普通刷新即拿到新资源
- 线上验证(带登录 cookie 检查资产是否 200):
  `head -1 pass.txt | jq -R '{password:.}' | curl -s -c /tmp/j -X POST http://127.0.0.1:8080/api/auth/login -H 'content-type: application/json' -d @-` 后 `curl -b /tmp/j .../assets/<新文件>`

## 其他

- web 无 tsc:build 只有 vite(esbuild 剥类型不做类型检查),参数名 `t` 会遮蔽 i18n 的 `t()` 且只在运行时爆 "V is not a function"
