export type TokenCategory =
    | "颜色"
    | "圆角"
    | "边框"
    | "尺寸"
    | "间距"
    | "字体"
    | "阴影"
    | "动效"
    | "层级";

export interface DesignToken {
    category: TokenCategory;
    name: string;
    variable: string;
    sample: string;
}

export type ColorExample = "button" | "primary-text" | "danger-text" | "background" | "text" | "border" | "focus" | "overlay";

export const colorTokenDetails: Record<string, { usage: string; example: ColorExample; label: string }> = {
    "--primary": { usage: "主要操作按钮、选中状态", example: "button", label: "主要操作" },
    "--primary-hover": { usage: "主要操作按钮悬停", example: "button", label: "悬停状态" },
    "--primary-foreground": { usage: "主色按钮上的文字和图标", example: "primary-text", label: "主要操作" },
    "--background": { usage: "页面与窗口的基础背景", example: "background", label: "页面背景" },
    "--surface": { usage: "卡片、侧栏等内容表面", example: "background", label: "内容表面" },
    "--surface-hover": { usage: "表面元素的悬停背景", example: "background", label: "悬停表面" },
    "--foreground": { usage: "页面正文与主要文字", example: "text", label: "正文内容示例" },
    "--muted-foreground": { usage: "描述、说明等次要文字", example: "text", label: "辅助说明文字" },
    "--border": { usage: "输入框、卡片和分隔线的边框", example: "border", label: "输入框边框" },
    "--selection": { usage: "选中项与高亮区域的背景", example: "background", label: "已选中的项目" },
    "--primary-soft": { usage: "主色相关的柔和背景，如日期范围", example: "background", label: "日期范围" },
    "--focus-ring": { usage: "焦点线默认颜色，实色控件使用对比前景色", example: "focus", label: "焦点控件" },
    "--success": { usage: "成功状态文字、图标和标记", example: "text", label: "操作成功" },
    "--success-soft": { usage: "成功状态的柔和背景", example: "background", label: "操作成功" },
    "--warning": { usage: "警告状态文字和图标", example: "text", label: "请注意此提示" },
    "--destructive": { usage: "危险操作按钮和错误状态", example: "button", label: "危险操作" },
    "--destructive-soft": { usage: "错误或危险状态的柔和背景", example: "background", label: "错误提示" },
    "--destructive-foreground": { usage: "危险操作按钮上的文字和图标", example: "danger-text", label: "危险操作" },
    "--disabled-background": { usage: "禁用控件的背景", example: "background", label: "禁用控件" },
    "--disabled-foreground": { usage: "禁用控件的文字和图标", example: "text", label: "不可用的操作" },
    "--overlay": { usage: "对话框打开时的半透明遮罩", example: "overlay", label: "对话框遮罩" },
};

