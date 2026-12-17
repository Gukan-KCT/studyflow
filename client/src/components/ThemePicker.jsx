import { Check, Moon, Palette, Sun } from 'lucide-react';
import { Card, CardHeader } from './ui.jsx';
import { THEMES } from '../theme/themes.js';
import { useTheme } from '../theme/ThemeContext.jsx';

/** Settings card: pick one of the workspace colour themes. Saved in this browser. */
export default function ThemePicker() {
  const { theme: current, setThemeId } = useTheme();
  const groups = [
    { mode: 'dark', label: 'Dark', icon: Moon },
    { mode: 'light', label: 'Light', icon: Sun },
  ];

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <Palette aria-hidden className="size-4 text-indigo-600" /> Theme
          </span>
        }
        description="Change the look of your workspace. Your choice is saved in this browser."
      />
      <div className="space-y-5 p-5">
        {groups.map(({ mode, label, icon: Icon }) => (
          <div key={mode}>
            <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <Icon aria-hidden className="size-3.5" /> {label}
            </div>
            <div role="radiogroup" aria-label={`${label} themes`} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {THEMES.filter((t) => t.mode === mode).map((t) => {
                const selected = t.id === current.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="radio"
                    aria-label={t.name}
                    aria-checked={selected}
                    onClick={() => setThemeId(t.id)}
                    className="group relative flex h-14 items-center justify-between gap-2 rounded-xl border px-3.5 text-left transition-transform hover:-translate-y-0.5"
                    style={{
                      backgroundColor: t.bg,
                      borderColor: selected ? t.accent : `${t.text}22`,
                      boxShadow: selected ? `0 0 0 2px ${t.accent}55` : undefined,
                    }}
                  >
                    <span className="truncate text-sm font-semibold" style={{ color: t.accent }}>{t.name}</span>
                    <span className="flex shrink-0 items-center gap-1" aria-hidden>
                      {selected ? (
                        <span className="grid size-5 place-items-center rounded-full" style={{ backgroundColor: t.accent, color: t.bg }}>
                          <Check className="size-3" strokeWidth={3} />
                        </span>
                      ) : (
                        <>
                          <span className="size-2.5 rounded-full" style={{ backgroundColor: t.surface, boxShadow: `inset 0 0 0 1px ${t.text}33` }} />
                          <span className="size-2.5 rounded-full" style={{ backgroundColor: t.text }} />
                          <span className="size-2.5 rounded-full" style={{ backgroundColor: t.accent }} />
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
//
