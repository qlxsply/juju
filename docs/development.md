# JuJu 开发指南

适用于维护 Windows 桌面应用、开发随应用发布的内置工具，以及扩展 TypeScript SDK 和 Rust 宿主。首次开发先读第 1、2 节；新增工具从第 3 节开始，按实际需要选读后续章节，最后按第 10 节验收。

[1. 架构边界](#architecture) · [2. 开发环境](#environment) · [3. 新增工具](#new-tool) · [4. 前端规范](#frontend) · [5. 窗口生命周期](#windows) · [6. 配置与快捷键](#config) · [7. 数据与数据库](#data) · [8. 工具后台](#background) · [9. Rust 宿主](#rust) · [10. 测试与交付](#verification)

文中“必须”“禁止”表示开发约束，部分需要代码审查和手动验证；“建议”表示默认做法。清单字段、权限、错误码和接口签名以链接的校验脚本与源码为准。修改这些契约时同步更新本文、示例和测试。

<a id="architecture"></a>
## 1. 架构边界

**TypeScript 负责工具业务，Rust 负责可复用的本机能力。** 工具的后台逻辑也可以用 TypeScript 编写。是否需要常驻后台、是否需要新 Rust 能力，是两个独立的决定。

```text
启动器 / 设置 / 工具窗口（WebView2，每个窗口独立）
  React 视图 → 工具 client.ts / 业务模型 → UI SDK
                                           ├─ 浏览器预览：已有模拟实现
                                           └─ 桌面：Tauri IPC → Rust 命令
                                                                ├─ 文件、配置、窗口、数据库、系统服务
                                                                └─ run_tool_request → 工具事件队列
时钟 / 调度 / 文件变化 / 连接变化 ────────────────────────────────────→ 工具事件队列
                                                                    ↓
                                                     QuickJS：工具 background.ts
                                                        ↓ 后台 SDK host
                                                     Rust 宿主服务 → 结果 / 事件
```

| 责任 | 位置 | 边界 |
| --- | --- | --- |
| 应用外壳 | [App.tsx](../src/app/App.tsx)、[shell](../src/components/shell/) | 启动器、设置导航、窗口框架、就绪和关闭协调。新增普通工具不在这里加 ID 分支。 |
| 工具 | [src/tools/](../src/tools/) 下各工具目录 | 界面、业务校验、数据格式、迁移、快捷键行为、可选后台。禁止直接导入 `@tauri-apps/*` 和 `src/services/**`，包括别名路径。 |
| 公共前端 | [Ju 组件](../src/components/ju/)、[日期控件](../src/components/date-time/)、[设计系统](../src/design-system/) | 通用交互、无障碍、令牌和主题。公共模块不引用某个工具的业务实现。 |
| 公共 SDK | [src/sdk/](../src/sdk/) | 提供面向能力的类型、错误和接口；区分 WebView 与 QuickJS。公共接口不包含工具专属格式或业务判断。 |
| 平台适配 | [tauri](../src/services/tauri/)、[browser](../src/services/browser/) | 封装 IPC、事件、预览模拟。宿主桥接集中于平台层和应用外壳。 |
| Rust 宿主 | [src-tauri/src/](../src-tauri/src/) | 窗口、文件、配置、调度、数据库、系统、诊断、进程生命周期；在原生边界验证请求。 |
| 构建 | [工具生成脚本](../scripts/build-builtin-tools.mjs)、[build.rs](../src-tauri/build.rs) | 从同一份声明派生注册表、权限、配置和后台包。禁止手改生成文件。 |

内置工具是随应用编译发布的受信代码。运行时不从用户业务目录加载可执行工具。工具间不直接导入彼此的组件、样式、后台或存储实现；确有复用需求时，提取不依赖具体工具的模块。业务数据的所有权仍归各工具。

### 选用哪条实现路径

| 需求 | 实现 | 参考 |
| --- | --- | --- |
| 只在窗口打开时计算、展示 | React + 纯 TypeScript；重计算可放 Web Worker，关闭时终止 | [JSON 转换](../src/tools/json/transform.ts)、[Worker](../src/tools/json/transform.worker.ts) |
| 读写工具文档、设置、导入导出、打开子窗口 | 工具客户端调用现有 UI SDK；不新增 Rust 命令 | [JSON 客户端](../src/tools/json/client.ts)、[文档管理](../src/tools/json/documents.ts) |
| 使用已有数据库能力 | UI SDK 会话或后台连接；业务 SQL、比较、备份格式在工具内 | [MySQL](../src/tools/mysql/) |
| 关窗后仍需调度、监听、通知或统一处理多窗口写入 | 在清单声明 TypeScript 后台，通过 QuickJS 和 `host` 执行 | [ToTo 后台](../src/tools/toto/background.ts) |
| 现有 SDK 缺少原生能力 | 先定义可复用契约，再扩展 Rust 服务和所需的 SDK 入口 | [第 9 节](#rust) |

<a id="environment"></a>
## 2. 开发环境与启动

Windows 使用 WebView2、MSVC C++ 工具链、Windows SDK、Rust stable 和 Node.js。按 [README 本地构建说明](../README.md#二获取源码与本地构建) 安装，版本以 [package.json](../package.json)、[Cargo.toml](../src-tauri/Cargo.toml) 和锁文件为准。以下命令均在仓库根目录的 PowerShell 执行。

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

浏览器访问 `http://127.0.0.1:1420/`。工具预览使用 `/?builtin=json`、`/?builtin=toto&view=history`、`/?builtin=design-system#button`；设置预览使用 `/?window=settings&section=display`。模拟层只覆盖部分能力。验证真实文件、托盘、窗口实例、系统快捷键、QuickJS 或数据库时，停止独立的 Vite 服务，再执行：

```powershell
pnpm tauri:dev
```

Cargo 构建也会调用 Node 和 esbuild，必须先安装前端依赖。改清单、后台、权限或 Rust 后，重新构建并启动桌面端；仅刷新 WebView 不会替换已嵌入的后台脚本。开发版有 `[DEV]` 标识，默认不注册全局快捷键，调试时可用 `juju.exe --dev-global-shortcuts`。开发数据位于 EXE 旁的 `juju-dev`；清理 `target` 前先备份。不要用真实业务目录做破坏性测试。

<a id="new-tool"></a>
## 3. 从零新增一个工具

### 3.1 开始前确定五件事

1. **身份**：稳定 ID、中文显示名、图标、默认启动单键、默认顺序。先检查所有 `src/tools/*/manifest.json` 和别名。
2. **窗口**：列出 `main`、子窗口、是否按业务对象复用、最小尺寸、就绪条件和关闭时要保护的操作。
3. **数据**：列出需要备份的业务文件、设置、可丢弃的运行状态；确定每种数据的写入方、版本和冲突处理。
4. **执行位置**：决定哪些计算在界面完成，哪些需要 Worker 或常驻后台。逐项核对 SDK，只有能力缺口才进入 Rust 开发。
5. **验收**：写明正常结果、空数据、失败、取消、关窗、停用、重启和升级后的预期行为。

### 3.2 建立目录

以下用 `text-stats` 演示一个临时文本统计工具。示例只在本文中，未注册到应用。`T` 和 `50` 是按当前四个工具选取的示例值，复制时重新检查占用情况。

```text
src/tools/text-stats/
├── manifest.json             必需，工具与窗口声明
├── icon.png                  示例使用本地 64×64 PNG
├── ui.tsx                    必需，默认导出窗口组件
├── stats.module.css          视图样式
├── model.ts                  纯业务函数，可供多个执行环境复用
├── client.ts                 按需：界面调用 SDK 的入口
├── storage.ts                按需：文件格式、版本、读写和迁移
├── config-declarations.json  按需：普通设置等声明
├── settings.tsx              settings: true 时必需
├── settings-data.ts          按需：设置预加载
└── background.ts             仅在声明后台时创建
```

前五个文件构成下方示例。**`src/tools/` 的每个直接子目录都会被构建脚本视为一个工具**，不要在该层创建无清单的 `shared/`、`examples/` 或临时测试目录。工具内部可按功能继续拆目录。

### 3.3 声明工具与窗口

`manifest.json`：

```json
{
    "id": "text-stats",
    "title": "文本统计",
    "defaultKey": "T",
    "order": 50,
    "icon": "./icon.png",
    "shortcutSettings": true,
    "windows": {
        "main": {
            "title": "文本统计",
            "width": 960,
            "height": 592,
            "minWidth": 680,
            "minHeight": 420,
            "decorations": false,
            "capabilities": ["custom-resize", "minimize"],
            "returnToLauncher": true
        }
    }
}
```

| 字段 | 规则 |
| --- | --- |
| `id`、`aliases` | ID 等于目录名；ID、别名、窗口名匹配 `^[a-z][a-z0-9-]{0,39}$`。各工具 ID 和别名全局不可重复。别名用于身份兼容，不会自动迁移文件或用户配置。 |
| `title`、`defaultKey`、`order` | 非空标题；单个大写字母或数字；安全整数。默认键和顺序分别全局唯一。新增顺序取当前最大值之后，保留用户已有排序和启用状态。 |
| `icon` | 相对工具目录，解析后必须是 `src/assets/icons/` 或 `src/tools/` 内真实存在的 `.png`、`.svg` 或 `.ico`。当前仅将 PNG 字节嵌入原生注册表。按[应用与工具图标设计规范](icon-design.md)交付原稿并生成 64×64 PNG。 |
| `windows` | 必须有 `main`。每个窗口有非空 `title`、正数 `width`、`height`；最小尺寸不能超过初始尺寸。`decorations` 如填写只能为 `false`。其他字段见第 5 节。 |
| `settings`、`shortcutSettings` | 前者启用自定义设置入口；只需要通用快捷键设置时可用后者。配置派生规则见第 6 节。 |
| `background` | 可选，工具根目录下的 `.ts` 文件名，仅允许字母、数字、下划线、连字符和 `.ts` 后缀。省略时不启动工具后台。 |

清单拒绝未知字段。新增字段需要同时检查 [清单校验](../scripts/tool-manifest.mjs)、[生成脚本](../scripts/build-builtin-tools.mjs)、[前端发现](../src/tools/builtins.ts)、[Rust 注册表](../src-tauri/src/registry/builtin_tools.rs) 和实际使用方。只在某一层添加类型不会自动产生行为。

### 3.4 实现最小界面

`model.ts`：明确统计口径。这里按 Unicode 码点计数，组合字符可能包含多个码点；空文本为零行。

```ts
export function summarize(text: string) {
    return {
        codePoints: Array.from(text).length,
        lines: text === "" ? 0 : text.split(/\r\n|\r|\n/).length,
    };
}
```

`ui.tsx`：默认导出接收 `{ view: string }` 的组件。应用外壳已提供窗口框架和时间上下文。示例输入只在当前窗口保留，不承诺保存。

```tsx
import { useState } from "react";
import { JuTextarea } from "../../components/ju";
import { summarize } from "./model";
import styles from "./stats.module.css";

export default function TextStatsWindow({ view }: { view: string }) {
    const [text, setText] = useState("");
    if (view !== "main") return null;
    const result = summarize(text);
    return (
        <main className={styles.panel}>
            <JuTextarea label="临时文本（关窗后清空）" rows={8} value={text}
                onChange={event => setText(event.currentTarget.value)} />
            <output aria-live="polite">
                {result.codePoints} 个码点，{result.lines} 行
            </output>
        </main>
    );
}
```

`stats.module.css`：

```css
.panel {
    display: grid;
    align-content: start;
    height: 100%;
    overflow: auto;
    gap: var(--space-2);
    padding: var(--space-4);
    color: var(--foreground);
    background: var(--background);
}
```

放入 `icon.png` 后执行 `node scripts/build-builtin-tools.mjs --check` 和 `pnpm build`，用 `/?builtin=text-stats` 验证。输入两行 `A` 和 `😀`，中间一个 LF，应显示 **3 个码点，2 行**。再开桌面版验证启动单键、标题、图标、缩放、关闭返回和禁用行为。

### 3.5 前后端分别需要做什么

| 增量 | 前端与工具代码 | 后台与 Rust |
| --- | --- | --- |
| 上述最小工具 | 新建目录、清单、图标、模型和视图 | 无需手工注册，无需 `background.ts` 或 Rust 改动。 |
| 记住显示选项 | 声明配置，添加设置页和客户端读写，处理刷新和冲突 | 复用统一配置服务。 |
| 保存用户文本 | 定义文件格式和文档客户端，处理未保存、保存失败和外部修改 | 复用文档服务；若多个窗口都可编辑，明确唯一写入方或使用版本冲突协议。 |
| 关窗后继续监控文件 | 界面请求后台、订阅变化并重读状态 | 增加 `background.ts`，注册监听，处理启动、变化、停止与恢复；现有 `host` 足够时不改 Rust。 |
| SDK 缺少系统服务 | 定义 SDK 类型、调用方式、错误和预览行为 | 按第 9 节增加通用 Rust 服务，按需接入 UI IPC、QuickJS 或两者。 |

**发现与打包过程**：[builtins.ts](../src/tools/builtins.ts) 用 `import.meta.glob` 读取清单和资源，按 `order` 排序，懒加载 `ui.tsx` 与设置页；[tool.tsx](../src/tool.tsx) 根据 `builtin` 和 `view` 选择窗口。`pnpm build` 先执行 `--check`，再进行 TypeScript 和 Vite 构建。Cargo 的 [build.rs](../src-tauri/build.rs) 调用同一生成脚本，在 `OUT_DIR` 写入 `builtin_tools.rs`、`config_declarations.json`、`tool_capabilities.json` 和已声明的后台包，并合并窗口权限。不要另建启动器列表、路由表或 Rust 工具枚举。

<a id="frontend"></a>
## 4. 前端与界面规范

### 4.1 TypeScript、React 与状态

- 遵守 [严格编译配置](../tsconfig.app.json) 和 [ESLint](../eslint.config.js)。类型导入用 `import type`。外部 JSON、文件、剪贴板、IPC 和后台事件先按 `unknown` 校验；`request<T>` 的类型参数不提供运行时校验。
- 组件命名用 PascalCase，Hook 用 `useXxx`。`ui.tsx` 负责视图分派；业务函数与 React 分离。共享模型不得依赖 DOM、Tauri、React 或只能在 Node 中运行的库，否则无法安全复用于后台。
- 临时交互状态留在组件或 Hook；跨窗口状态通过宿主、配置、持久化与事件同步。不同 WebView 中的模块变量、React Context 和 Zustand store 相互独立。不要用全局 store 代替持久化或并发控制。
- 每个异步操作定义加载、空结果、失败、重试或取消状态。防止重复提交、过期请求覆盖新选择，以及组件卸载后继续写状态。监听器异步注册完成时若已卸载，立即解除监听；清理计时器、Worker、编辑器、拖拽捕获和会话。
- 大列表使用已有分页和列表能力；重计算避免阻塞输入。浏览器 Worker 与窗口同生命周期。只在确有独立生命周期需求时引入 QuickJS 后台。

### 4.2 组件、样式与尺寸

- 页面优先从 `components/ju` 选用已有按钮、表单、列表、树、弹窗、提示和滚动区。`components/ui` 存放底层原语；应用和设置页遵守导入限制。新通用组件放在 `components/ju/`，从 `index.ts` 导出，在[设计系统工作台](../src/tools/design-system/)补正常、禁用、错误、加载及键盘示例。
- [全局入口](../src/styles.css) 只汇总 Tailwind、令牌、主题、基础与焦点样式。Air Datepicker 样式由设置和工具入口加载。公共 Ju 组件、日期控件和窗口框架使用同目录普通 CSS，由组件显式引入。Ju 公共类统一用 `ju-` 前缀。
- 启动器、设置页、工具使用 Vite CSS Modules。选择器用局部 camelCase；由实际使用者 `import styles from "./stats.module.css"`，通过 `styles.panel` 引用。多状态组合使用 `clsx`、`data-*`、`aria-*`，避免拼接构建后的类名。默认类型声明不校验每个类名，必须核对引用和实际渲染。
- 优先用组件属性、插槽和 CSS 变量控制外观。必须覆盖公共类时限定在局部类下，如 `.sidebar :global(.ju-button-navHead)`。Portal 不继承原容器的祖先选择器，给弹层自身传局部类。不要在工具里定义裸 `button`、`:root` 或全局 `.ju-button` 覆盖。DOM 查询优先使用 ref、角色或 `data-*`。
- 复用 [tokens.css](../src/design-system/tokens.css)、[themes.css](../src/design-system/themes.css) 和 [focus.css](../src/design-system/focus.css)。使用语义色、控件高度和行高令牌。验证浅色、深色、跟随系统、键盘焦点与高对比度；不可单靠颜色表达错误。
- 页面间距优先 **8px**；固定窗口和组件以 **4px** 为网格，局部可用 2px 微调、1px 描边。需要黄金比例时先定受约束的主边，另一边取 `round((主边 × φ 或 ÷ φ) / 4) × 4`，`φ ≈ 1.618`。内容下限和工作区优先，用户自由调整的尺寸不强制吸附。
- 单侧分隔线不得挤占居中空间。悬停、勾选、聚焦、加载切换保持几何尺寸。长文本、日期时间和操作列必须在最小窗口下验证；列表同时检查截图实际像素与 DOM 坐标，覆盖奇偶窗口尺寸、100% / 125% / 150% DPI。参见[布局规范](../src/tools/design-system/LayoutGuide.tsx)。

上下文菜单的文字校正以工作台 `#context-menu` 中的「中英文对齐对照」为样本。原先 100% 下「新增版本」字形相对行中心高 1 CSS px，150% 和 200% 下偏差不足 0.5 px，因此只在不高于 125% 时下移文字 1 px。更换字体或行高时在 100%、125%、150%、175%、200% 复测图案、字形与行中心，避免将该校正套用到其他控件。

### 设计令牌

- 通用颜色、圆角、边框、控件和图标尺寸、间距、排版、阴影、动效及层级直接引用 [tokens.css](../src/design-system/tokens.css) 和 [themes.css](../src/design-system/themes.css)。优先按用途选择语义令牌，例如按钮高度用 `var(--button-height)`，完整边框用 `var(--border-default)`，单侧分隔线用 `var(--border-thin)`。普通图标可用 `ju-icon` 或 `ju-icon-sm`。
- 语义令牌复用基础令牌。公共组件管理自身样式，页面通过已有属性选择规格。新增公共令牌时同步更新[工作台目录与使用示例](../src/design-system/tokens.ts)，在浅色和深色下检查实际值与示例。
- 工具专有配色、图标校验底色、列宽、拖动和虚拟滚动计算、控件内部几何与像素校正可以局部定义。按用途判断，避免把同值的图标尺寸、边距和控件高度相互绑定。

### 浮层与堆叠顺序

- `z-index` 统一使用 [层级令牌](../src/design-system/tokens.css)，禁止在组件和业务代码中硬编码数值或按嵌套深度累加。列表、滚动区用 `isolation: isolate` 隔离基础内容、局部突出、固定列、表头、交叉单元格和滚动条。窗口边缘、下拉列表、日期和消息浮层、操作菜单、工具提示、遮罩、对话框、通知依次升高。
- Radix 浮层使用 [LayerPortal](../src/components/ui/layer-portal.tsx) 传入原语的 Portal，已有 `PopoverPortal` 自动接入。第三方控件使用 `useLayerContainer()`，返回 `null` 时等待容器挂载，卸载时释放实例。页面默认挂到 `document.body`。对话框内部挂到其焦点范围内的专属容器，避开滚动区裁剪。不要给对话框及浮层容器添加改变固定定位坐标的 `transform`。
- 每个 `JuDialog` 在窗口根部建立独立堆叠上下文，遮罩和内容一起按打开顺序叠放。子对话框关闭后焦点回到触发控件。`JuToast` 在窗口级显示，不截获指针。用工作台 `#token-层级`、`#list` 和 `#dialog` 验证数值、滚动交叉区、嵌套交互和焦点恢复。

### 4.3 键盘与可访问性

升级 Tauri 时复核内置 `toggle-devtools.js` 和 IPC 权限拒绝格式。若仍需[兼容处理](../src/services/tauri/devtools.ts)，在调试构建和启用 `tauri/devtools` 的非调试构建中验证：`Ctrl+Shift+I` 可送达业务控件，只有预期的内部命令拒绝被过滤，其他异常仍上报；切换开发模式前后分别检查裸 F12 和带修饰键的 F12。

输入关联可读标签；纯图标按钮提供可访问名称。Tab 顺序、列表方向键、弹层初始焦点和关闭后的焦点恢复要可预测。快捷键尊重输入法合成、`defaultPrevented`、编辑焦点、只读和忙碌状态。只在真正处理命令时拦截默认行为。

遵循 [useEscapeManager](../src/hooks/useEscapeManager.ts) 的分层处理：先处理弹出层、临时交互、字段编辑和编辑器内部状态，再处理当前操作、对话框和窗口。一次 Esc 只退出一层。通过 [registerOperation](../src/sdk/operation.ts) 登记可取消操作；在操作真正结束时注销，不能在刚发出取消信号时就允许窗口关闭。

<a id="windows"></a>
## 5. 多窗口、就绪与关闭

### 窗口声明

| 场景 | 约定 |
| --- | --- |
| 多视图 | `windows` 中逐一声明，在 `ui.tsx` 按 `view` 分派。参考 [ToTo 入口](../src/tools/toto/ui.tsx)。共享 `WindowFrame`，标题栏操作可用 `WindowActions`。 |
| 固定或可调整窗口 | `resizable` 默认 `true`。固定窗口不能启用 `custom-resize` 或 `restoreDefaultSize: true`。`fitHeight` 用于内容高度适配，`returnToLauncher` 控制返回行为。 |
| 权限 | `capabilities` 允许 `minimize`、`custom-resize`。省略时可调整窗口默认有最小化，固定窗口默认无该权限；生成器为可调整窗口补充自定义调整权限，恢复默认尺寸会追加设置尺寸和居中权限。按需求声明，禁止扩大所有窗口权限。 |
| 首开最大化 | `maximizeOnFirstOpen` 引用本工具真实的布尔配置 ID，需要 `settings: true`。 |
| 临时子窗口 | 按需使用 `temporary`、`cascade`。同一视图需要按对象区分实例时设 `keyed: true`，`main` 禁用该选项。普通窗口不传 key；按键窗口必须提供 1–96 位 ASCII 字母、数字、`-` 或 `_`。 |

### 打开、复用与数据

前端以 [index.html](../index.html)、[settings.html](../settings.html) 和 [tool.html](../tool.html) 分别启动主界面、设置和工具。三者共用窗口握手和主题。启动器只读取 [工具摘要](../src/tools/metadata.ts)，字段由 [Vite 配置](../vite.config.ts) 从清单提取。旧浏览器预览地址 `/?builtin=json` 和 `/?window=settings` 仍可用。新增工具沿用清单和 `ui.tsx`，无需注册新的 HTML 入口。

大型工具可以在窗口框架和关闭守卫就绪后继续加载编辑器。参考 [JSON 编辑器运行时](../src/tools/json/editor-runtime.ts)：文档和编辑器并行加载，文档就绪前禁止输入。预热由宿主根据本机使用频率自动安排，用户可在“窗口与内存”中开关预热。

启动器随应用常驻。设置中的“性能与资源”控制普通工具窗口：节能模式在关闭时销毁窗口；均衡模式优先保留两个闲置窗口，超过预算时先回收未使用的预热窗口，再按最久未使用顺序回收；性能模式在内存充足时保留已使用的窗口。临时窗口始终在关闭时销毁。回收只影响界面，常驻后台继续运行。

在 `windows.main` 或普通附属窗口中声明 `evictable: true`，允许宿主在隐藏后尝试挂起或回收。默认不参与自动回收，临时窗口和按键窗口不能启用。守卫收到 `evict` 时只检查状态，有未保存内容、进行中的操作或无法判断时立即返回 `false`；不要弹窗、保存、取消任务或抢焦点。宿主只接受当前实例的确认，超时保留窗口。

允许提前加载的主窗口可同时声明 `prewarm: true`。通过 [useWindowPhase](../src/sdk/windows/lifecycle.ts) 区分 `prewarmed`、`active` 和 `hidden`。预热不得创建文档、建立业务连接、弹出对话框或自动执行任务。隐藏时停止可选轮询，恢复后先同步数据。参考 [JSON 工具](../src/tools/json/JsonToolWindow.tsx)。需要应用启动即运行的后台声明 `backgroundStart: "startup"`（默认），仅在收到界面请求后才需要启动的后台可使用 `"onDemand"`，首次启动后保留到工具停用或应用退出。

调度策略见 [resources.rs](../src-tauri/src/windows/resources.rs)。每 5 秒采样一次，空闲时每轮最多预热一个窗口；均衡和性能模式的预热上限分别为 1、2，避免多个 WebView 同时争抢前台启动资源。使用次数保存在 `cache/tool-usage.json`，只含工具 ID 和计数。Windows 取可用物理内存和提交余量中的较小值。初始保留量按物理内存的 5% 计算，限制在 512 MiB 到 2 GiB，给小内存设备留出余量，同时限制高内存设备的回收门槛。低于保留量才触发压力回收；低于两倍保留量时停止预热。均衡模式或内存偏紧时，隐藏满 60 秒可尝试挂起；压力恢复后等待 60 秒再预热。这些是初始策略参数，应根据实际设备日志调整。

升级时，旧 `releaseMemoryOnWindowClose` 为 `true` 映射到节能模式，`false` 映射到性能模式。首次迁移通过统一配置服务在原目录生成 `config.json.backup-*`。回退时退出应用，另存当前配置，再用对应备份恢复 `config.json`。启动耗时可按日志事件 `window.prepare`、`window.start`、`window.frontend`、`window.reuse` 和 `launcher.tray` 核对。前端计时与宿主就绪等待有重叠，不能直接相加。

界面调用 `client.open("detail", recordId, data)` 前须声明 `detail` 且启用 `keyed`。用 `windowKey()` 读取业务键；用 URL 的 `instance` 调 `client.readWindowData<T>(instance)` 读取本次窗口参数。两者用途不同，不能互换。复用窗口时通过 `onWindowEvent("app:builtin-window-data-changed", ...)` 重新读取，处理缺失参数和旧异步结果。参数只传必要、可序列化的数据，禁止在 URL、标题或 key 中放秘密。

### 就绪与关闭

1. 外壳负责基础监听、内容挂载和 `complete_window_ready`。只为必须在显示前满足的条件设置 `ready`。未满足条件会导致窗口迟迟不可见。
2. `ready: ["guard"]` 由 `toolCloseCoordinator.hasGuards()` 判断，必须真正注册守卫。其他名称在对应条件达成后调用 `windowReadiness.mark(name)`，卸载时调用返回的清理函数。加载失败时要提供可显示的错误状态或明确终止打开流程，不能无限等待。
3. 在窗口根组件稳定挂载守卫，覆盖 `"window"`、`"disable"`、`"exit"`。允许关闭返回 `true`；取消、保存失败或提交结果未确认时返回 `false`。守卫须读取最新状态并防止重复提交，注册 ID 在同一窗口内唯一。

```tsx
// 放在窗口组件内；prepareClose 是工具定义的稳定回调。
useEffect(() => toolCloseCoordinator.register("draft", prepareClose), [prepareClose]);
```

4. 普通关闭走 [closeCurrentToolWindow](../src/sdk/windows/host.ts)。只有工具必须接管关闭请求时才用 `handlesClose: true`，并处理 `app:request-tool-window-close`、重复请求与失败恢复。参考 [提醒窗口](../src/tools/toto/TotoReminderWindow.tsx)。禁止通过直接销毁窗口绕过未保存检查。

<a id="config"></a>
## 6. 设置、配置声明与快捷键

### 增加设置的步骤

1. 在清单设置 `settings: true`，创建默认导出组件的 `settings.tsx`。接收 [ToolSettingsProps](../src/sdk/config/settings.ts)：`refresh`、`reportError`、可选 `globalShortcutConflict`。复用 [设置控件](../src/components/shell/settings-controls.tsx)，处理加载、刷新、失败和恢复。
2. 在工具目录创建 `config-declarations.json` 数组。配置 ID 需要长期稳定；名称可翻译，禁止以显示名当存储键。示例：

```json
[
    { "id": "showLines", "name": "显示行数", "kind": "config",
      "valueType": "boolean", "editable": true, "default": true }
]
```

3. 通过 `client.readConfig("settings")` 和 `client.readConfig("shortcuts")` 获取各自的 `{ values, revision }`。校验读取结果，默认值通过 [configDefault](../src/sdk/config/defaults.ts) 从声明读取。预加载可添加 `settings-data.ts`，导出带 `refresh()` 的 `settingsCache`，参考 [JSON 设置缓存](../src/tools/json/settings-data.ts) 和[设置面板](../src/tools/json/settings.tsx)。浏览器没有通用配置模拟，需单独处理预览分支。
4. 使用 `client.updateConfig(file, snapshot.revision, changes)` 提交差量，或使用 [saveToolConfig](../src/sdk/ui.ts)。一次交互只改一类文件，普通设置和快捷键不能混合提交。成功后更新快照，冲突时重新读取并提示用户。验证已打开窗口、后台和重启后的值。

配置支持 `boolean`、`integer`、`string`、`stringArray`。整数可声明 `min/max`；字符串可设 `choices` 或 `format`（`unsignedInteger`、`optionalClockTime`），两者互斥。声明 ID 匹配 `^[A-Za-z][A-Za-z0-9_-]{0,63}$`，同一 `kind` 内唯一。完整规则见 [config-declarations.mjs](../scripts/config-declarations.mjs)。

### 快捷键的三个作用域

| 作用域 | 来源与行为 |
| --- | --- |
| `launcher` | 从 `defaultKey` 派生 `launcherKey`，只在启动器选择工具。 |
| `global` | `settings` 或 `shortcutSettings` 启用时派生 `globalShortcut`，默认 `None`，由宿主负责系统注册。 |
| `window` | 工具声明命令、标签、按键和上下文，工具视图负责实际分发。声明不会自动创建业务回调。 |

构建还会派生 `toolEnabled`。不要在配置文件重复声明派生项或复制快捷键默认值。窗口内命令可在清单中增加以下字段：

```json
{
    "shortcutContexts": { "main": ["main", "editor"] },
    "shortcutSources": [{
        "defaults": { "Clear": "Alt+L" },
        "labels": { "Clear": "清空文本" },
        "contexts": { "Clear": ["editor"] }
    }]
}
```

未指定上下文时默认使用窗口名。显式上下文必须属于已声明的窗口，名称在工具内唯一；命令上下文非空。不可编辑命令可用 `readOnly` 或 `fixedDeclarations`。裸 Esc 用于分层关闭，裸 F12 保留给开发模式，关闭开发模式也不能绑定；旧配置在初始化时备份并将冲突项恢复为声明默认值。带修饰键的组合仍按正常规则校验。检查与系统、其他工具、编辑器内置命令和相同上下文的冲突。复用 [快捷键 SDK](../src/sdk/config/shortcuts.ts)，参考 [JSON 清单](../src/tools/json/manifest.json)。

<a id="data"></a>
## 7. 数据、文件与数据库

### 7.1 存储归属

| 数据 | 位置和接口 |
| --- | --- |
| 业务文件 | 实际业务根目录 `tools/<id>/`；界面 `toolClient` 文档 API，后台 `host.read/write`。由工具定义格式、迁移和备份说明。 |
| 设置和快捷键 | 通过统一配置 API 操作；`"settings"`、`"shortcuts"` 是逻辑类别。不要自行解析宿主配置文件。 |
| 本机运行状态 | 应用根目录 `runtime/tools/<id>/<业务根目录哈希>/`；后台 `host.readRuntime/writeRuntime`。切换数据根目录时不能复用另一份业务数据的运行状态。 |
| 缓存、日志 | 应用根目录的 `cache/`、`logs/`，缓存必须可以重建。日志不得承担业务恢复职责。 |

业务目录可变，切换在下次启动生效且不会自动复制旧数据。禁止拼接 EXE 路径或假定当前工作目录。新增存储格式应记录编码、版本、空值、排序、坏数据处理和迁移步骤。迁移前备份，迁移过程可重复执行；遇到不支持的新版本或解析失败时保留原件，禁止用空数据覆盖。

### 7.2 文档读写与冲突

在工具 `client.ts` 绑定自身清单 ID。举例：为文本统计增加用户主动保存功能。

```ts
import { toolClient } from "../../sdk/ui";
import manifest from "./manifest.json";

const client = toolClient(manifest.id);
const file = "draft.txt";

export const loadDraft = () => client.readDocument(file);
export const saveDraft = (text: string, revision: string | null) =>
    client.writeDocument(file, text, revision);
```

- `readDocument` 返回 `{ text, revision }`，文件不存在时两者为 `null`。空字符串是有效文件内容。`writeDocument` 返回新 revision，下一次保存必须使用它；`null` 表示预期文件不存在，不能用来强制覆盖。删除也要携带已读版本。
- 保存时捕获提交的内容和版本。若用户在保存期间继续修改，只更新已保存基线，保留后续编辑。冲突时保留本地草稿，让用户选择重读、比较或另存。增加持久化后同步增加关闭守卫。
- 主文件和关联文件需一起更新时优先使用 `commitDocuments(primary, related)`，每项带版本，相关文件可以用 `text: null` 表示删除。检查失败回滚和恢复；不要假定任意多次独立写入具备事务性。
- 使用工具内的相对路径和 `/` 分段。禁止绝对路径、`.`、`..`、空段、Windows 保留设备名和重定向路径。外部文件、目录、拖放、剪贴板使用 [UI SDK](../src/sdk/ui.ts)、[目录 SDK](../src/sdk/filesystem/directories.ts) 和[剪贴板 SDK](../src/sdk/system/clipboard.ts)。宿主仍需独立检查路径、长度和归属。
- 浏览器只有部分 [文档模拟](../src/services/browser/documents.ts)。没有模拟的原生功能通过 `isDesktop()` 明确降级或提示用户。不得把浏览器模拟成功当作真实落盘成功。

### 7.3 跟踪一次保存：从 React 到磁盘

以保存 `draft.txt` 为例，排查故障时按以下顺序检查：

| 步骤 | 调用位置 | 要确认的事实 |
| --- | --- | --- |
| 1. 捕获快照 | 工具视图 → `saveDraft(text, revision)` | `revision` 来自用户开始编辑的那份快照。点击保存时重新读取最新版本再覆盖，会绕过冲突保护。 |
| 2. 提交请求 | [toolClient.writeDocument](../src/sdk/ui.ts) → [invoke](../src/services/tauri/invoke.ts) | 桌面命令为 `write_tool_document`，参数是 `tool`、`name`、`text`、`revision`，适配层附加追踪信息。浏览器走独立模拟。 |
| 3. 验证和调度 | [命令注册](../src-tauri/src/lib.rs) → [write_tool_document](../src-tauri/src/filesystem/tool_documents.rs) | `owns_window` 核对实际调用窗口和工具的归属；通过 `spawn_blocking` 进入阻塞任务，由宿主定位工具目录。 |
| 4. 比较并替换 | `write_text` → `write_locked` → [write_atomic_if_unchanged](../src-tauri/src/filesystem/file_io.rs) | 在目录资源锁内验证路径、读取当前快照并比较版本；原子替换阶段再次防止覆盖已变化的内容。 |
| 5. 处理结果 | SDK → 工具客户端 → 视图 | 成功返回新版本；`conflict` 保留草稿并进入冲突处理。版本只用于相等性校验，禁止自行构造、排序或写入日志；浏览器模拟的版本可能就是正文。 |

QuickJS 的 `host.write` 不发起窗口 IPC。它通过[后台宿主](../src-tauri/src/background/mod.rs)取得写入许可、检查后台存活状态，再调用 `tool_documents::write`，最终复用同一套版本检查。当前后台普通文档读写有 **16 MiB** 上限，UI 单文档命令没有传入相同上限。两端共用数据时按更严格的限制设计，避免界面能保存、后台却无法读取。

**冲突验收用例**：窗口 A 和 B 同时读到版本 `r0`，A 保存后得到 `r1`，B 仍以 `r0` 保存不同内容。预期 B 收到 `conflict`，A 的磁盘内容不变，B 的编辑内容仍可复制或另存。若工具只有一个窗口，可用外部编辑器模拟 A 的写入。

### 7.4 MySQL

- 受信内置工具可直接使用 [数据库 SDK](../src/sdk/database/mysql.ts)，不增加按工具审批的数据库授权。实际权限由数据库账号决定。连接配置、证书来源、业务查询、比较、导出和备份策略归工具。
- 界面 `await openMysqlSession(options, signal)` 后在 `finally` 中 `await session.close()`。后台用 `host.openConnection(options)`，按需 `watchConnection`，结束时 `await host.releaseConnection(id)`。会话 ID 只在当前有效期内使用。
- 值使用参数化查询；动态标识符单独验证和转义。查询用 `query`，写入用 `execute`，具名元数据和分页使用 [metadata.ts](../src/sdk/database/metadata.ts)。校验返回字段、空值、分页游标和取消状态。写操作超时先核对实际结果，禁止盲目重放。
- **现有 MySQL 工具在 `tools/mysql/connections.csv` 明文保存密码**，证书与私钥在 `tools/mysql/certificates/<连接 ID>/`。Rust 接收本次会话参数与 PEM 内容，不持久化这些凭据。备份会包含敏感文件，禁止写入日志、测试快照或提交到仓库。新增工具不要直接依赖该 CSV 作为公共凭据接口。

<a id="background"></a>
## 8. 开发 TypeScript 工具后台

### 8.1 接入和调用

以下是独立于最小界面的可选扩展示例：关闭工具窗口后继续监听文档变化，重新打开时可查询已保存草稿的统计结果。单纯的界面统计无需后台。

1. 在清单顶层添加 `"background": "background.ts"`。构建器使用 esbuild 将依赖打包为 ES2020、neutral、IIFE，禁止未解析的外部导入。QuickJS 环境不能假定有 React、DOM、Node 文件系统、浏览器计时器或 Tauri API。
2. 用 [defineBackground 和 host](../src/sdk/background/host.ts) 定义事件入口。模型保持纯函数，后台不会直接读取组件状态。

`background.ts`：

```ts
import { defineBackground, host } from "../../sdk/background/host";
import { summarize } from "./model";

defineBackground(async event => {
    switch (event.type) {
        case "start":
            await host.watch();
            return;
        case "files":
            host.emit("draft-changed");
            return;
        case "request": {
            if (event.method !== "savedStats" || event.data !== null) {
                throw new Error("不支持的请求或参数");
            }
            const { text } = await host.read("draft.txt");
            return text === null ? null : summarize(text);
        }
    }
});
```

3. 在第 7 节的 `client.ts` 中增加以下接口，供桌面工具窗口调用。预览模式使用模拟文档。若项目要长期维护读写两端，将文件名和请求类型放入工具内无平台依赖的共享文件。

```ts
import { isDesktop } from "../../sdk/windows/host";
import { summarize } from "./model";

export async function loadSavedStats() {
    if (isDesktop()) {
        return client.request<ReturnType<typeof summarize> | null>("savedStats");
    }
    const { text } = await loadDraft();
    return text === null ? null : summarize(text);
}
```

4. 视图挂载时先订阅 `onAppEvent("text-stats:draft-changed", ...)`，再主动读取一次。事件只用作失效通知，变化后重读，卸载时注销。后台 `host.emit` 传短名，宿主自动加 `<工具 ID>:` 前缀；短名为 1–80 位 ASCII 字母、数字或连字符。不要把事件当作持久化队列。
5. `client.request` 通过 `run_tool_request` 进入当前工具后台，宿主检查调用窗口归属、当前实例和后台存活状态。**设置窗口不属于工具窗口**，应通过配置 API 保存，不能假设可直接调用该工具后台。未声明后台的工具也不能用 `request` 调用任意 Rust 命令。

### 8.2 生命周期、并发和恢复

| 事件 | 开发要求 |
| --- | --- |
| `start` / `stop` | 启动时读取持久化状态，恢复任务与监听；停止时清理所持资源。关键结果完成后及时落盘，不能依赖一定收到 `stop`。 |
| `request` | 按方法白名单分派，验证 `data`、对象 ID 和原始版本；返回 JSON 可序列化值。明确重复请求和未知方法行为。 |
| `clock` / `task` | 区分定期校验与休眠恢复、时钟变化。按当前时间重算，验证任务仍有效，处理错过的执行时间和重复触发。 |
| `files` / `fileChanged` | `watch()` 只监听工具目录本层，不递归监听子目录；外部文件使用 `watchFile`、`readWatchedFile`、`unwatchFile`。关注 `rescan`，允许事件合并或重复，避免自身写入触发无限回写。 |
| `window` | `host.openWindow/closeWindow` 提交操作，后续 `window` 事件携带请求 ID 和可选错误。用 ID 关联结果，成功后再确认业务状态。 |
| `connectionChanged` | 区分 `unknown`、`connected`、`disconnected`，忽略已释放连接的旧事件。 |

后台按序分派事件，可 `await` 宿主异步 I/O。不要在当前事件中等待下一条 `window` 或 `task` 事件完成，否则会阻塞分派。使用 `host.now()`、`localTimestamp`、`isWorkday` 协调本地时间，日历业务要覆盖跨日、时区和工作日调整。调度用稳定任务 ID；`schedule`、`schedulePeriodic` 使用毫秒时间，业务撤销时 `cancel`。任务需在重启后由持久化事实恢复。

当前 [后台实现](../src-tauri/src/background/mod.rs) 的邮箱容量为 64，脚本执行限制常量为 2 秒，请求响应限制为 10 秒；周期任务间隔为 100–86,400,000 毫秒，任务表最多 1024 个 ID。它们是实现限制，不是操作成功保证。长任务要拆分、限制并发，明确取消和进度；关窗后留在后台的任务要能在停用和退出时收尾。

<a id="rust"></a>
## 9. Rust 宿主开发规范

### 9.1 新增宿主能力的实施顺序

以“多个工具需要一种尚未支持的本机文件操作”为例，先检查 [tool_documents.rs](../src-tauri/src/filesystem/tool_documents.rs)、[目录服务](../src-tauri/src/filesystem/tool_directories.rs) 和现有 SDK。若现有接口足够，直接在工具内组合。确需新增服务时：

1. **定义契约**：列出调用者（工具窗口、设置窗口、后台）、输入输出、数据归属、数量和字节上限、并发、取消、超时、幂等性、失败后能否重试。给操作取能力名称，不取工具业务名称。
2. **实现服务**：放在 `src-tauri/src/filesystem/` 等对应模块，由 `mod.rs` 组织。核心函数接收明确的类型和受控资源，返回 `Result`；将 IPC 参数提取、生命周期校验和业务无关的实际操作分开。优先复用已有文件锁、原子写、路径检查和回滚实现。
3. **接入 WebView**：需要 UI 调用时增加薄 `#[tauri::command]`，从真实 `WebviewWindow`、`State` 等获取调用上下文。在 [lib.rs](../src-tauri/src/lib.rs) 的 `tauri::generate_handler!` 注册。检查 [capabilities](../src-tauri/capabilities/) 和生成权限，仅开放必要窗口与操作。命令注册不能代替调用方校验。
4. **提供 UI SDK**：在对应 `src/sdk/<能力>/` 或 `ui.ts` 提供类型化接口，通过 [invoke 适配](../src/services/tauri/invoke.ts) 调用；需要透传诊断上下文时同步处理 `diagnostic` 参数和追踪列表。补浏览器模拟或清晰的桌面限定提示。
5. **接入 QuickJS**：后台也需要时，在 [background/mod.rs](../src-tauri/src/background/mod.rs) 和按需的 [io.rs](../src-tauri/src/background/io.rs) 扩展宿主操作，在 `src/sdk/background/host.ts` 暴露类型。复用同一个 Rust 核心服务；阻塞 I/O 走异步完成通路。仅注册 Tauri 命令不会让 QuickJS 获得该 API。
6. **验证和交付**：增加 Rust 核心测试、调用边界测试、SDK 契约测试和真实窗口联调。若改变清单、配置、错误或数据格式，验证旧数据兼容并补文档。检查是否能移除临时适配和重复实现。

其他模块按职责落位：`registry/` 解析声明与身份；`windows/` 管理窗口、实例和关闭；`runtime/` 管理应用生命周期；`config/` 管理配置和快捷键；`background/` 管理 QuickJS 与调度；`database/mysql/` 管理连接、TLS 与 SQL；`system/` 提供时间和节假日能力；`logging/` 处理日志与诊断。`lib.rs` 负责组装和注册，避免堆积工具逻辑。

### 9.2 原生边界与资源管理

- Rust 类型用 PascalCase，函数和字段用 snake_case。新 IPC 结构体建议显式 `#[serde(rename_all = "camelCase")]`；既有磁盘字段与协议保留原约定，不能只改一端。明确可空、缺失、时间单位和整数范围，超出 JS 安全整数的值使用双方约定的无损表示。
- 对来自界面、后台、外部文件和数据库的数据重新验证。按能力检查窗口归属、工具是否启用、实例有效性和资源所有者。路径校验不能只做字符串前缀判断。不要为单个工具暴露任意路径写入、任意命令执行或绕开资源归属的接口。
- 不在 UI 线程或异步执行器上直接执行长时间阻塞操作。复用已有异步或阻塞任务封装；缩小锁范围，避免持锁跨 `.await`、窗口回调和长 I/O。使用有界队列、超时和取消；资源按窗口实例或后台会话清理，重复关闭可安全处理。
- 可恢复错误用 `Result` 和上下文返回，禁止对用户输入、文件、网络结果直接 `unwrap()` 或 `expect()`。服务错误优先复用 [ServiceError](../src-tauri/src/service_error.rs) 与 [ToolServiceError](../src/sdk/errors.ts)。部分旧接口仍返回普通错误，界面保留通用异常处理。

| 错误码 | 调用方行为 |
| --- | --- |
| `invalidInput` | 指明需要修正的参数，保留用户输入。 |
| `conflict` | 重新获取当前快照，比较差异，禁止无条件覆盖。 |
| `busy` | 阻止重复提交；必要时对幂等操作有限退避。 |
| `stopped` | 停止使用过期实例或后台，重新建立有效上下文。 |
| `timeout` / `outcomeUnknown` | 确认外部副作用是否已发生。未知结果不能直接当作失败重试。 |
| `operationFailed` | 返回可操作提示，记录脱敏诊断，保留恢复入口。 |

当前 Rust 构造器只为 `busy`、`timeout` 设置 `retryable: true`。该提示仍须结合操作幂等性判断。使用 [诊断 SDK](../src/sdk/diagnostics.ts) 和宿主日志记录操作、耗时、数量、错误码和追踪关系。禁止记录密码、私钥、文档正文、完整 SQL、完整 IPC 参数和返回值。诊断失败不得中断业务保存。

<a id="verification"></a>
## 10. 测试、验收与交付

### 自动检查

```powershell
node scripts/build-builtin-tools.mjs --check
pnpm typecheck
pnpm lint
pnpm build
pnpm rust:check
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib -j 2
cargo test --locked --manifest-path src-tauri/Cargo.toml --example verify_release -j 2
git diff --check
git diff --cached --check
```

按改动范围运行检查。新增工具即使没写 Rust 也要跑 Cargo 构建检查，覆盖嵌入资源和权限生成。格式检查可用 `pnpm format:check`、`pnpm rust:fmt:check`，避免顺手重排无关文件。`--check` 不启动窗口或执行后台业务；`pnpm build` 也不生成原生安装包。

- 工具模型覆盖正常、空值、边界、非法数据、旧版本和重复操作。Rust 测试覆盖拒绝路径、并发、停止、超时、回滚和资源释放。
- `scripts/` 根目录仅存放运行、编译、资源生成、打包和发布所需的脚本及其依赖。所有测试脚本（包括可复用的 Node 回归测试）、模拟数据和截图放在 Git 忽略的 `scripts/local/`。从仓库根目录按需运行 `node --test scripts/local/<名称>.test.mjs`。构建、发布和 CI 禁止依赖该目录。不得使用真实用户凭据和业务数据作为样例。

### 新增工具合并前清单

- [ ] 身份、别名、顺序、键位、图标、窗口声明通过校验；新安装和保留用户排序的升级环境都能发现工具。
- [ ] 工具只依赖公共 SDK 和组件；工具专用逻辑、样式、格式及迁移留在本工具。新增 Rust 能力有明确的复用理由和调用边界。
- [ ] 启动器单键、设置入口、全局和窗口快捷键按声明工作；冲突、输入法、编辑焦点、Tab、Esc 和焦点恢复已验证。
- [ ] 检查最小窗口、长文本、空列表、滚动、弹层、奇偶尺寸、不同 DPI、浅色与深色。对比 DOM 坐标与实际像素。
- [ ] 验证首次打开、重复打开、窗口复用、旧实例响应、关闭返回、停用、退出和重启。没有悬挂的就绪条件、订阅、Worker 或连接。
- [ ] 对有数据的工具验证首次创建、外部修改、冲突、损坏、只读、保存失败、迁移和备份恢复。写入结果不明时不会重复执行。
- [ ] 对有后台的工具验证关闭窗口后继续工作、休眠恢复、时钟变化、重复通知、后台停止和重新启用。对数据库工具使用独立测试库检查权限、断线、取消和会话释放。
- [ ] 检查浏览器降级和 Windows 原生行为，分别记录已验证与未验证范围。补充 `docs/<工具 ID>/README.md` 的使用、设置、数据位置、敏感信息、限制和恢复说明，并从 README 链接。

### 常见故障定位

| 现象 | 优先检查 |
| --- | --- |
| 前端可打开，桌面找不到工具 | 是否重建了宿主；目录名、清单 ID、`ui.tsx` 默认导出、图标和启用状态是否一致。 |
| 进程已运行，窗口不显示 | `ready` 与实际注册的守卫、标记是否匹配；检查加载异常、实例和窗口就绪诊断。 |
| `request` 被拒绝或超时 | 是否从所属桌面工具窗口发起；后台是否已声明、启动；是否在等待后续事件或执行耗时同步代码。 |
| 配置保存后回退 | 检查类别、revision、声明 ID、刷新顺序和当前业务根目录。 |
| 开发预览正常，打包后界面异常 | 检查资源路径、模块导入、动态类名、Portal、权限和后台外部依赖；用生产前端构建与桌面版分别复现。 |

发布前核对 [发布工作流](../.github/workflows/release.yml) 和 [README](../README.md) 的渠道、版本与签名说明。`pnpm package:exe` 生成开发版单文件，`pnpm release:build` 用于正式渠道安装包。推送 `juju_vx.y.z` 标签会触发正式发布流程，不作为普通开发验证步骤。
