# Juju Desktop

Juju 是使用 Rust、Tauri 2、React、TypeScript、Vite、Tailwind CSS v4、shadcn/ui 和 Zustand 构建的 Windows 桌面工具箱。

## 开发环境

- Windows 11
- Node.js 20.19+（或 22.12+）
- pnpm 12.3.4
- Rust stable，目标 `x86_64-pc-windows-msvc`
- Visual Studio C++ Build Tools 和 Windows SDK
- WebView2 Runtime

## 安装与运行

```powershell
pnpm install --frozen-lockfile
pnpm tauri:dev
```

## 检查

```powershell
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
pnpm rust:check
pnpm rust:fmt:check
```

## 打包

```powershell
pnpm package:exe
```

此命令生成独立 Windows 可执行文件，不生成 MSI/NSIS 安装包。

## 项目结构

- `src/`：React 前端与组件
- `src-tauri/`：Rust/Tauri 后端、能力配置与应用资源
- `scripts/`：构建辅助脚本

## 工作日判断

前端可使用 `src/services/holidays.ts` 提供的 `isWorkday(date)` 和
`getHolidayDay(date)`；Rust 后端可使用 `juju_desktop_lib::holidays::is_workday(app, date)`。
日期使用 `YYYY-MM-DD` 民用日期，不包含时区或时间。

判断优先级为手动调整、已获取的节假日公告、默认周末规则。手动设置无法读取等错误会
返回给调用方，不会静默忽略；未获取公告的日期使用默认周末规则。ToTo 的每日事项盘点
在启用「仅工作日提醒」时使用同一规则，读取失败时暂不弹窗并由调度器重试。

## 图标资源

`assets/icon-sources/` 保存 Juju、JSON、ToTo 和设计系统工作台的原始 PNG。替换原图后运行
`pnpm icons:generate`，重新生成应用打包图标及界面、工具窗口使用的图标。
