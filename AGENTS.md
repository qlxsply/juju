# JuJu 代理开发规范

## 协作与范围

- 默认用中文沟通。先明确用户要解决的问题、修改范围和可观察的验收条件。
- 用户要求先评估或确认时，先给方案并等待确认。重大架构变化、破坏性迁移先说明影响、备份与恢复路径。
- 保留已确认的设计和现有行为。发现冲突时说明依据与选择，避免顺手改写无关代码。
- 大任务按可独立验证的行为分步交付。排查问题先复现，再验证根因和修复效果。

## 架构与数据

- JuJu 是 Tauri 桌面工具集。React 负责展示与交互，TypeScript 承担工具业务，QuickJS 按需运行 TypeScript 后台。
- 工具通过公共 SDK 访问宿主。新增 Rust 服务前先确认现有能力不足，并说明可复用场景和权限边界。
- 新工具按[新增工具流程](docs/development.md#new-tool)接入。`src/tools/` 的直接子目录均视为工具，临时目录放到别处。
- 工具专有模型、格式和迁移留在工具内部。跨层接口统一术语，用类型表达状态、错误和可选值。
- 修改[数据读写](docs/development.md#data)前检查旧格式、冲突、损坏及失败恢复。使用独立样本或测试库，保护用户数据和凭据。
- 跨窗口、后台和数据库操作先明确状态所有者与资源释放时机。重试、重启或重复通知应安全；写入结果不明时先核实，避免重复执行。
- 改窗口、设置、后台或宿主时，分别查阅[窗口生命周期](docs/development.md#windows)、[配置与快捷键](docs/development.md#config)、[后台](docs/development.md#background)、[Rust 边界](docs/development.md#rust)。

## 代码与重构

- 用清晰的文件名、类型、函数名和属性名表达意图。注释只保留必要的原因、约束和兼容性背景。
- 优先复用并简化已有实现。先迁移调用方，核对动态引用、生成入口和兼容要求，再删除旧接口。
- 从类型与控制流解决问题，避免用不安全断言、关闭检查或忽略错误掩盖问题。
- 重要阈值给出来源或测量依据。重复出现的问题优先通过类型、结构或定向回归检查防止复发。

## 前端与设计系统

- 遵循[前端规范](docs/development.md#frontend)。页面优先使用 `src/components/ju/` 的公共组件；新增或修改公共组件时同步维护工作台示例。
- 全局基础、公共 Ju 组件、日期控件和窗口框架使用普通 CSS；启动器、设置及工具使用 CSS Modules。通用样式直接引用[设计令牌](docs/development.md#设计令牌)，新增公共令牌同步更新工作台。
- `z-index` 必须使用层级令牌，禁止硬编码层级数值。浮层挂载到所属页面或对话框的容器，遵循[浮层与堆叠顺序](docs/development.md#浮层与堆叠顺序)。
- 确保标签、焦点顺序、键盘操作与焦点恢复可用。快捷键尊重输入法、编辑状态和事件消费结果，Esc 每次退出一层。
- `JuActionIcon` 负责绘制操作图标，SVG 画布和含描边的实际图案外接矩形均为 16 × 16 px。纯图标按钮用 `JuIconButton` 提供交互与可访问名称。
- 应用与工具品牌图标从 `assets/icon-sources/` 原稿生成，遵循[图标设计规范](docs/icon-design.md)。派生资源通过生成流程更新。

### 桌面界面尺寸

页面间距优先 8px，固定窗口与组件按 4px 网格，局部允许 2px 微调、1px 描边。需要黄金比例时，先确定受约束的主边，再将另一边按 `round((主边 × φ 或 ÷ φ) / 4) × 4` 取整；内容下限和工作区优先。不要对用户自由调整的尺寸强制吸附。

固定控件使用公共尺寸与行高令牌，单侧分隔线不占用居中空间。悬停、勾选、聚焦和加载不应改变几何尺寸。验证列表时同时检查实际像素与 DOM 坐标，覆盖奇偶窗口尺寸和不同 DPI。示例见设计系统“布局规范”。

## 测试与验收

- 只运行与改动直接相关的检查和测试。除非用户明确要求，不运行完整测试套件。按[验收指南](docs/development.md#verification)选择命令。
- 文档检查链接、路径和示例；TypeScript 检查类型、改动文件的 ESLint 及相关行为；Rust 选择相关构建检查与具体测试过滤器。
- 新增工具即使没有改 Rust，也要检查清单和 Cargo 构建。涉及生成资源时核对原稿、派生文件与引用。
- 界面检查实际渲染与交互，公共组件还要检查受影响的使用页面。涉及原生能力时单独验证桌面端。
- 汇报验证环境、结果、未覆盖范围和原因。区分浏览器模拟、构建通过和原生实测。

### 本地验证脚本

`scripts/` 根目录只放项目运行、编译、资源生成、打包和发布所需的脚本及其依赖。所有测试、调试和验证脚本（包括可复用的回归测试脚本）及配套样例统一放在 `scripts/local/`，按需创建。该目录由 Git 忽略，不得强制添加到 Git，构建、打包、发布和 CI 不得依赖其中的文件。

临时数据和截图也放在该目录。验证后关闭本次启动的临时服务，保留用户原有进程。

## Git 与授权

- 动手前区分已暂存、未暂存及未跟踪的工作，保留用户改动。完成后核对差异、生成文件和无关改动。
- 提交、推送、发布、破坏性 Git 操作和外部写入须有明确授权。Skill 不扩大授权；并行代理须由用户明确要求。

<!-- code-review-graph MCP tools -->
## 代码知识图谱

探索代码及分析关系时优先使用 `code-review-graph` 缩小范围。普通文本、配置键和日志直接检索。

| 任务 | 优先工具 |
| --- | --- |
| 定位实现 | `semantic_search_nodes_tool(include_source=True, expand_neighbors=True)` |
| 架构与模块 | `get_architecture_overview_tool`、`list_communities_tool` |
| 调用、导入、测试 | `query_graph_tool` 的 `callers_of`、`callees_of`、`imports_of`、`tests_for` |
| 影响与重构 | `get_impact_radius_tool`、`get_affected_flows_tool`、`refactor_tool` |
| 变更审查 | `detect_changes_tool`、`get_review_context_tool` |

图谱可能过期或遗漏动态引用。工具不可用、结果为空或不完整时，结合源码、清单、引用和测试检索。改行为前核实实现和相关测试，尤其是迁移、重试、回退、恢复和兼容逻辑。以实际源码为准。
<!-- /code-review-graph MCP tools -->

## Skill 选择

按任务匹配，详细场景、调用方式和替代步骤见 [Skill 使用指南](docs/agent-skills.md)。标为「手动」的技能只在用户点名时使用。缺少技能时按项目文档和可用工具完成同等检查。

- 新工具、公共组件：`create-juju-tool`、`create-ju-component`。
- 界面、图标与原生验证：`verify-juju-ui`、`verify-juju-icons`、`verify-juju-desktop`。
- 需求与建模：`grilling`、`domain-modeling`；代码探索与设计：`explore-codebase`、`codebase-design`、`architect`（手动）。
- 调研与原型：`research`、`prototype`；测试先行：`tdd`。
- 类型与注释专项：`typescript-best-practices`、`no-comments`（均手动）。
- 浏览器验证：`browser`；调用链排查：`debug-issue`；疑难故障与性能：`diagnosing-bugs`。
- 重构：`refactor-safely`；影响验证：`blast-radius`（手动）。
- 日常审查：`review-changes`；按基线审查规范与需求：`code-review`。
- 代理文档：`writing-for-agents`；技术写作和交接：`technical-writing`、`handoff`（均手动）。
