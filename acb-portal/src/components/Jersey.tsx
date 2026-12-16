import { useState } from "react";
import { Check, Palette } from "lucide-react";
import { UNIFORM_COLOR_GROUPS, UNIFORM_COLORS } from "../../shared/tournament.js";
import { Modal } from "./ui";

/** Stored as "Nombre (#HEX)". */
export function colorValue(name: string, hex: string) {
  return `${name} (${hex.toUpperCase()})`;
}
export function colorHex(value: string, fallback = "#1D4ED8") {
  const match = /#([0-9a-f]{6})/i.exec(value || "");
  return match ? `#${match[1]}` : fallback;
}
export function colorName(value: string) {
  return (value || "").replace(/\s*\(#[0-9a-f]{6}\)\s*$/i, "");
}

function contrast(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? "#0b1640" : "#ffffff";
}

export type ColorSlot = "shirtColor" | "numberColor" | "pantsColor";
const SLOTS: { key: ColorSlot; label: string; short: string }[] = [
  { key: "shirtColor", label: "Color de camiseta", short: "Camiseta" },
  { key: "numberColor", label: "Color de letras y números", short: "Letras y números" },
  { key: "pantsColor", label: "Color de pantalón", short: "Pantalón" },
];

/**
 * The three uniform colors, chosen from the official color chart: tap what you
 * are choosing (camiseta, letras, pantalón), then tap its color. The same
 * chooser is used for the club's colors and for each team's uniform.
 */
export function ColorChooser({
  value,
  onChange,
  disabled,
  required,
  error,
}: {
  value: Partial<Record<ColorSlot, string>>;
  onChange: (slot: ColorSlot, color: string) => void;
  disabled?: boolean;
  required?: boolean;
  error?: string;
}) {
  const [active, setActive] = useState<ColorSlot>(() => SLOTS.find((s) => !value[s.key])?.key || "shirtColor");
  const [chart, setChart] = useState(false);
  const current = colorHex(value[active] || "", "").toUpperCase();
  const slot = SLOTS.find((s) => s.key === active)!;

  const choose = (color: { name: string; hex: string }) => {
    onChange(active, colorValue(color.name, color.hex));
    // Straight on to the next color still missing: three taps and it is done.
    const next = SLOTS.find((s) => s.key !== active && !value[s.key]);
    if (next) setActive(next.key);
  };

  return (
    <div className={`colors${error ? " has-error" : ""}`}>
      <div className="colors__slots" role="tablist" aria-label="Colores del uniforme">
        {SLOTS.map((s) => {
          const hex = colorHex(value[s.key] || "", "");
          return (
            <button key={s.key} type="button" role="tab" aria-selected={s.key === active} className={`colors__slot${s.key === active ? " is-active" : ""}`} onClick={() => setActive(s.key)}>
              <span className={`colors__chip${hex ? "" : " is-empty"}`} style={hex ? { background: hex } : undefined} />
              <span className="colors__slot-text">
                <small>
                  {s.short}
                  {required && <span className="req">*</span>}
                </small>
                <b>{value[s.key] ? colorName(value[s.key]!) : "Escoger"}</b>
              </span>
            </button>
          );
        })}
      </div>

      <div className="colors__bar">
        <span>
          Escoja el <b>{slot.label.toLowerCase()}</b>
        </span>
        <button type="button" className="colors__chart-btn" onClick={() => setChart(true)}>
          <Palette /> Ver carta de colores
        </button>
      </div>

      <div className="palette">
        {UNIFORM_COLOR_GROUPS.map((group) => (
          <div className="palette__group" key={group.group}>
            <div className="palette__title">{group.group}</div>
            <div className="palette__grid">
              {group.colors.map((c) => {
                const on = current === c.hex.toUpperCase();
                return (
                  <button key={c.name} type="button" className={`palette__item${on ? " is-on" : ""}`} aria-pressed={on} disabled={disabled} onClick={() => choose(c)}>
                    <span className="palette__swatch" style={{ background: c.hex, color: contrast(c.hex) }}>
                      {on && <Check />}
                    </span>
                    <span className="palette__name">{c.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {error && <div className="field__error">{error}</div>}

      {chart && (
        <Modal title="Carta de colores" onClose={() => setChart(false)}>
          <p className="muted small" style={{ marginTop: 0 }}>
            {disabled ? "Estos son los colores disponibles." : `Toque un color para usarlo como ${slot.label.toLowerCase()}.`}
          </p>
          <div className="chart">
            {UNIFORM_COLORS.map((c) => (
              <button
                key={c.name}
                type="button"
                className={`chart__tile${current === c.hex.toUpperCase() ? " is-on" : ""}`}
                style={{ background: c.hex, color: contrast(c.hex) }}
                disabled={disabled}
                onClick={() => {
                  choose(c);
                  setChart(false);
                }}
              >
                {current === c.hex.toUpperCase() && <Check />}
                <span>{c.name}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

export function Jersey({ shirt, numbers, pants, number = "23", name = "ACB" }: { shirt: string; numbers: string; pants: string; number?: string; name?: string }) {
  const s = colorHex(shirt, "#1D4ED8");
  const n = colorHex(numbers, contrast(s));
  const p = colorHex(pants, s);
  const trim = n;
  return (
    <svg viewBox="0 0 220 300" role="img" aria-label="Vista previa del uniforme">
      <defs>
        <linearGradient id="jShade" x1="0" x2="1">
          <stop offset="0" stopColor="#000" stopOpacity=".18" />
          <stop offset=".5" stopColor="#fff" stopOpacity=".08" />
          <stop offset="1" stopColor="#000" stopOpacity=".2" />
        </linearGradient>
      </defs>
      {/* shirt */}
      <path d="M62 14 Q110 40 158 14 L190 30 Q182 70 186 96 L168 104 L168 196 L52 196 L52 104 L34 96 Q38 70 30 30 Z" fill={s} stroke="#0b1640" strokeOpacity=".35" strokeWidth="2" />
      <path d="M62 14 Q110 40 158 14 L150 10 Q110 32 70 10 Z" fill={trim} />
      <path d="M30 30 Q38 70 34 96 L52 104 M190 30 Q182 70 186 96 L168 104" fill="none" stroke={trim} strokeWidth="5" />
      <path d="M62 14 Q110 40 158 14 L190 30 Q182 70 186 96 L168 104 L168 196 L52 196 L52 104 L34 96 Q38 70 30 30 Z" fill="url(#jShade)" />
      <text x="110" y="80" textAnchor="middle" fontFamily="'Barlow Condensed', sans-serif" fontWeight="800" fontSize="20" fill={n} letterSpacing="2">
        {(name || "ACB").toUpperCase().slice(0, 14)}
      </text>
      <text x="110" y="160" textAnchor="middle" fontFamily="Bungee, Impact, sans-serif" fontSize="64" fill={n} stroke="#0b1640" strokeOpacity=".25" strokeWidth="1.5">
        {number || "23"}
      </text>
      {/* shorts */}
      <path d="M50 206 L170 206 L182 288 L122 288 L110 246 L98 288 L38 288 Z" fill={p} stroke="#0b1640" strokeOpacity=".35" strokeWidth="2" />
      <path d="M50 206 L170 206 L171 216 L49 216 Z" fill={trim} opacity=".9" />
      <path d="M42 270 L98 270 M122 270 L178 270" stroke={trim} strokeWidth="5" />
      <path d="M50 206 L170 206 L182 288 L122 288 L110 246 L98 288 L38 288 Z" fill="url(#jShade)" />
    </svg>
  );
}
