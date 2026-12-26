---
name: verify-juju-icons
description: 检查 JuJu 品牌 PNG、ICO、ICNS 的原稿与生成资源，或验证 JuActionIcon 操作图标含描边的实际尺寸和按钮居中。
---

# 图标专项验证

先区分品牌图标和界面操作图标。只执行相关分支；仅请求检查时保留原稿及派生文件，报告过期资源。

## 应用与工具品牌图标

1. 阅读[图标设计规范](../../../docs/icon-design.md)，从 `assets/icon-sources/` 找到原稿。运行 `pnpm icons:check`，记录有效尺寸、占比、警告与错误。检查器只能判断部分透明度条件，另查背景、裁切、方向、文字和视觉重量。
2. 仅在需要更新资源的任务中执行 `pnpm icons:generate`。它会处理全部原稿，先记录 Git 状态，再核对生成差异和 `src/assets/icons/metrics.json`。不要手工修补生成文件或覆盖无关改动。
3. 工具核对清单的 64px 引用、实际 PNG 尺寸和 128px 预览。应用核对 `src/assets/icons/juju.png`、`src-tauri/icons/`、`src-tauri/icons/dev/` 与对应 Tauri 开发和发布配置。涉及原生图标时检查 ICO 或 ICNS 中的实际尺寸和版本标识。
4. 在 `/?builtin=design-system#brand-icons` 对照原稿数据、构图辅助线、七档尺寸和四种背景。重点检查 16、20、24 px；再核对实际启动器、标题栏或设置入口。桌面和托盘另按[桌面验证](../verify-juju-desktop/SKILL.md)检查。

## 操作图标

1. 查 `src/components/ju/JuActionIcon.tsx`、工作台 `/?builtin=design-system#action-icon` 及实际按钮或菜单。核对图标名称、颜色继承及外层可访问名称。
2. 按[界面验证](../verify-juju-ui/SKILL.md)检查 100%、125%、150%、200% 下的 SVG 盒子和绘制结果。将同一 SVG 保留实际样式渲染到透明画布，或在纯色背景截图上隔离前景。记录阈值、含描边边界和中心相对控件的偏移；仅检查 `viewBox` 或路径几何不足以证明描边范围。
3. SVG 画布与实际图案外接矩形目标均为 16 × 16 CSS px。区分物理像素取整、透明留白和描边被裁切，核实焦点、悬停与加载时布局稳定。

报告检查对象、来源文件、尺寸与偏移、生成差异、视觉复核结果和未覆盖的环境。
