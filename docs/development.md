# JuJu 开发指南

JuJu 是面向 Windows 的桌面工具集。一个 Tauri 应用管理多个 WebView2 窗口。每个窗口运行自己的 React 页面；需要在窗口关闭后继续工作的工具，可以另设 QuickJS 后台。内置工具随应用一起构建。

| 你要做的事 | 从这里开始 |
| --- | --- |
| 第一次运行项目 | [开发环境](#environment) → [运行架构](#architecture) |
| 新增工具或附属窗口 | [最小工具](#new-tool) → [窗口生命周期](#windows) |
| 增加设置、快捷键或文档读写 | [配置与快捷键](#config) → [数据与数据库](#data) |
| 实现定时任务、文件监听或原生能力 | [QuickJS 后台](#background) → [Rust 宿主](#rust) |
| 修改界面或公共组件 | [前端与设计系统](#frontend) |
| 排查启动慢、窗口未显示、数据冲突 | [排障](#diagnostics) → [验证与交付](#verification) |

<a id="environment"></a>
## 1. 开发环境

在 Windows 上安装 Git、Node.js、pnpm、Rust stable 的 MSVC 工具链、Visual Studio C++ 生成工具、Windows SDK 和 WebView2 Runtime。Node.js 可对齐 [Windows 发布工作流](../.github/workflows/release.yml) 的 22.x；pnpm 版本以 [package.json](../package.json) 的 `packageManager` 为准。Rust 最低版本见 [Cargo.toml](../src-tauri/Cargo.toml)。

从仓库根目录执行：

```powershell
pnpm install --frozen-lockfile
pnpm tauri:dev
```

`tauri:dev` 按 [Tauri 配置](../src-tauri/tauri.conf.json) 自动运行 `pnpm dev`。首次构建还会用 Node.js 生成 Rust 需要的工具资源，所以单独运行 Cargo 前也要先装前端依赖。

只调页面时，单独运行 `pnpm dev`，打开下列地址。Vite 固定使用 `127.0.0.1:1420`，端口被占用时先确认已有服务的归属。切换到 `tauri:dev` 前关闭自己启动的独立 Vite 服务。

| 页面 | 浏览器预览地址 |
| --- | --- |
| 启动器 | <http://127.0.0.1:1420/> |
| 性能与资源 | <http://127.0.0.1:1420/settings.html?window=settings&section=resources> |
| JSON 主窗口 | <http://127.0.0.1:1420/tool.html?builtin=json&view=main> |
| 设计系统工作台 | <http://127.0.0.1:1420/tool.html?builtin=design-system> |

浏览器预览沿用 `/?builtin=json`、`/?tool=json` 和 `/?window=settings` 等旧地址。部分读写由 [浏览器适配层](../src/services/browser/) 或工具自己的预览代码模拟。窗口复用、托盘、系统快捷键、真实文件、数据库和 QuickJS 必须在桌面端验收。

### 区分运行渠道与构建优化

| 项目 | 开发渠道 | 正式渠道 |
| --- | --- | --- |
| 标识 | `com.qlxsply.juju.dev`，标题带 `[DEV]` | `com.qlxsply.juju` |
| 应用目录 | 可执行文件旁的 `juju-dev/` | `%LOCALAPPDATA%\juju\` |
| 全局快捷键 | 默认关闭；向可执行文件传入 `--dev-global-shortcuts` 可启用 | 按配置注册 |
| 开机启动、自动更新 | 禁用 | 由用户设置控制 |

[渠道选择](../src-tauri/src/runtime/app_environment.rs) 取决于 Cargo 的 `production` feature。[正式配置](../src-tauri/tauri.release.conf.json) 启用它。`pnpm tauri:build` 默认在开发渠道生成优化过的可执行文件，适合验证内嵌前端和启动性能。比较测试结果时记录渠道、是否使用 Vite、WebView2 版本以及是否复用了用户数据目录。

<a id="architecture"></a>
## 2. 运行架构

### 三个页面入口

[Vite](../vite.config.ts) 一次构建三个 HTML 入口。它们通过 [mount.tsx](../src/mount.tsx) 安装 React 根节点、错误边界和主题，通过 [App.tsx](../src/app/App.tsx) 的窗口会话接入设置变更、Esc、关闭检查和就绪握手。

| 入口 | 加载内容 | 关键约束 |
| --- | --- | --- |
| [index.html](../index.html) → [main.tsx](../src/main.tsx) | 启动器、[工具摘要](../src/tools/metadata.ts)、[排序与图标](../src/tools/catalog.tsx) | 主界面常驻。新增工具时不要在启动器静态导入工具页面、编辑器或设置模块。 |
| [settings.html](../settings.html) → [settings.tsx](../src/settings.tsx) | 时间上下文、[设置页](../src/components/shell/SettingsPage.tsx)、按需加载的工具设置 | 桌面端复用 `settings` 窗口，通过导航事件切换分区。 |
| [tool.html](../tool.html) → [tool.tsx](../src/tool.tsx) | 根据 `builtin` 和 `view` 找到清单，加载对应 `ui.tsx`，由 `WindowFrame` 提供外框 | 每个工具窗口独立挂载。工具模块加载与时间上下文初始化可并行。 |

### 从点击到显示

1. [启动器](../src/app/App.tsx) 解析工具 ID 或别名，检查启用状态，为正在打开的工具显示反馈并拦截重复请求。
2. [桌面服务](../src/services/desktop.ts) 发出 `open_registered_tool_window`。Rust 在 [management.rs](../src-tauri/src/windows/management.rs) 解析工具，交给 [tool_windows.rs](../src-tauri/src/windows/tool_windows.rs)。
3. 宿主按窗口标签串行处理请求，核对工具配置。已有实例就恢复、显示并按打开意图处理焦点；新实例先隐藏创建，等待前端就绪。其他工具有各自的窗口锁。
4. 前端挂载内容、注册生命周期监听器并满足清单的 `ready` 条件后，调用 `complete_window_ready`。宿主匹配实例，决定显示或保持预热。启动器发起的打开成功后隐藏主界面，失败时恢复并提示。

应用启动由 [lib.rs](../src-tauri/src/lib.rs) 组装。路径和配置初始化后建立托盘，提前发起启动器创建；仅托盘启动也会预建隐藏的主界面。宿主注册快捷键、启动需要常驻的后台和资源调度。节假日同步与自动更新检查安排在启动器初始化尝试结束后。

### 状态放在哪里

| 状态或工作 | 负责人 | 现有实现 |
| --- | --- | --- |
| 输入草稿、选区、对话框、当前视图 | 所属 React 窗口 | [JSON 页面](../src/tools/json/JsonToolWindow.tsx) |
| 工具规则、数据格式、迁移、业务冲突处理 | 工具目录中的 TypeScript | [ToTo 存储](../src/tools/toto/storage.ts)、[JSON 文档](../src/tools/json/documents.ts) |
| 与页面一起结束的计算 | 页面及其 Web Worker | [JSON 转换](../src/tools/json/transform.worker.ts) |
| 关窗后仍需执行的调度与业务写入 | 该工具的 QuickJS 后台 | [ToTo 后台](../src/tools/toto/background.ts) |
| 窗口实例、文件访问、配置提交、连接、系统事件 | Rust 宿主 | [windows](../src-tauri/src/windows/)、[config](../src-tauri/src/config/)、[runtime](../src-tauri/src/runtime/) |

每个 WebView 都有独立的模块变量、React Context 和 Zustand store。跨窗口共享的数据要指定一个写入方。其他窗口收到事件后重新读取权威数据；初始化、重新显示和漏收事件后也要能恢复。

<a id="new-tool"></a>
## 3. 新增内置工具

### 先运行一个最小示例

在 `src/tools/counter/` 下创建以下两个文件。示例只保存当前窗口内的计数，允许回收，重新创建后从零开始。为方便直接运行，示例借用仓库已有的工作台图标；实际交付前按[图标规范](icon-design.md)制作独立图标。

`manifest.json`：

```json
{
  "id": "counter",
  "title": "计数器",
  "defaultKey": "T",
  "order": 50,
  "icon": "../../assets/icons/design/64x64.png",
  "windows": {
    "main": {
      "title": "计数器",
      "width": 480,
      "height": 320,
      "returnToLauncher": true,
      "evictable": true
    }
  }
}
```

`ui.tsx`：

```tsx
import { useState } from "react";
import { JuButton } from "../../components/ju";

export default function Counter() {
    const [count, setCount] = useState(0);
    return (
        <main>
            <output aria-live="polite">当前计数：{count}</output>
            <JuButton onClick={() => setCount(value => value + 1)}>加一</JuButton>
            <JuButton variant="outline" onClick={() => setCount(0)}>清零</JuButton>
        </main>
    );
}
```

运行 `node scripts/build-builtin-tools.mjs --check` 和 `pnpm typecheck`。浏览器访问 `http://127.0.0.1:1420/tool.html?builtin=counter`，验证加一、清零；再从启动器用 `T` 打开。桌面端重新构建后，分别在性能模式和节能模式下关窗重开，检查实例复用和重新创建。若只做练习，完成后移除示例目录。

### 清单如何进入应用

`src/tools/` 的每个直接子目录都会被构建脚本当作工具。共享代码和临时样例放在其他位置。新增普通工具无需手改路由、Rust 枚举或 HTML 入口。

- **前端发现**：[metadata.ts](../src/tools/metadata.ts) 通过 `?launcher` 读取 Vite 提取的摘要；[builtins.ts](../src/tools/builtins.ts) 读取完整清单、配置声明和图标，使用 `import.meta.glob` 延迟加载工具和设置。工具 `ui.tsx` 默认导出组件，多视图按 `view` 分派，见 [ToTo 入口](../src/tools/toto/ui.tsx)。
- **构建校验**：[build-builtin-tools.mjs](../scripts/build-builtin-tools.mjs) 校验标识、入口、图标、配置、快捷键和后台依赖。`--check` 只验证；`pnpm build` 在 TypeScript 和 Vite 构建前执行该检查。
- **工具专属校验**：工具目录可提供 `validate-build.mjs` 并导出 `validateBuild(spec)`。构建和 `--check` 都会在 Node.js 中调用它。只读取工具声明，校验失败时抛出错误，见[密码本示例](../src/tools/vault/validate-build.mjs)。
- **宿主注册**：[build.rs](../src-tauri/build.rs) 调用同一脚本，在 Cargo `OUT_DIR` 中生成 `builtin_tools.rs`、`config_declarations.json`、`tool_capabilities.json` 和各后台包。构建时合并 [应用权限](../src-tauri/capabilities/)；运行时由 [builtin_tools.rs](../src-tauri/src/registry/builtin_tools.rs) 解析清单。生成文件无需提交。

| 要求 | 清单或文件 |
| --- | --- |
| 身份 | `id` 与目录同名，匹配 `^[a-z][a-z0-9-]{0,39}$`；所有 ID 和 `aliases` 全局唯一。别名用于解析入口，变更 ID 还要处理配置和数据目录迁移。 |
| 启动器 | `title` 非空；`order` 为唯一安全整数；`defaultKey` 为唯一的大写字母或数字。`icon` 使用正斜线相对路径，详见 [图标解析器](../scripts/tool-icon.mjs)。 |
| 窗口 | `windows.main` 必填。每个窗口有 `title` 和正数 `width`、`height`；最小尺寸不能超过初始尺寸。`decorations` 若填写只能为 `false`。 |
| 设置 | `settings: true` 需要默认导出的 `settings.tsx`。只需通用快捷键设置可用 `shortcutSettings: true`。普通配置按需添加 `config-declarations.json`。 |
| 后台 | `background` 指向工具目录内的 `.ts` 文件；有后台才可设置 `backgroundStart`。 |

完整字段及互斥约束见 [tool-manifest.mjs](../scripts/tool-manifest.mjs)。未知字段会导致校验失败。新增清单字段时同时核对校验器、TypeScript 类型、Rust 反序列化和实际消费者；只有启动器用到的字段才加入摘要。

<a id="windows"></a>
## 4. 窗口生命周期与资源管理

### 身份、参数和就绪

窗口标签表示要打开哪个窗口，`instance` 表示它的这一次创建。比如 `builtin:toto:history` 可多次显示；销毁再创建时标签相同，实例 ID 更新。[WindowOperations](../src-tauri/src/windows/window_operations.rs) 管理窗口锁、当前实例和载荷，[WindowReady](../src-tauri/src/windows/window_ready.rs) 管理就绪请求。

- 普通窗口标签为 `builtin:<工具 ID>:<视图>`。附属窗口声明 `keyed: true` 后，标签追加 `:<key>`，可按业务对象同时打开。键只允许 1–96 个 ASCII 字母、数字、`-` 或 `_`；主窗口不能启用 `keyed`。
- 在工具页面用 `toolClient(id).open(view, key, data)` 打开本工具的窗口。通过 `readWindowData(instance)` 读取载荷；复用时监听 `app:builtin-window-data-changed` 并核对实例。不要把敏感载荷拼进 URL。
- 需要关闭守卫的窗口声明 `ready: ["guard"]`。其他就绪条件在数据或订阅准备好后调用 `windowReadiness.mark(name)`，卸载时执行它返回的清理函数。参考[提醒窗口](../src/tools/toto/TotoReminderWindow.tsx)。遗漏条件会让窗口一直隐藏，最终触发就绪超时。
- 标题栏和窗口边缘由 [WindowFrame](../src/components/shell/WindowFrame.tsx) 提供，使用 `WindowActions` 放置工具操作。`resizable`、`capabilities`、`restoreDefaultSize` 会影响生成的权限；`maximizeOnFirstOpen` 必须引用已声明的布尔设置。

### 关闭、隐藏与销毁

普通关闭使用 [closeCurrentToolWindow](../src/sdk/windows/host.ts)。需要接管关闭请求的窗口声明 `handlesClose: true`，自行监听 `app:request-tool-window-close`，处理重复请求、取消和失败。关闭守卫通过 [toolCloseCoordinator.register](../src/sdk/windows/tool-close.ts) 注册，按顺序执行，任一返回 `false` 即停止。

| 原因 | 谁发起 | 守卫应如何响应 |
| --- | --- | --- |
| `window` | 用户关闭当前窗口 | 根据业务保存、确认或拒绝；失败时保留可恢复的输入。 |
| `disable` | 设置页停用工具 | 核对该工具各窗口的未保存内容和任务。允许后由宿主停止后台、调整快捷键和配置、销毁窗口。 |
| `exit` | 应用退出 | 宿主等待正在创建的窗口并阻止新创建。检查通过后停止后台；取消退出时恢复交互。 |
| `evict` | 宿主尝试挂起或自动回收 | 只检查当前状态。有草稿、进行中的任务或状态不明时返回 `false`。禁止弹窗、强制保存、取消任务或抢焦点。 |

宿主发起的检查匹配请求 ID、窗口标签和实例。`evict` 等待 1 秒，其他宿主检查等待 300 秒；超时不能视为同意。处理异步结果前再次核对实例，避免旧回调影响新窗口。实现见 [tool_close.rs](../src-tauri/src/windows/tool_close.rs)、[activation.rs](../src-tauri/src/runtime/activation.rs) 和 [shutdown.rs](../src-tauri/src/runtime/shutdown.rs)。

### 资源策略

启动器关闭后隐藏，托盘唤醒时恢复并聚焦。`temporary: true` 的窗口关闭后销毁。普通工具和设置窗口按模式决定关窗时隐藏或销毁；只有声明 `evictable: true` 的普通工具窗口才进入闲置池。临时窗口和按键区分实例的窗口不能加入该池。

| 模式 | 普通窗口关闭后 | 自动预热上限 |
| --- | --- | --- |
| 节能 `economy` | 销毁 | 关闭 |
| 均衡 `balanced` | 隐藏，闲置池优先保留两个窗口 | 1 个，受闲置池预算限制 |
| 性能 `performance` | 隐藏，内存紧张时才自动回收 | 2 个，已使用窗口没有固定数量上限 |

[性能与资源](../src/components/shell/ResourceSettings.tsx) 提供模式选择和空闲预热开关。节能模式隐藏开关。宿主按本机使用频率自动选择可预热工具；`cache/tool-usage.json` 只保存工具 ID 和计数。资源模式只写入 `resourceMode`，默认均衡。首次迁移会备份并移除 `releaseMemoryOnWindowClose`，只有缺少 `resourceMode` 时才用旧值推导模式：`true` 对应节能，`false` 对应性能。

主窗口同时声明 `evictable: true` 和 `prewarm: true` 才能预热。通过 [useWindowPhase](../src/sdk/windows/lifecycle.ts) 区分 `prewarmed`、`active`、`hidden`。预热期间可加载模块，禁止自动建档、连接业务数据库或执行用户操作；隐藏后停掉可选轮询，恢复时重新同步。WebView2 挂起由宿主管理，页面无需增加第四种状态。

[resources.rs](../src-tauri/src/windows/resources.rs) 每 5 秒尝试调度。关闭预热或降低上限时，超出预算的未激活窗口通过关闭检查后逐个释放。回收优先于挂起，先选尚未使用的预热窗口，再按隐藏时间从早到晚处理。均衡模式或内存偏紧时，隐藏满 60 秒可尝试挂起。被拒绝的窗口跳过下一轮检查，其他窗口仍可调度。资源充足且近期没有打开工具时，每轮最多预热一个窗口。

宿主通过 `emit_to` 定向发送隐藏和重开通知，页面只接收当前实例的状态更新。恢复挂起窗口时，宿主先确认 WebView2 已恢复，再显示窗口。验证页面状态是否保留时，用构建后的静态资源排除 Vite 开发客户端断线重载的影响，同时核对窗口实例、页面内存状态和宿主日志。

Windows 取可用物理内存与提交余量的较小值。保留量为物理内存的 5%，下限 512 MiB、上限 2 GiB；低于两倍保留量暂停预热，低于保留量触发压力回收。压力异常或未知会延后预热。这些参数用于限制预热竞争、避免频繁销毁重建；调整时对照实际设备日志和策略测试。

<a id="config"></a>
## 5. 配置与快捷键

普通配置写入数据根的 `config.json`，快捷键写入 `shortcuts.json`。两者按 `version`、`app`、`tools` 组织，分别有自己的修订号。应用声明在 [config-declarations.json](../src/app/config-declarations.json)，工具声明在各自目录。开发渠道可通过 `developmentDefault` 覆盖应用默认值。

### 添加一个设置

1. 在对应声明数组中加入一项，例如：

   ```json
   { "id": "showCount", "name": "显示计数", "kind": "config", "valueType": "boolean", "editable": true, "default": true }
   ```

2. 按 [声明类型](../src/sdk/config/types.ts) 和 [构建校验](../scripts/config-declarations.mjs) 限制取值。可用 `boolean`、`integer`、`string`、`stringArray`。整数可限定范围，字符串可指定候选值或格式。默认值从声明读取。
3. 工具设置页实现 [ToolSettingsProps](../src/sdk/config/settings.ts)，按 `refresh` 更新数据，通过 `reportError` 报错。需要提前读数据时，在 `settings-data.ts` 导出 `settingsCache`，参考 [JSON 设置](../src/tools/json/settings-data.ts)。
4. 应用级设置还要更新 [前端 AppSettings](../src/services/desktop.ts)、[Rust AppSettings](../src-tauri/src/config/settings.rs)、设置控件和实际生效逻辑。仅设置窗口可提交应用设置。

工具通过 `toolClient(id).readConfig("settings" | "shortcuts")` 获取 `{ values, revision }`，再调用 `updateConfig(file, revision, changes)` 只提交变化项。一次提交限一个文件；[saveToolConfig](../src/sdk/ui.ts) 会拒绝混合修改。遇到旧修订号先重新读取并处理冲突。

应用设置保存由 [commands.rs](../src-tauri/src/config/commands.rs) 协调配置、快捷键注册与系统副作用。区分写入失败、写入成功但部分窗口未同步、写入后重读失败。收到 `app:settings-changed` 后更新当前页面。启停工具走 `setToolEnabled`，避免绕开关闭检查和后台管理。

### 快捷键的三个作用域

| 作用域 | 来源 | 生效位置 |
| --- | --- | --- |
| `launcher` | 清单 `defaultKey` 派生 `launcherKey` | 启动器获得焦点时 |
| `global` | 应用快捷键；声明 `settings` 或 `shortcutSettings` 的工具派生 `globalShortcut` | 由 [Rust 快捷键服务](../src-tauri/src/config/shortcuts.rs) 向系统注册 |
| `window` | 工具 `shortcutSources` 中的默认值、名称、上下文及固定按键 | 工具页面按当前焦点和操作区域匹配 |

构建脚本还会派生 `toolEnabled`。这些公共项无需在工具配置里重复声明。工具内用 [shortcuts.ts](../src/sdk/config/shortcuts.ts) 规范化、查冲突和匹配按键。检查 `defaultPrevented`、输入法组合状态、重复按键和可编辑目标。编辑器自带键位也要纳入冲突检查，见 [JSON 清单](../src/tools/json/manifest.json)。

<a id="data"></a>
## 6. 数据目录、文件与数据库

### 确认数据归属

[AppPaths](../src-tauri/src/runtime/app_paths.rs) 决定应用目录，[DataRoot](../src-tauri/src/runtime/data_root.rs) 决定当前业务数据根。以下路径中的 `data/` 是默认位置；用户切换数据根后，只有它下面的业务数据改从目标目录读取。

```text
应用目录/
├── data-location.json              当前数据根指针
├── data-location.pending.json      待下次启动切换的指针
├── data/
│   ├── juju.json                   数据根标记
│   ├── config.json
│   ├── shortcuts.json
│   └── tools/<工具 ID>/            工具业务文件
├── runtime/tools/<工具 ID>/<根标识>/  按数据根隔离的运行状态
├── cache/
├── logs/
└── webview/
```

**切换数据根不会复制原目录。** 目标应为空目录或带有效 `juju.json` 的已有数据根。宿主拒绝重定向目录和当前根的子目录。启动时验证目标、初始化配置、更新当前指针，再清除待切换指针。中断后先核对两个指针和目标内容，避免重复迁移。迁移前退出应用并另存原目录；回退时重新选择原数据根。

### 读写与恢复

| 数据 | 接口 | 需要保护的边界 |
| --- | --- | --- |
| 配置 | [UnifiedConfig](../src-tauri/src/config/unified_config.rs) → [配置存储](../src-tauri/src/config/config_store.rs) | 启动时按声明协调旧值。损坏、移除字段等可能丢失信息的修改先备份；更高版本不能被旧程序覆盖。 |
| 工具文档 | 页面 `toolClient(id)`；后台 `host.read` / `host.write` | 路径相对工具目录。宿主校验归属和重定向；[文档服务](../src-tauri/src/filesystem/tool_documents.rs) 的单文档上限为 16 MiB。 |
| 外部文件 | `chooseImports`、`readFileDrop`、`chooseExternalFile` | 通过用户选择或拖放取得输入，按具体服务校验类型、大小和访问范围。 |
| 运行状态 | 后台 `readRuntime` / `writeRuntime` | 同一工具切换业务根后使用不同的运行目录。持久化前考虑重启、重复事件与过期记录。 |

文档读取返回 `{ text, revision }`。文件不存在时两者为 `null`，空文件的内容是空字符串。更新携带读取时的修订号，成功后保存新修订号。冲突时保留本地草稿，重新读取后再让用户决定。相关文件需要一起提交时参考 [MySQL 连接与证书保存](../src/tools/mysql/storage.ts) 的 `commitDocuments`。

工具专有的迁移和损坏处理放在工具目录。例：[ToTo 存储](../src/tools/toto/storage.ts) 管理进行中、已结束及按月归档的 CSV；[JSON 文档层](../src/tools/json/documents.ts) 管理文档身份、内容和版本。测试使用独立副本，至少覆盖旧格式、空文件、并发修改、写入失败和重试。

配置恢复前退出应用，保留当前文件，再从同目录对应的 `config.json.backup-*` 或 `shortcuts.json.backup-*` 恢复。配置备份只覆盖对应配置文件，工具业务文件需要独立备份。

### MySQL 会话

页面通过 [openMysqlSession](../src/sdk/database/mysql.ts) 传入连接参数和 `AbortSignal`，使用返回的 `query`、`execute`、`metadata` 和 `close`。连接属于窗口实例；任务结束在 `finally` 中关闭，取消时也要处理尚未完成的连接。后台连接使用自己的 [host](../src/sdk/background/host.ts) 接口。

查询值使用参数，元数据读取优先使用已定义的请求类型。保留 TLS 模式、证书校验和用户选定的连接边界。写入结果不明时先核实数据库状态。使用专门的测试库，日志、截图和样例中不得包含密码、私钥或真实业务数据。

<a id="background"></a>
## 7. QuickJS 后台

当工具需要在没有页面时继续提醒、监听文件或维持调度，才添加后台。仅在编辑器打开时使用的 CPU 密集计算优先交给 Web Worker。当前 ToTo 使用 QuickJS；JSON、MySQL 和设计系统工作台没有声明工具后台。

### 启动与请求

在工具清单中设置 `"background": "background.ts"`。`backgroundStart` 默认 `startup`，应用启动或重新启用工具时启动；`onDemand` 在工具页面首次发起后台请求时启动。需要准时提醒的服务应使用 `startup`。

以下是一个可配合前面计数器示例使用的 `background.ts`，用于核对请求链路：

```ts
import { defineBackground, host } from "../../sdk/background/host";

defineBackground(event => {
    if (event.type !== "request") return;
    if (event.method === "now") return host.now().local;
    throw new Error("不支持的请求");
});
```

在该工具页面导入 `toolClient`，在异步事件处理函数中调用 `await toolClient("counter").request<string>("now")`。重新构建桌面应用后验证。`request<T>` 的泛型只描述调用方预期，跨边界传入的数据仍需校验。

1. [UI SDK](../src/sdk/ui.ts) 发送工具 ID、方法、载荷和窗口实例。Rust 的 `run_tool_request` 检查调用窗口与工具归属，按需启动对应会话。
2. [后台宿主](../src-tauri/src/background/mod.rs) 将请求交给工具的 QuickJS 环境。[defineBackground](../src/sdk/background/host.ts) 分派事件，后台通过 `host` 访问受控能力。
3. 异步 I/O 由 [io.rs](../src-tauri/src/background/io.rs) 等宿主模块执行，再按请求标识返回结果。窗口请求、后台会话和文件写入各有自己的完成时机。

### 事件与清理

- `start` / `stop`：恢复所需状态、注册调度、清理监听和连接。窗口关闭不等于后台停止；工具停用和应用退出会处理后台会话。
- `clock` / `task`：区分周期检查与休眠恢复、时钟变化。用稳定任务 ID 调度和取消，按当前业务状态判断任务是否仍有效。
- `files` / `fileChanged` / `connectionChanged`：把事件当作重新核对状态的信号，处理重复通知、重扫和断线。
- `window`：`host.openWindow` 和 `host.closeWindow` 使用请求 ID 关联完成事件。发出请求后等待结果，处理错误和过期回调。后台只能撤回临时窗口。

后台由 esbuild 打包成自包含的 ES2020 IIFE。不要导入 React、DOM、Tauri 前端 API、Node.js 内置模块或有未打包外部依赖的库。长耗时工作拆分并让出执行权；宿主限制 JS 执行和请求等待时间。超时后先核实副作用是否发生。完整示例见 [ToTo 后台](../src/tools/toto/background.ts) 和 [QuickJS 测试宿主](../src-tauri/src/background/tests.rs)。

<a id="frontend"></a>
## 8. 前端与设计系统

工具页面负责展示和交互，业务计算、持久化适配、异步任务分别放到明确的模块中。共享给 QuickJS 的模型不能依赖页面环境。组件卸载时移除事件监听、定时器和拖拽捕获，终止 Worker，释放编辑器资源。异步订阅若在卸载后才返回，也要立即取消。

### 组件与样式

- 优先使用 [Ju 公共组件](../src/components/ju/index.ts)。[ui](../src/components/ui/) 存放底层原语。只服务单个工具的界面留在该工具内；扩展公共组件时同步补充[设计系统工作台](../src/tools/design-system/)示例。
- 启动器、设置和工具使用 CSS Modules。全局基础、Ju 组件、日期控件和窗口框架使用普通 CSS。公共样式由 [styles.css](../src/styles.css) 汇总；Air Datepicker 样式由设置和工具入口加载。
- 页面间距优先 8 px，固定尺寸按 4 px 网格，允许 2 px 微调和 1 px 描边。悬停、选中、加载和焦点变化保持几何尺寸稳定。用户自行调整的窗口尺寸不强制吸附。
- 操作图标由 `JuActionIcon` 绘制，画布和含描边的图案外接矩形均为 16 × 16 px。纯图标操作使用带可访问名称的 `JuIconButton`。应用与工具品牌图标遵循[图标设计规范](icon-design.md)。

### 设计令牌

[tokens.css](../src/design-system/tokens.css) 定义尺寸、间距、行高和层级等令牌，[themes.css](../src/design-system/themes.css) 提供主题取值。使用语义颜色和公共控件尺寸。新增公共令牌时更新 [tokens.ts](../src/design-system/tokens.ts) 和工作台，检查浅色、深色及高 DPI。

### 浮层与堆叠顺序

下拉框、菜单和提示通过 [LayerPortal](../src/components/ui/layer-portal.tsx) 挂到所属页面或对话框的容器。先检查容器、裁剪和堆叠上下文，再调整层级。`z-index` 只能引用令牌，如 `--z-sticky-header`、`--z-dropdown`、`--z-tooltip`、`--z-dialog`。对话框里的菜单应在该对话框内定位和接收焦点。

### 键盘与取消

为控件提供标签和可预测的 Tab 顺序，弹层关闭后恢复触发控件焦点。可取消操作通过 [useOperation / registerOperation](../src/sdk/operation.ts) 注册并清理。[useEscapeManager](../src/hooks/useEscapeManager.ts) 先尊重输入法和已消费事件，再处理弹层、短暂交互、字段编辑、操作和任务。Esc 每次只退出一层；避免工具另装全局监听导致一次按键同时关闭弹窗和窗口。

<a id="rust"></a>
## 9. 扩展 Rust 宿主

新增能力前先查 [UI SDK](../src/sdk/ui.ts)、[窗口 SDK](../src/sdk/windows/host.ts)、[后台 SDK](../src/sdk/background/host.ts) 和 [数据库 SDK](../src/sdk/database/)。工具自身的数据模型、格式转换、规则和迁移放在工具内。确实需要系统权限、跨窗口仲裁或原生资源管理时，先说明复用场景和权限边界。

| 宿主目录 | 负责内容 |
| --- | --- |
| [registry](../src-tauri/src/registry/) | 清单、工具身份、合法窗口标签 |
| [windows](../src-tauri/src/windows/) | 创建与复用、握手、位置、关闭检查、资源调度 |
| [runtime](../src-tauri/src/runtime/) | 渠道、路径、托盘、启停、退出和更新 |
| [config](../src-tauri/src/config/) | 声明协调、修订号、设置事务和快捷键 |
| [filesystem](../src-tauri/src/filesystem/)、[database](../src-tauri/src/database/) | 工具目录、文件与外部输入、数据库会话和证书 |
| [protected](../src-tauri/src/protected/) | 受保护文档句柄、密钥、条件提交和敏感剪贴板。允许调用的工具、窗口和配置校验见[宿主注册](../src-tauri/src/registry/protected.rs)，文件格式由工具管理。 |
| [background](../src-tauri/src/background/)、[system](../src-tauri/src/system/) | QuickJS、异步 I/O、时钟、节假日 |
| [logging](../src-tauri/src/logging/) | 日志策略、追踪上下文和写入 |

新增命令时按以下顺序检查：

1. 定义输入、输出、错误、允许调用的窗口和资源所有者。用实际 `WebviewWindow`、注册表和当前实例核对身份，不能只相信前端传来的工具 ID、路径或会话号。
2. 实现在对应模块中；阻塞工作移出 UI 线程，避免持锁等待前端、网络或后台回调。明确取消、超时、重复调用和实例失效时的清理责任。
3. 在 [lib.rs](../src-tauri/src/lib.rs) 注册命令和共享状态。涉及 Tauri 核心或插件权限时，核对静态权限及构建脚本生成的窗口范围。
4. 经 [Tauri 调用适配器](../src/services/tauri/invoke.ts) 和 SDK 暴露给工具。需要后台调用时单独接入后台协议。说明浏览器预览支持范围。
5. 覆盖成功、越权、旧实例和失败清理。可恢复错误参照 [ServiceError](../src-tauri/src/service_error.rs) 与 [ToolServiceError](../src/sdk/errors.ts)，区分 `conflict`、`busy`、`stopped`、`timeout` 和 `outcomeUnknown`。

<a id="diagnostics"></a>
## 10. 从现象定位问题

先记录渠道、启动方式、工具 ID、视图、是否首次创建和复现操作。在应用目录 `logs/` 中按同一调用的 `traceId` 查找事件。前端追踪见 [diagnostics.ts](../src/sdk/diagnostics.ts)，宿主写入见 [writer.rs](../src-tauri/src/logging/writer.rs)。

| 现象 | 检查顺序 |
| --- | --- |
| 工具不在启动器里 | 先跑清单校验，再查工具启用状态、摘要、排序和当前桌面二进制是否重新构建。 |
| 点击后长时间显示“正在启动” | `window.prepare` 看排队和配置读取；`window.start` 区分原生创建、等待就绪和显示；`window.frontend` 检查页面入口和模块加载。若缺就绪事件，核对清单 `ready`、守卫及页面加载错误。 |
| 重新打开慢或内容过期 | 查看 `window.reuse`、实例是否变化、隐藏时是否停掉轮询、恢复后是否读取最新载荷。托盘单独看 `launcher.tray`。 |
| 窗口未被回收 | 确认属于闲置池、当前模式和压力满足条件，再查可见性、任务、关闭守卫及实例是否发生变化。 |
| 设置保存后其他窗口未更新 | 先查修订号和写入结果，再看 `unsyncedWindows`、`reloadError` 与设置变更订阅。 |
| 关窗后提醒中断 | 核对工具启用状态、后台启动策略、任务 ID、时钟恢复和后台错误。页面计时器无法承担关窗后的提醒。 |

宿主等待就绪与前端加载耗时有重叠，不要直接相加。大型工具要分别测量窗口可见和实际可编辑的时间。对比优化前后时固定构建、设备和样本条件，分开记录首次创建、预热命中、保留窗口复用和挂起恢复。

<a id="verification"></a>
## 11. 验证与交付

按改动选择检查。命令均从仓库根目录运行；表中的文件和测试名是可替换的具体示例。

| 变更 | 命令或操作 |
| --- | --- |
| 前端类型、页面逻辑 | `pnpm typecheck`；`pnpm exec eslint src/app/App.tsx src/tool.tsx`，将路径换为改动文件 |
| 清单、工具入口、配置声明、后台 | `node scripts/build-builtin-tools.mjs --check`；新增工具还要执行 `pnpm rust:check` |
| 前端构建与按需加载 | `pnpm build`，核对 `dist/` 的三个 HTML 及其资源；`pnpm preview` 预览构建结果 |
| Rust 模块 | `pnpm rust:check`；`cargo test --manifest-path src-tauri/Cargo.toml --lib windows::resources::` |
| 窗口守卫与配置恢复 | `cargo test --manifest-path src-tauri/Cargo.toml --lib -- windows::tool_close:: config::config_store::tests::failed_backup_leaves_original_untouched` |
| QuickJS 后台 | `cargo test --manifest-path src-tauri/Cargo.toml --lib background::tests::`，再在桌面端验证实际事件和退出 |
| 图标 | `pnpm icons:check`；更新原稿后用 `pnpm icons:generate` 并核对派生文件 |
| 桌面集成 | `pnpm tauri:dev` 验证交互，`pnpm tauri:build` 验证内嵌前端和优化构建 |

### 提交前按场景验收

- **新增工具**：清单和 Cargo 检查通过；启动器、默认键、直接预览、首次打开、重复打开、关闭、停用和重新启用都符合预期。覆盖主流程及一个失败或空状态。
- **窗口和资源**：快速重复打开同一工具；关闭后检查复用或销毁；预热不抢焦点、不创建业务数据；未保存内容和执行中任务能阻止回收。取消退出后窗口仍可操作。
- **界面**：检查最小尺寸、相邻奇偶尺寸、浅色与深色、100% / 125% / 150% 缩放。结合 DOM 坐标和截图核对裁切、行高、对齐、键盘操作及焦点恢复。公共组件同时验证工作台和实际页面。
- **数据和后台**：使用独立样本或测试库。验证旧格式、冲突、失败恢复、重复通知、重启和资源释放。说明哪些行为只做了浏览器模拟，哪些已在 Windows 原生环境验证。

本地验证脚本、样例、截图和临时数据放在 Git 忽略的 `scripts/local/`，不要让构建、打包或 CI 依赖它们。结束后关闭本次启动的服务，保留已有进程。

### 构建与发布边界

`pnpm build` 生成前端静态资源。`pnpm tauri:build` 生成未打包的桌面可执行文件。`pnpm release:check` 用于发布前检查；正式 Windows 安装包由 [发布脚本](../scripts/build-release.mjs) 和 [发布工作流](../.github/workflows/release.yml) 处理。推送匹配 `juju_v*` 的标签会触发工作流，涉及版本、签名、安装包校验和发布。日常验证不需要推送标签或使用签名私钥。
