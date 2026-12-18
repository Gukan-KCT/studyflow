import { useRef } from 'react';
import clsx from 'clsx';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, Lock, Sparkles } from 'lucide-react';
import { api } from '../../api.js';
import Companion from './Companion.jsx';
import { compose } from '../sprig/pixelArt.js';
import LiveCompanion from '../sprig/LiveCompanion.jsx';
import { CoinAmount, Problem, Section } from './common.jsx';

/** Change one equipped item at once everywhere (shop, My Tree, the corner), then save it. */
export function useWear() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (item) => api.patch('/game/equipped', { [item.slot]: item.id }),
    onMutate: async (item) => {
      await qc.cancelQueries({ queryKey: ['game'] });
      const before = { shop: qc.getQueryData(['game', 'shop']), overview: qc.getQueryData(['game', 'overview']) };
      const wear = (d) => (d ? { ...d, equipped: { ...d.equipped, [item.slot]: item.id } } : d);
      qc.setQueryData(['game', 'shop'], wear);
      qc.setQueryData(['game', 'overview'], wear);
      return before;
    },
    onError: (_e, _item, before) => {
      if (before?.shop) qc.setQueryData(['game', 'shop'], before.shop);
      if (before?.overview) qc.setQueryData(['game', 'overview'], before.overview);
    },
    onSuccess: (data) => qc.setQueryData(['game', 'shop'], data),
    onSettled: () => qc.invalidateQueries({ queryKey: ['game', 'overview'] }),
  });
}

/** Whether an item can be picked, bought, or neither yet. */
export function stateOf(item, shop) {
  if (item.owned) return 'owned';
  if (item.price > 0 && shop.level >= item.minLevel && item.onSale !== false) return 'buy';
  return 'locked';
}

