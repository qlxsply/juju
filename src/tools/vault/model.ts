import rules from "./protected-document.json";
import type {
  Content,
  Field,
  Row,
  Policy,
} from "../../sdk/protected-documents";
export type Preferences = Policy & { ttl: number };
export const defaults: Preferences = {
  ttl: 20,
  lockOnBlur: false,
  lockOnMinimize: false,
};
export function policyOf({ lockOnBlur, lockOnMinimize }: Preferences): Policy {
  return { lockOnBlur, lockOnMinimize };
}
export function message(e: unknown) {
  return e instanceof Error ? e.message : "操作失败。";
}
export const statuses = ["正常", "备用", "停用", "已注销", "已过期", "待更新"];
export const kinds = [
  "单行",
  "多行",
  "密码",
  "数字字符串",
  "手机",
  "邮箱",
  "网址",
  "主机",
  "端口",
  "日期",
  "日期时间",
  "单选",
  "多选",
  "布尔",
  "密钥文本",
];
export const identities = [
  "登录账号",
  "用户名",
  "手机",
  "邮箱",
  "昵称",
  "姓名",
  "工号",
  "用户编号",
  "卡号",
  "证件号",
  "自定义",
];
export const templates: Record<string, string[]> = {
  "网站 / 论坛 / 电商 / 社交": [
    "登录账号",
    "登录密码",
    "昵称",
    "邮箱",
    "手机",
    "用户编号",
    "第三方授权",
    "安全问题",
    "安全答案",
    "恢复码",
  ],
  软件授权: [
    "登录账号",
    "登录密码",
    "版本",
    "授权邮箱",
    "许可证",
    "序列号",
    "激活码",
    "授权设备",
    "起始日期",
    "有效期",
  ],
  APP: [
    "登录账号",
    "登录密码",
    "平台",
    "用户编号",
    "绑定方式",
    "支付密码",
    "授权来源",
  ],
  邮箱: [
    "邮箱",
    "登录密码",
    "授权码",
    "SMTP 地址",
    "SMTP 端口",
    "IMAP 地址",
    "IMAP 端口",
    "POP3 地址",
    "POP3 端口",
    "恢复邮箱",
    "手机",
  ],
  "银行卡 / 金融 / 支付": [
    "银行",
    "卡类型",
    "姓名",
    "卡号",
    "开户行",
    "手机",
    "网银账号",
    "网银密码",
    "手机银行账号",
    "手机银行密码",
    "查询密码",
    "交易密码",
    "有效期",
  ],
  "服务器 / 操作系统": [
    "登录账号",
    "登录密码",
    "服务商",
    "系统",
    "内网地址",
    "外网地址",
    "协议",
    "私钥",
    "口令",
    "提权密码",
    "跳板机",
  ],
  数据库: [
    "登录账号",
    "登录密码",
    "类型",
    "实例",
    "库名",
    "Schema",
    "角色",
    "权限",
    "TLS",
    "连接字符串",
  ],
  "路由器 / Wi-Fi / NAS": [
    "登录账号",
    "登录密码",
    "SSID",
    "无线密码",
    "宽带账号",
    "宽带密码",
    "设备序列号",
  ],
  "云服务 / API": [
    "应用",
    "App ID",
    "业务密钥",
    "API Key",
    "Access Key",
    "Token",
    "Client Secret",
    "回调地址",
    "权限",
    "有效期",
  ],
  "企业系统 / VPN / 代理": [
    "工号",
    "登录密码",
    "组织",
    "域",
    "网关",
    "协议",
    "证书",
  ],
  证书及密钥: ["证书", "私钥", "口令", "颁发单位", "有效期"],
  "身份证件 / 会员卡": ["姓名", "证件号", "卡号", "签发单位", "有效期", "PIN"],
  "安全问题 / 加密笔记": ["安全问题", "安全答案", "恢复码", "正文"],
  自定义: [],
};
export const options = (values: string[]) =>
  values.map((value) => ({ label: value, value }));
