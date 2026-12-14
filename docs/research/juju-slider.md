# JuSlider：滑块焦点、只读与禁用的开源先例

**建议：可编辑时只设一个 Tab 停靠点，焦点环画在滑块圆点（thumb）上。** 对 JuJu 当前的尺寸调节用例，只读时显示标签、当前值和静态轨道，无需额外 Tab 停靠；禁用时保留滑块形态但不接受焦点和输入。如果将来业务需要把只读值保留为可聚焦的滑块，可借鉴 [Zag 的只读行为][zag]，并补齐 [WAI-ARIA 的只读语义][readonly]。

## 库中的实际行为

| 实现 | 焦点与禁用 | 只读 |
| --- | --- | --- |
| [Radix Primitives 1.6.4][radix] | 可见的 `span` 滑块本身带 `role="slider"`、`aria-value*` 和 `tabIndex=0`。禁用时省略该 `tabIndex`，根节点设置 `aria-disabled`，拖动和键盘的改值路径被阻止。 | 该版本没有 `readOnly` 行为；固定受控 `value` 只固定显示值，不会关闭用户交互处理。 |
| [React Aria Components 1.23.0][rac] + [React Aria 3.54.0][ra] | 每个可见滑块内有一个视觉隐藏的 `input type="range"`，它才是实际焦点；外层滑块根据 `data-focus-visible` 显示焦点环。启用时输入框为 `tabIndex=0`，滑块类型还显式排除了 `excludeFromTabOrder`。整组或单个滑块设 `isDisabled` 后，输入框为原生 `disabled`，该滑块的改值交互关闭。 | Slider 的公开 API 无 `isReadOnly`；[React Stately][rs] 的 `setThumbEditable` 虽然会拦截状态更新，但标准滑块钩子用 `!isDisabled` 注册这个状态，没有把它接成独立的只读选项。 |
| [MUI 9.6.0][mui] | 同样将视觉隐藏的 `input type="range"` 放在滑块内。`tabIndex` 默认不指定，沿用输入框的 Tab 行为；禁用时对该输入框设置 `disabled`，拒绝开始指针交互，并清理组件内已有的焦点。 | 该版本的 Slider 公共属性和交互实现均无独立的 `readOnly` 行为。 |
| [Zag 1.49.2][zag] | 可见滑块带 `role="slider"`；只有禁用才省略 `tabIndex=0`，同时在滑块上设置 `aria-disabled`。 | 有独立的 `readOnly`：仍可用 Tab 到达滑块，但按键、按下滑块和点击轨道都不会启动改值。该版本没给滑块输出 `aria-readonly`，且只读时跳过用于更新 `data-focus` 的焦点处理，因此适合借鉴其行为划分，焦点环和无障碍语义需另行落实。 |

## 对 JuSlider 的实现建议

- **焦点与端点：** 首版可以保留原生范围输入，只定制轨道、已填充区和圆点。焦点环用 JuJu 的 `--focus-ring`，仅在键盘焦点可见时绘制；轨道填充与圆点行程对齐，最小值为空、最大值填满可见轨道。单位值（如 `1400 像素`）可通过 `aria-valuetext` 表达。[APG Slider][apg]、[React Aria 源码][rac]
- **原生输入的状态：** [HTML 的 Range 状态][html-range]不适用 `readonly`。在 Chromium 实测，带 `readonly` 的范围输入仍可用 `End` 从 50 改到 100；加 `disabled` 后不能聚焦，`FormData` 也不包含该字段。只读展示应让当前值作为普通文本可读，静态轨道作为装饰；需要随表单提交只读值时，可另用隐藏字段。
- **可聚焦只读的替代方案：** 使用自定义 `role="slider"` 时，把可访问名称、`aria-valuemin`、`aria-valuemax`、`aria-valuenow` 和适用的 `aria-valuetext` 放在实际获得焦点的元素上。只读用 `aria-readonly="true"`，禁用用 `aria-disabled="true"`；两者都需要在交互层阻止改值。[WAI-ARIA Slider][slider-role]、[只读语义][readonly]、[Radix 源码][radix]
- **交互路径：** 可编辑时，方向键每次调整一个步长，`Home` / `End` 跳到端点；`PageUp` / `PageDown` 的较大步长是可选项。可以借鉴 Radix，让拖动和键盘共用步长对齐、范围夹取及值更新逻辑。只读或禁用时，在轨道点击、拖动和键盘的改值路径上都应生效，不发出用户改值或提交回调。若支持拖动中途切换状态，还应终止已开始的拖动：所查 Zag 版本只在切换为禁用时主动发送取消事件。[APG Slider][apg]、[Radix 源码][radix]、[Zag 源码][zag]

## 来源

库行为按发布版本的源码及类型声明核对。下列发布包通过 npm 镜像下载，内容为各项目发布的原始产物；React Aria 的 TypeScript 源码可从包内的 source map 查看。

- [Radix Primitives `@radix-ui/react-slider@1.6.4`][radix]：`package/src/slider.tsx`。
- [React Aria Components `1.23.0`][rac]：`package/dist/private/Slider.mjs.map`；[React Aria `3.54.0`][ra]：`package/dist/private/slider/useSlider{,Thumb}.mjs.map`；[React Stately `3.52.0`][rs]：`package/dist/private/slider/useSliderState.mjs.map`；[`@react-types/shared@3.37.1`][ra-types]：`package/src/inputs.d.ts`。
- [MUI `@mui/material@9.6.0`][mui]：`package/Slider/Slider.mjs`、`useSlider.mjs` 和 `Slider.d.ts`。
- [Zag `@zag-js/slider@1.49.2`][zag]：`package/dist/slider.connect.mjs`、`slider.machine.mjs` 和 `slider.types.d.ts`。

[radix]: https://registry.npmmirror.com/@radix-ui/react-slider/-/react-slider-1.6.4.tgz
[rac]: https://registry.npmmirror.com/react-aria-components/-/react-aria-components-1.23.0.tgz
[ra]: https://registry.npmmirror.com/react-aria/-/react-aria-3.54.0.tgz
[rs]: https://registry.npmmirror.com/react-stately/-/react-stately-3.52.0.tgz
[ra-types]: https://registry.npmmirror.com/@react-types/shared/-/shared-3.37.1.tgz
[mui]: https://registry.npmmirror.com/@mui/material/-/material-9.6.0.tgz
[zag]: https://registry.npmmirror.com/@zag-js/slider/-/slider-1.49.2.tgz
[apg]: https://www.w3.org/WAI/ARIA/apg/patterns/slider/
[slider-role]: https://www.w3.org/TR/wai-aria-1.2/#slider
[readonly]: https://www.w3.org/TR/wai-aria-1.2/#aria-readonly
[html-range]: https://html.spec.whatwg.org/multipage/input.html#range-state-(type=range)
