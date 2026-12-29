import { type ReactNode } from "react";
import {
  AppWindow,
  Globe,
  Server,
  Smartphone,
  Database,
  CreditCard,
  Shapes,
  type LucideIcon,
} from "lucide-react";
import type rules from "./protected-document.json";
import { useRowDrag } from "./useRowDrag";
import { JuScrollArea, JuOverflowText } from "../../components/ju";
import type { Service } from "../../sdk/protected-documents";
import s from "./vault.module.css";

const entryIcons: Record<string, LucideIcon> = {
  网站: Globe,
  软件: AppWindow,
  APP: Smartphone,
  服务器: Server,
  数据库: Database,
  银行卡: CreditCard,
  自定义: Shapes,
} satisfies Record<keyof typeof rules.accountFields, LucideIcon>;

function EntryMark({ type }: { type: string }) {
  const Icon = entryIcons[type] ?? Shapes;
  return <Icon className={s.mark} size={20} role="img" aria-label={type} />;
}

export function ServiceList({
  services,
  selected,
  busy,
  choose,
  swap,
  tools,
  copyText,
}: {
  services: Service[];
  selected?: Service;
  busy: boolean;
  choose: (id: string) => void;
  swap: (from: Service, to: Service) => void;
  tools: (row: Service) => ReactNode;
  copyText: (text: string) => Promise<void>;
}) {
  const drag = useRowDrag(services, busy, swap);
  return (
    <JuScrollArea className={s.scroll} tabIndex={-1}>
      <nav className={s.list} data-rows aria-label="条目列表">
        {!services.length && <p className={s.placeholder}>暂无条目</p>}
        {services.map((row, index) => (
          <div
            key={row.id}
            className={s.service}
            data-service={index}
            {...drag.item(index)}
            onFocus={(e) => {
              if (e.currentTarget.contains(e.target)) choose(row.id);
            }}
          >
            <div
              className={s.serviceMain}
              {...drag.handle(index)}
              onClick={() => choose(row.id)}
            >
              <EntryMark type={row.props.type} />
              <div className={s.text}>
                <button aria-current={selected === row} tabIndex={-1}>
                  <strong>{row.props.name}</strong>
                </button>
                {row.props.description && (
                  <small>
                    <JuOverflowText
                      text={row.props.description}
                      copyText={copyText}
                      tabIndex={-1}
                    />
                  </small>
                )}
              </div>
            </div>
            {tools(row)}
          </div>
        ))}
      </nav>
    </JuScrollArea>
  );
}