export function makeField(label: string): Field {
  const reauth =
    rules.highRisk.includes(label) || /Key|Secret|连接字符串/.test(label);
  const hidden =
    reauth || rules.secret.includes(label) || /密码|许可证|激活码/.test(label);
  const kind = /私钥|证书|恢复码/.test(label)
    ? "密钥文本"
    : hidden
      ? "密码"
      : /网址|入口/.test(label)
        ? "网址"
        : /日期|有效期/.test(label)
          ? "日期"
          : /备注|正文|说明/.test(label)
            ? "多行"
            : /端口/.test(label)
              ? "端口"
              : kinds.includes(label)
                ? label
                : "单行";
  return {
    id: crypto.randomUUID(),
    label,
    role: label,
    kind,
    hidden,
    reauth,
    searchable: !hidden,
    value: "",
    reference: null,
    defaultLogin: false,
    defaultPassword: label === "登录密码",
  };
}
export function applyTemplate(row: Row, template: string) {
  const fields = [...row.fields];
  for (const name of [...templates[template], "备注"]) {
    if (fields.some((f) => f.role === name)) continue;
    const f = makeField(name);
    if (f.defaultPassword && fields.some((v) => v.defaultPassword))
      f.defaultPassword = false;
    fields.push(f);
  }
  if (!fields.some((f) => f.role === "登录方式")) {
    const methods = makeField("登录方式");
    methods.kind = "多选";
    methods.choices = [
      "密码",
      "第三方授权",
      "SSO",
      "扫码",
      "证书",
      "密钥",
      "无密码",
    ];
    const preferred = makeField("默认登录方式");
    preferred.kind = "单选";
    preferred.choices = methods.choices;
    fields.push(methods, preferred);
  }
  const logins = fields.filter((f) => identities.includes(f.role));
  if (logins.length === 1 && !fields.some((f) => f.defaultLogin))
    logins[0] = { ...logins[0], defaultLogin: true };
  return {
    ...row,
    template,
    fields: fields.map((f) =>
      logins.length === 1 && logins[0].id === f.id ? logins[0] : f,
    ),
  };
}
export function newRow(kind: string, parent: string | null = null): Row {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    parent,
    title: "",
    kind,
    created: now,
    updated: now,
    template: "",
    props: {
      status: "正常",
      primary: false,
      pinned: false,
      favorite: false,
      tags: "",
      passwordUpdated: "",
    },
    fields:
      kind === "service"
        ? ["环境", "网址", "登录入口", "主机", "端口", "说明"].map(makeField)
        : [],
  };
}
export function duplicate(data: Content, source: Row) {
  const rows = [source];
  for (const row of rows)
    rows.push(...data.nodes.filter((n) => n.parent === row.id));
  const ids = new Map(
    rows
      .flatMap((n) => [n.id, ...n.fields.map((f) => f.id)])
      .map((id) => [id, crypto.randomUUID()]),
  );
  const copied = rows.map((n) => ({
    ...n,
    id: ids.get(n.id)!,
    parent: n.parent ? (ids.get(n.parent) ?? n.parent) : null,
    title: n === source ? `${n.title} 副本` : n.title,
    props: { ...n.props, primary: false },
    created: new Date().toISOString(),
    fields: n.fields.map((f) => ({
      ...f,
      id: ids.get(f.id)!,
      reference: f.reference ? (ids.get(f.reference) ?? null) : null,
      retain: f.reference ? undefined : f.id,
    })),
  }));
  return {
    data: { ...data, nodes: [...data.nodes, ...copied] },
    row: copied[0],
  };
}
export function validate(data: Content) {
  const accounts = data.nodes.filter((n) => n.kind === "account");
  for (const n of data.nodes) {
    if (
      !n.title.trim() &&
      (n.kind !== "account" ||
        accounts.filter((a) => a.parent === n.parent).length > 1)
    )
      throw Error("请填写名称；同一条目有多个账号时，每个账号都要填写用途。");
    for (const f of n.fields) {
      if (!f.label.trim()) throw Error("请填写字段名称。");
      if (
        f.value &&
        f.kind === "端口" &&
        (!/^\d+$/.test(f.value) || Number(f.value) > 65535)
      )
        throw Error("端口应为 0 至 65535。");
      if (f.value && f.kind === "数字字符串" && !/^\d+$/.test(f.value))
        throw Error("数字字符串只能包含数字。");
      if (
        ["单选", "多选"].includes(f.kind) &&
        (!f.choices?.length ||
          f.choices.some((c) => !c.trim()) ||
          new Set(f.choices).size !== f.choices.length ||
          (f.value && f.value.split("\n").some((v) => !f.choices?.includes(v))))
      )
        throw Error("请在字段设置中填写不重复的选项，并重新选择有效值。");
      const seen = new Set([f.id]);
      let ref = f.reference;
      while (ref) {
        const target = n.fields.find((v) => v.id === ref);
        if (!target || seen.has(ref)) throw Error("引用不存在或形成循环。");
        seen.add(ref);
        ref = target.reference;
      }
    }
  }
}