export const layoutTokenDetails: Record<string, { usage: string; example: string; label: string }> = {
    "--radius-none": { usage: "需要直角的形状或区域", example: "radius", label: "直角表面" },
    "--radius-sm": { usage: "小型元素与控件基础圆角", example: "radius", label: "小圆角" },
    "--radius-control": { usage: "按钮、输入框等常规控件", example: "radius", label: "控件圆角" },
    "--radius-md": { usage: "卡片与中等尺寸表面", example: "radius", label: "卡片表面" },
    "--radius-lg": { usage: "弹出层等大面积表面", example: "radius", label: "弹出层" },
    "--radius-pill": { usage: "胶囊形标签或按钮", example: "radius", label: "胶囊标签" },
    "--border-width-thin": { usage: "细分隔线与轻量边框", example: "border-width", label: "细线边框" },
    "--border-width": { usage: "控件、卡片的标准边框", example: "border-width", label: "标准边框" },
    "--border-width-strong": { usage: "需要强调的边线，如焦点轮廓", example: "border-width", label: "强调边框" },
    "--border-style-solid": { usage: "常规实线边框", example: "border-style", label: "实线边框" },
    "--border-style-dashed": { usage: "需要区分的虚线边框", example: "border-style", label: "虚线边框" },
    "--focus-outline": { usage: "焦点线向内绘制，偏移量为线宽的负值，避免被容器裁剪", example: "outline", label: "焦点控件" },
    "--control-height-sm": { usage: "紧凑表单控件的高度", example: "control", label: "紧凑输入框" },
    "--control-height": { usage: "标准表单控件的高度", example: "control", label: "标准输入框" },
    "--control-height-lg": { usage: "大型表单控件的高度", example: "control", label: "大型输入框" },
    "--button-height-sm": { usage: "紧凑按钮的高度", example: "button", label: "紧凑按钮" },
    "--button-height": { usage: "标准按钮的高度", example: "button", label: "标准按钮" },
    "--button-height-lg": { usage: "大型按钮的高度", example: "button", label: "大型按钮" },
    "--icon-button-size": { usage: "标准图标按钮的宽度和高度", example: "icon-button", label: "图标按钮" },
    "--icon-button-size-sm": { usage: "紧凑图标按钮的宽度和高度", example: "icon-button", label: "紧凑图标按钮" },
    "--icon-size-sm": { usage: "小图标的宽度和高度", example: "icon", label: "小图标" },
    "--icon-size": { usage: "标准图标的宽度和高度", example: "icon", label: "标准图标" },
    "--button-padding-inline": { usage: "按钮文字两侧的水平内边距", example: "padding", label: "水平内边距" },
    "--button-icon-gap": { usage: "按钮中图标与文字之间的间距", example: "gap", label: "图文间距" },
    "--space-1": { usage: "紧密排列元素之间的间距", example: "spacing", label: "4px 间距示例" },
    "--space-2": { usage: "小型控件或内容之间的间距", example: "spacing", label: "8px 间距示例" },
    "--space-3": { usage: "表单控件和常规内容之间的间距", example: "spacing", label: "12px 间距示例" },
    "--space-4": { usage: "相邻内容区块之间的间距", example: "spacing", label: "16px 间距示例" },
    "--space-6": { usage: "页面分组或较大内容区块的间距", example: "spacing", label: "24px 间距示例" },
    "--space-8": { usage: "页面较大区块之间的间距", example: "spacing", label: "32px 间距示例" },
    "--font-size-xs": { usage: "辅助说明和较小的标签", example: "font-size", label: "辅助文字 Aa 123" },
    "--font-size-sm": { usage: "次要内容和小号正文", example: "font-size", label: "小号正文 Aa 123" },
    "--font-size-md": { usage: "常规正文和表单内容", example: "font-size", label: "正文内容 Aa 123" },
    "--font-size-lg": { usage: "大号正文和强调内容", example: "font-size", label: "大号正文 Aa 123" },
    "--font-size-xl": { usage: "小标题和分组标题", example: "font-size", label: "小标题 Aa 123" },
    "--font-size-2xl": { usage: "页面主要标题", example: "font-size", label: "页面标题 Aa 123" },
    "--font-family": { usage: "应用的默认字体族", example: "font-family", label: "字体示例 JuJu 123" },
    "--font-weight-normal": { usage: "常规正文与说明文字", example: "font-weight", label: "常规字重 Aa 123" },
    "--font-weight-semibold": { usage: "标题与需要强调的文字", example: "font-weight", label: "强调字重 Aa 123" },
    "--line-height-tight": { usage: "紧凑标题与短文本的行高", example: "line-height", label: "紧凑行高" },
    "--line-height-normal": { usage: "常规正文的行高", example: "line-height", label: "标准行高" },
    "--line-height-relaxed": { usage: "较长说明内容的宽松行高", example: "line-height", label: "宽松行高" },
    "--shadow-popover": { usage: "浮层与弹出内容的阴影", example: "shadow", label: "弹出层" },
    "--shadow-dialog": { usage: "对话框的阴影", example: "shadow", label: "对话框" },
    "--shadow-menu": { usage: "菜单和下拉菜单的阴影", example: "shadow", label: "菜单" },
    "--duration-fast": { usage: "较快的状态切换，如按钮反馈", example: "motion", label: "快速过渡" },
    "--duration-normal": { usage: "常规界面状态变化，如弹出层过渡", example: "motion", label: "标准过渡" },
    "--ease-standard": { usage: "界面状态变化的标准缓动曲线", example: "motion", label: "标准缓动" },
    "--z-dropdown": { usage: "下拉菜单的堆叠层级", example: "layer", label: "下拉菜单" },
    "--z-popover": { usage: "浮层的堆叠层级，高于下拉菜单", example: "layer", label: "浮层" },
    "--z-dialog": { usage: "对话框的堆叠层级，高于浮层", example: "layer", label: "对话框" },
    "--z-toast": { usage: "通知的堆叠层级，高于对话框", example: "layer", label: "通知" },
};

