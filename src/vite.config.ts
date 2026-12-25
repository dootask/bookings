import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

// 插件挂载在主程序的 /apps/bookings 前缀下，资源 URL 与路由都要带这个 base。
// 与 router.tsx 的 basepath、0.1.0/nginx.conf、0.1.0/config.yml 保持四处一致。
const config = defineConfig({
  base: '/apps/bookings/',
  resolve: { tsconfigPaths: true },
  plugins: [
    nitro({
      // 显式保持 Nitro 静态资源根路径为 '/'，对齐 0.1.0/nginx.conf 中
      // `/apps/bookings/assets/ -> http://bookings:3000/assets/` 的剥前缀转发。
      baseURL: '/',
      rollupConfig: { external: [/^@sentry\//] },
      experimental: { tasks: true },
      tasks: {
        'bookings:reminder-scan': {
          handler: fileURLToPath(
            new URL('./src/tasks/reminder-scan.ts', import.meta.url),
          ),
          description: '每分钟扫描即将在 15 分钟内开始的预约并推送机器人会前提醒',
        },
      },
      scheduledTasks: {
        '* * * * *': ['bookings:reminder-scan'],
      },
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
  ],
})

export default config
