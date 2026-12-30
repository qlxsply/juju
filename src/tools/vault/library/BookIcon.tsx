import { useId } from "react";
import {
  BookOpen,
  House,
  LockKeyhole,
  Star,
  Cloud,
  KeyRound,
} from "lucide-react";
import s from "../vault.module.css";

const icons = [
  { id: "书", label: "书本", Icon: BookOpen },
  { id: "家", label: "家庭", Icon: House },
  { id: "锁", label: "锁", Icon: LockKeyhole },
  { id: "星", label: "星标", Icon: Star },
  { id: "云", label: "云", Icon: Cloud },
  { id: "钥", label: "钥匙", Icon: KeyRound },
];

function bookIcon(value: string) {
  return icons.find((item) => item.id === value) ?? icons[0];
}

export function BookIcon({ value, color }: { value: string; color: string }) {
  const { Icon } = bookIcon(value);
  return <Icon size={40} color={color} strokeWidth={1.75} aria-hidden />;
}

export function BookIconPicker({
  value,
  color,
  onChange,
}: {
  value: string;
  color: string;
  onChange: (value: string) => void;
}) {
  const name = useId();
  const selected = bookIcon(value);
  return (
    <fieldset className={s.iconPicker}>
      <legend className="ju-field-label">图标</legend>
      <div>
        {icons.map(({ id, label, Icon }) => (
          <label key={id} title={label}>
            <input
              type="radio"
              name={name}
              value={id}
              aria-label={label}
              checked={selected.id === id}
              onChange={() => onChange(id)}
            />
            <Icon
              size={20}
              color={selected.id === id ? color : undefined}
              aria-hidden
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
}
