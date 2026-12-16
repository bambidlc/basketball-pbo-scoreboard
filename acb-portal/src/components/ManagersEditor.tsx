import { KeyRound, Plus, Trash2, UserRound } from "lucide-react";
import { MANAGER_ROLES, MAX_MANAGERS } from "../../shared/validation.js";
import type { Issue, Manager } from "../types";
import { EmailField, PhoneField, SelectField, TextField } from "./ui";

export const EMPTY_MANAGER: Manager = { name: "", role: "", phone: "", email: "" };

/**
 * The club's encargados. The first one is the main contact; every one with an
 * email can open the club's portal, so the work can be shared.
 */
export function ManagersEditor({
  value,
  onChange,
  issues,
  disabled,
}: {
  value: Manager[];
  onChange: (next: Manager[]) => void;
  issues?: Issue[];
  disabled?: boolean;
}) {
  const list = value.length ? value : [EMPTY_MANAGER];
  const error = (index: number, key: keyof Manager) => issues?.find((i) => i.field === `managers.${index}.${key}`)?.message;
  const set = (index: number, patch: Partial<Manager>) => onChange(list.map((m, i) => (i === index ? { ...m, ...patch } : m)));
  const remove = (index: number) => onChange(list.filter((_, i) => i !== index));
  const roles: string[] = MANAGER_ROLES;

  return (
    <div className="managers">
      {list.map((manager, index) => (
        <div className="manager" key={index}>
          <div className="manager__head">
            <span className="manager__icon">
              <UserRound />
            </span>
            <div className="manager__title">
              <b>{index === 0 ? "Encargado principal" : `Encargado ${index + 1}`}</b>
              <span>{index === 0 ? "Recibe los avisos de la ACB" : "Comparte el trabajo del club"}</span>
            </div>
            {index > 0 && !disabled && (
              <button type="button" className="icon-btn" onClick={() => remove(index)} aria-label={`Quitar encargado ${index + 1}`} title="Quitar">
                <Trash2 />
              </button>
            )}
          </div>
          <div className="grid grid--2">
            <TextField
              label="Nombre completo"
              required
              value={manager.name}
              onChange={(v) => set(index, { name: v })}
              error={error(index, "name")}
              maxLength={120}
              autoComplete={index === 0 ? "name" : "off"}
              disabled={disabled}
            />
            <SelectField
              label="Rol en el club"
              value={manager.role}
              onChange={(v) => set(index, { role: v })}
              options={roles.includes(manager.role) || !manager.role ? roles : [manager.role, ...roles]}
              disabled={disabled}
            />
            <PhoneField
              label="Teléfono"
              required={index === 0}
              value={manager.phone}
              onChange={(v) => set(index, { phone: v })}
              error={error(index, "phone")}
              autoComplete={index === 0 ? "tel" : "off"}
              disabled={disabled}
            />
            <EmailField
              label="Email"
              required={index === 0}
              value={manager.email}
              onChange={(v) => set(index, { email: v.trim().toLowerCase() })}
              error={error(index, "email")}
              hint={
                <span className="manager__access">
                  <KeyRound /> Con este email entra al portal
                </span>
              }
              autoComplete={index === 0 ? "email" : "off"}
              disabled={disabled}
            />
          </div>
        </div>
      ))}
      {!disabled && list.length < MAX_MANAGERS && (
        <button type="button" className="manager-add" onClick={() => onChange([...list, { ...EMPTY_MANAGER }])}>
          <Plus /> Añadir otro encargado
          <span>Otro email que también puede entrar y editar</span>
        </button>
      )}
    </div>
  );
}
