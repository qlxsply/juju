---
name: create-ju-component
description: 新增 Ju 公共组件、将重复界面提取到公共组件库，或扩展公共组件接口并同步设计系统工作台。
---

# 开发 Ju 公共组件

1. 阅读[组件与键盘规范](../../../docs/development.md#frontend)。查 `src/components/ju/index.ts`、相近组件、实际调用方及相关测试。已有组件的属性或插槽能满足需求时优先复用；只有单个工具使用的业务视图留在工具内。
2. 明确公共行为：输入与输出、状态所有者、禁用与忙碌行为、键盘操作、可访问名称和焦点恢复。扩展接口时核对旧调用方的默认行为。
3. 在 `src/components/ju/` 实现 `Ju<Name>.tsx`，从 `index.ts` 导出组件及需要公开的类型。按需复用底层原语，同目录普通 CSS 由组件引入，使用 `ju-` 前缀及 `src/design-system/tokens.css` 中的语义令牌。业务文案与工具状态通过调用方传入。
4. 在 `src/tools/design-system/` 的 `ComponentExamples.tsx` 或对应分类示例中使用公共导出。通过 `ShowcaseExample` 展示可操作示例，在 `component-pages.tsx` 登记唯一 ID、名称、源码路径、能力和示例。扩展组件时更新已有页面。
5. 核对默认、禁用、错误、加载、长文本等适用状态。用 Tab 和支持的操作键检查焦点、触发次数及关闭恢复；弹层需在实际 Portal 位置检查样式。

## 完成条件

运行 `pnpm typecheck`，对改动的 TS/TSX 文件执行 `pnpm exec eslint` 并显式传入路径。只跑相关行为测试。按[界面验证](../verify-juju-ui/SKILL.md)打开 `/?builtin=design-system#<页面ID>` 和受影响使用页，比较状态切换前后尺寸。若尚无业务调用方，注明只验证了工作台。汇报公共接口、工作台入口、兼容性和验证结果。
