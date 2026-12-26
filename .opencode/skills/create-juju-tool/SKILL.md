---
name: create-juju-tool
description: 为 JuJu 新增内置桌面工具，接入清单、窗口、公共 SDK、图标和可选的设置或后台。仅讨论方案时停在设计阶段。
---

# 新增内置工具

从仓库根目录执行。先读[新增工具流程](../../../docs/development.md#new-tool)，沿现有相近工具核对实际入口和测试。

## 设计与实现

1. 确定用户最先能完成的一件事、失败时的行为，以及是否需要持久化、多窗口、设置、全局快捷键或关闭窗口后继续运行。只补问会改变实现的未决事项。
2. 对照 `src/tools/*/manifest.json` 检查 ID、别名、排序、默认键和窗口名称。结合内容下限确定初始与最小尺寸。记录现有 SDK 能力，新增宿主能力前说明复用理由。
3. 在 `src/tools/<id>/` 建立 `manifest.json` 与默认导出窗口组件的 `ui.tsx`。按[品牌图标规范](../../../docs/icon-design.md)准备原稿并生成资源，清单引用 `../../assets/icons/<名称>/64x64.png`。缺少授权素材或设计要求时说明缺口，不借用其他工具的身份。
4. 先打通启动器打开、执行核心操作、显示结果和失败反馈。工具业务留在 TypeScript，页面使用 Ju 组件和 CSS Modules。检查 `src/tools/builtins.ts` 与 `scripts/build-builtin-tools.mjs` 的自动发现，避免重复注册。
5. 按需接入[设置声明](../../../docs/development.md#config)、[数据读写](../../../docs/development.md#data)、[QuickJS 后台](../../../docs/development.md#background)和[窗口守卫](../../../docs/development.md#windows)。覆盖订阅清理、取消和保存失败；无需求的分支跳过。

## 验收

- 执行 `node scripts/build-builtin-tools.mjs --check`、`pnpm typecheck`、`pnpm exec eslint src/tools/<id>` 和 `pnpm rust:check`。将 `<id>` 换成实际目录名。新增工具即使只写前端也要检查原生注册和权限生成。
- 按[验收清单](../../../docs/development.md#verification)核对适用项。浏览器检查 `/?builtin=<id>` 和启动器入口；用 [桌面验证](../verify-juju-desktop/SKILL.md) 检查窗口复用、退出和启用状态。至少覆盖核心成功路径及一个失败或空状态。
- 补充 `docs/<id>/README.md` 与根 README 入口，说明用法、配置、数据位置、限制和恢复方式。交付时列出注册信息、实际验证结果及未验证的原生行为。
