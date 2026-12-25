# Bookings 插件开发指引

## 仓库定位
- 插件 ID：`bookings`，当前版本：`0.1.0`，形态 A（扁平布局，前后端自建镜像 `dootask/bookings:0.1.0`）。
- 技术栈：TanStack Start (React 19 + Vite + TypeScript + Nitro + Tailwind v4) + `better-sqlite3`（WAL 模式，`globalThis[Symbol.for('bookings.db.singleton')]` 单例）+ `xlsx`（SheetJS）+ `qrcode` + `radix-ui`。

## 四处前缀一致性（修改时必须同步）
1. `src/vite.config.ts`：`base: '/apps/bookings/'`（Nitro `baseURL: '/'`）
2. `src/src/router.tsx`：`basepath: '/apps/bookings'`
3. `0.1.0/nginx.conf`：先 `location /apps/bookings/assets/ -> http://bookings:3000/assets/`，再 `location /apps/bookings/ -> http://bookings:3000`
4. `0.1.0/config.yml`：`menu_items[0].url: "apps/bookings/?theme={system_theme}&lang={system_lang}"`

## 鉴权与安全边界
- 所有内部 `/api/*`（除 `/api/public/*` 与 60 秒一次性 `/api/downloads/$token`）必须验证 `Authorization: Bearer <token>`，缺失或无效一律返回 `HTTP 401`。
- 对外公开接口统一走 `/api/public/*`，只返回最小脱敏字段，严禁泄露内部备注或其他访客数据。
- `0.1.0/config.yml` 的 `permissions` 不带 `api/` 前缀；后端 `DooTaskClient` 调主程序必须带 `/api/` 前缀。
- 预约创建与改期必须通过 `db.transaction(...).immediate()` 事务性防并发超卖校验。

## UI 与宿主集成硬规则
- 沉浸式无边框顶栏（`bg-transparent`），避让 `--capsule-top` / `--capsule-inset` / `--overlay-top` / `--safe-area-bottom`（禁止 CSS `env()`）。
- 零原生 `<select>`，所有下拉统一用 `src/src/components/AppSelect.tsx`（Radix Select + `EMPTY_SENTINEL` + `Portal` + `overlayCollisionPadding()`）。
- 公开页 `/b/$slug` 与 `/manage/$token` 支持 `?embed=1`、`hideHeader=1`、`theme=light|dark`、`lang=zh|en` 并透传参数，发送 `dootask:bookings:resize` 与 `dootask:bookings:booked` postMessage。

## 常用验证命令（在 `src/` 目录执行）
- `npx tsc --noEmit`
- `pnpm test`
- `pnpm build`
- `docker build -t dootask/bookings:0.1.0 -f src/Dockerfile src`（在仓库根执行）