export const designTokens: DesignToken[] = [
    { category: "颜色", name: "主色", variable: "--primary", sample: "color" },
    { category: "颜色", name: "主色悬停", variable: "--primary-hover", sample: "color" },
    { category: "颜色", name: "主色文字", variable: "--primary-foreground", sample: "color" },
    { category: "颜色", name: "背景", variable: "--background", sample: "color" },
    { category: "颜色", name: "表面", variable: "--surface", sample: "color" },
    { category: "颜色", name: "表面悬停", variable: "--surface-hover", sample: "color" },
    { category: "颜色", name: "正文", variable: "--foreground", sample: "color" },
    { category: "颜色", name: "次要文字", variable: "--muted-foreground", sample: "color" },
    { category: "颜色", name: "边框", variable: "--border", sample: "color" },
    { category: "颜色", name: "选中背景", variable: "--selection", sample: "color" },
    { category: "颜色", name: "主色柔和底色", variable: "--primary-soft", sample: "color" },
    { category: "颜色", name: "焦点", variable: "--focus-ring", sample: "color" },
    { category: "颜色", name: "成功", variable: "--success", sample: "color" },
    { category: "颜色", name: "成功底色", variable: "--success-soft", sample: "color" },
    { category: "颜色", name: "警告", variable: "--warning", sample: "color" },
    { category: "颜色", name: "危险", variable: "--destructive", sample: "color" },
    { category: "颜色", name: "危险底色", variable: "--destructive-soft", sample: "color" },
    { category: "颜色", name: "危险文字", variable: "--destructive-foreground", sample: "color" },
    { category: "颜色", name: "禁用背景", variable: "--disabled-background", sample: "color" },
    { category: "颜色", name: "禁用文字", variable: "--disabled-foreground", sample: "color" },
    { category: "颜色", name: "遮罩", variable: "--overlay", sample: "color" },

    { category: "圆角", name: "无圆角", variable: "--radius-none", sample: "shape" },
    { category: "圆角", name: "小圆角", variable: "--radius-sm", sample: "shape" },
    { category: "圆角", name: "控件圆角", variable: "--radius-control", sample: "shape" },
    { category: "圆角", name: "中圆角", variable: "--radius-md", sample: "shape" },
    { category: "圆角", name: "大圆角", variable: "--radius-lg", sample: "shape" },
    { category: "圆角", name: "胶囊圆角", variable: "--radius-pill", sample: "shape" },

    { category: "边框", name: "细线", variable: "--border-width-thin", sample: "border-width" },
    { category: "边框", name: "标准线", variable: "--border-width", sample: "border-width" },
    { category: "边框", name: "强调线", variable: "--border-width-strong", sample: "border-width" },
    { category: "边框", name: "实线", variable: "--border-style-solid", sample: "border-style" },
    { category: "边框", name: "虚线", variable: "--border-style-dashed", sample: "border-style" },
    { category: "边框", name: "焦点线", variable: "--focus-outline", sample: "outline" },

    { category: "尺寸", name: "紧凑控件", variable: "--control-height-sm", sample: "size" },
    { category: "尺寸", name: "标准控件", variable: "--control-height", sample: "size" },
    { category: "尺寸", name: "大型控件", variable: "--control-height-lg", sample: "size" },
    { category: "尺寸", name: "紧凑按钮", variable: "--button-height-sm", sample: "size" },
    { category: "尺寸", name: "标准按钮", variable: "--button-height", sample: "size" },
    { category: "尺寸", name: "大型按钮", variable: "--button-height-lg", sample: "size" },
    { category: "尺寸", name: "图标按钮", variable: "--icon-button-size", sample: "size" },
    { category: "尺寸", name: "紧凑图标按钮", variable: "--icon-button-size-sm", sample: "size" },
    { category: "尺寸", name: "小图标", variable: "--icon-size-sm", sample: "size" },
    { category: "尺寸", name: "标准图标", variable: "--icon-size", sample: "size" },
    { category: "尺寸", name: "按钮内边距", variable: "--button-padding-inline", sample: "space" },
    { category: "尺寸", name: "按钮图文间距", variable: "--button-icon-gap", sample: "space" },

    { category: "间距", name: "间距 1", variable: "--space-1", sample: "space" },
    { category: "间距", name: "间距 2", variable: "--space-2", sample: "space" },
    { category: "间距", name: "间距 3", variable: "--space-3", sample: "space" },
    { category: "间距", name: "间距 4", variable: "--space-4", sample: "space" },
    { category: "间距", name: "间距 6", variable: "--space-6", sample: "space" },
    { category: "间距", name: "间距 8", variable: "--space-8", sample: "space" },

    { category: "字体", name: "辅助文字", variable: "--font-size-xs", sample: "type" },
    { category: "字体", name: "小号正文", variable: "--font-size-sm", sample: "type" },
    { category: "字体", name: "正文", variable: "--font-size-md", sample: "type" },
    { category: "字体", name: "大号正文", variable: "--font-size-lg", sample: "type" },
    { category: "字体", name: "小标题", variable: "--font-size-xl", sample: "type" },
    { category: "字体", name: "页面标题", variable: "--font-size-2xl", sample: "type" },
    { category: "字体", name: "字体族", variable: "--font-family", sample: "family" },
    { category: "字体", name: "常规字重", variable: "--font-weight-normal", sample: "weight" },
    { category: "字体", name: "强调字重", variable: "--font-weight-semibold", sample: "weight" },
    { category: "字体", name: "紧凑行高", variable: "--line-height-tight", sample: "line-height" },
    { category: "字体", name: "标准行高", variable: "--line-height-normal", sample: "line-height" },
    { category: "字体", name: "宽松行高", variable: "--line-height-relaxed", sample: "line-height" },

    { category: "阴影", name: "弹出层", variable: "--shadow-popover", sample: "shadow" },
    { category: "阴影", name: "对话框", variable: "--shadow-dialog", sample: "shadow" },
    { category: "阴影", name: "菜单", variable: "--shadow-menu", sample: "shadow" },

    { category: "动效", name: "快速过渡", variable: "--duration-fast", sample: "motion-duration" },
    { category: "动效", name: "标准过渡", variable: "--duration-normal", sample: "motion-duration" },
    { category: "动效", name: "标准缓动", variable: "--ease-standard", sample: "motion-ease" },

    { category: "层级", name: "下拉菜单", variable: "--z-dropdown", sample: "layer" },
    { category: "层级", name: "浮层", variable: "--z-popover", sample: "layer" },
    { category: "层级", name: "对话框", variable: "--z-dialog", sample: "layer" },
    { category: "层级", name: "通知", variable: "--z-toast", sample: "layer" },
];

export const tokenCategories: TokenCategory[] = [
    "颜色",
    "圆角",
    "边框",
    "尺寸",
    "间距",
    "字体",
    "阴影",
    "动效",
    "层级",
];