function Card({ item, look, form, inUse, state, onPick, crop }) {
  const locked = state === 'locked';
  // An accessory the outfit already covers (a hat under a wizard hat) is kept but not drawn
  const hidden = item.slot === 'accessory' && item.id !== 'none' && compose({ ...look, form }).accessory === 'none';
  const note = locked ? item.unlock : hidden ? 'Hidden by this outfit’s own hat, glasses or scarf.' : item.description;
  const label = `${item.name}. ${inUse ? 'Selected' : state === 'owned' ? 'Owned' : state === 'buy' ? `Costs ${item.price} coins` : `Locked: ${item.unlock ?? ''}`}`;
  return (
    <li className="w-[7.5rem] shrink-0 snap-start sm:w-32">
      <button
        type="button" onClick={locked ? undefined : onPick} aria-pressed={state === 'owned' ? inUse : undefined}
        aria-disabled={locked || undefined} aria-label={label} title={locked ? item.unlock : item.description}
        data-testid={`look-${item.slot}-${item.id}`} data-state={inUse ? 'selected' : state}
        className={clsx(
          'group relative flex h-full w-full flex-col items-center rounded-xl border-2 p-2 pb-2.5 text-center transition-[border-color,transform,box-shadow]',
          inUse ? 'border-indigo-500 bg-indigo-50 shadow-sm' : 'border-slate-200 bg-white',
          locked ? 'cursor-not-allowed' : 'hover:-translate-y-0.5 hover:border-indigo-300 active:translate-y-0',
        )}
      >
        <span className={clsx('relative block rounded-lg bg-slate-100', locked && 'opacity-45 grayscale')}>
          {/* 32 art pixels on 64 screen pixels: exactly two each, always sharp */}
          <svg viewBox={crop ? '-15 -46.5 30 30' : '-24 -46.5 48 48'} width="64" height="64" className="block" aria-hidden>
            <Companion form={form} {...look} />
          </svg>
        </span>
        {inUse && <span className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-indigo-600 text-white"><Check aria-hidden className="size-3.5" /></span>}
        {locked && <span className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-slate-700 text-white"><Lock aria-hidden className="size-3" /></span>}
        <span className="mt-1.5 text-[13px] font-semibold leading-tight text-slate-900">{item.name}</span>
        <span className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-500">{note}</span>
        <span className="mt-auto pt-1.5 text-[11px] font-medium">
          {inUse ? <span className="text-indigo-700">Selected</span>
            : state === 'owned' ? <span className="text-slate-600">Wear</span>
              : state === 'buy' ? <CoinAmount value={item.price} />
                : <span className="text-slate-500">Locked</span>}
        </span>
      </button>
    </li>
  );
}

function Shelf({ title, note, items, shop, form, onPick, look, special, crop }) {
  const list = useRef(null);
  const scroll = (dir) => list.current?.scrollBy({ left: dir * list.current.clientWidth * 0.8, behavior: 'smooth' });
  if (items.length === 0) return null;
  return (
    <section className={clsx('rounded-xl border p-3', special ? 'border-amber-300/70 bg-amber-50/40' : 'border-slate-200')} aria-label={title}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
          {special && <Sparkles aria-hidden className="size-4 text-amber-500" />}{title}
        </h3>
        {note && <span className="hidden text-xs text-slate-500 sm:inline">{note}</span>}
        <span className="ml-auto flex gap-1">
          <button type="button" onClick={() => scroll(-1)} className="grid size-8 place-items-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-100" aria-label={`Scroll ${title} left`}><ChevronLeft aria-hidden className="size-4" /></button>
          <button type="button" onClick={() => scroll(1)} className="grid size-8 place-items-center rounded-full border border-slate-200 text-slate-600 hover:bg-slate-100" aria-label={`Scroll ${title} right`}><ChevronRight aria-hidden className="size-4" /></button>
        </span>
      </div>
      <ul ref={list} className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1.5 pt-0.5 [scrollbar-width:thin]">
        {items.map((item) => (
          <Card
            key={item.key} item={item} form={form} crop={crop}
            look={{ ...look, [item.slot]: item.id }} inUse={shop.equipped[item.slot] === item.id}
            state={stateOf(item, shop)} onPick={() => onPick(item)}
          />
        ))}
      </ul>
    </section>
  );
}

/**
 * The companion's wardrobe: everyday outfits, special ones and hair colours.
 * Owned looks are worn at once and saved to the profile; coin looks open the
 * shop dialog; locked ones say how to earn them and cannot be picked. Nothing
 * here opens the chat: that is only the corner companion's job.
 */
export default function Wardrobe({ shop, overview, onBuy, wear: shared }) {
  const own = useWear();
  const wear = shared ?? own;
  const slot = (key) => shop.slots.find((s) => s.key === key)?.items ?? [];
  const outfits = slot('outfit');
  if (outfits.length === 0) return null;
  const { companion, profile, level } = overview;
  const eq = shop.equipped;
  const look = { outfit: eq.outfit, hair: eq.hair, accessory: eq.accessory };
  const current = outfits.find((i) => i.id === eq.outfit) ?? outfits[0];
  const colour = slot('hair').find((i) => i.id === eq.hair);
  const pick = (item) => {
    const state = stateOf(item, shop);
    if (state === 'buy') onBuy(item);
    else if (state === 'owned' && eq[item.slot] !== item.id) wear.mutate(item);
  };
  const shelf = { shop, form: companion.form, onPick: pick, look };

  return (
    <Section title={`Dress up ${profile.companionName}`} description="Looks change only how your companion appears. Its name, level and evolution stay the same.">
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <div className="px-stage grid size-36 shrink-0 place-items-center rounded-2xl">
          {/* 32 art pixels on 128 screen pixels: four each */}
          <svg viewBox="-24 -46.5 48 48" width="128" height="128" role="img" aria-label={`${profile.companionName} wearing ${current.name}`} data-testid="wardrobe-preview" data-outfit={eq.outfit} data-hair={eq.hair}>
            <LiveCompanion form={companion.form} {...look} />
          </svg>
        </div>
        <div className="min-w-[12rem] flex-1">
          <p className="text-lg font-bold text-slate-900">{profile.companionName}</p>
          <p className="text-xs text-slate-500">Level {level.level} · {companion.formName}{companion.next ? ` · becomes ${companion.next.name} at level ${companion.next.level}` : ''}</p>
          <p className="mt-2 text-sm text-slate-700"><span className="font-semibold">{current.name}</span>{colour ? ` · ${colour.name} colours` : ''}</p>
          <p className="text-xs text-slate-500">{current.description}</p>
          <Problem error={wear.error} />
        </div>
      </div>
      <div className="space-y-3">
        <Shelf title="Outfit Variants" note="Everyday looks" items={outfits.filter((i) => i.section !== 'special')} {...shelf} />
        <Shelf title="Special / Seasonal" note="Earned with achievements or saved-up coins" items={outfits.filter((i) => i.section === 'special')} special {...shelf} />
        <Shelf title="Colour Themes" note="Hair and accents" items={slot('hair')} crop {...shelf} />
        <Shelf title="Companion Accessories" note="Bought with coins" items={slot('accessory')} {...shelf} />
      </div>
    </Section>
  );
}
