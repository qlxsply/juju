const circle = "M10 0a10 10 0 1 1 0 20a10 10 0 1 1 0-20Z";
const folder = "M0 18V2Q0 0 2 0H7L10 4H18Q20 4 20 6V18Q20 20 18 20H2Q0 20 0 18Z";
const icon = (label: string, path: string) => ({ label, path });

export const actionIconDefinitions = {
    add: icon("新增", "M10 0V20M0 10H20"),
    refresh: icon("刷新", "M0 9C.5 4 4.5 0 10 0C14 0 17 2 20 6M20 0V6H14M20 11C19.5 16 15.5 20 10 20C6 20 3 18 0 14M0 20V14H6"),
    sliders: icon("调整", "M0 4H4M12 4H20M8 0a4 4 0 1 0 0 8a4 4 0 1 0 0-8ZM0 16H8M16 16H20M12 12a4 4 0 1 0 0 8a4 4 0 1 0 0-8Z"),
    settings: icon("设置", "M8 0H12L13 3L15 4L18 3L20 7L18 9V11L20 13L18 17L15 16L13 17L12 20H8L7 17L5 16L2 17L0 13L2 11V9L0 7L2 3L5 4L7 3ZM10 6.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7Z"),
    folder: icon("文件夹", folder),
    importFile: icon("导入文件", folder + "M5 12H15M11 8L15 12L11 16"),
    edit: icon("编辑", "M0 20L1 15L15 1Q16 0 17 0Q20 0 20 3Q20 4 19 5L5 19ZM12 4L16 8"),
    delete: icon("删除", "M0 4H20M6 4V2Q6 0 8 0H12Q14 0 14 2V4M2 4L3 18Q3 20 5 20H15Q17 20 17 18L18 4M8 8V16M12 8V16"),
    copy: icon("复制", "M4 14H2Q0 14 0 12V2Q0 0 2 0H12Q14 0 14 2V4M6 8Q6 6 8 6H18Q20 6 20 8V18Q20 20 18 20H8Q6 20 6 18Z"),
    save: icon("保存", "M0 2Q0 0 2 0H15L20 5V18Q20 20 18 20H2Q0 20 0 18ZM5 0V6H14V0M5 20V11H15V20"),
    more: icon("更多", circle + "M5.5 10h.1M10 10h.1M14.5 10h.1"),
    success: icon("成功", circle + "M5 10L9 14L15 7"),
    close: icon("关闭", "M0 0L20 20M0 20L20 0"),
    previous: icon("上一项", "M10 0L0 10L10 20M0 10H20"),
    next: icon("下一项", "M10 0L20 10L10 20M0 10H20"),
    previousYear: icon("上一年", "M10 0L0 10L10 20M20 0L10 10L20 20"),
    nextYear: icon("下一年", "M0 0L10 10L0 20M10 0L20 10L10 20"),
    swap: icon("交换", "M0 5H20L15 0M20 15H0L5 20"),
    drag: icon("拖动排序", "M0 0h0M10 0h0M20 0h0M0 10h0M10 10h0M20 10h0M0 20h0M10 20h0M20 20h0"),
    showPassword: icon("显示密码", "M0 10Q4 2 10 2T20 10Q16 18 10 18T0 10ZM10 0V2M10 18V20M10 6.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7Z"),
    hidePassword: icon("隐藏密码", "M0 0L20 20M3 6Q1 8 0 10Q5 20 14 17M6 3Q15 0 20 10L17 14M7 7Q5 15 13 13"),
    backup: icon("备份", "M0 4C0 0 5 0 10 0S20 0 20 4S15 8 10 8S0 8 0 4V16Q0 20 9 20M20 4V9M0 10Q1 14 9 14M16 20V12M12 16L16 12L20 16"),
    favorite: icon("收藏", "M10 0L13 7L20 8L15 13L16 20L10 17L4 20L5 13L0 8L7 7Z"),
};

export type ActionIconName = keyof typeof actionIconDefinitions;
