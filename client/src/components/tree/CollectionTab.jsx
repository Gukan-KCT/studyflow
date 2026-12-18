import { useId, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import clsx from 'clsx';
import { Check, Lock, Shirt, TreeDeciduous } from 'lucide-react';
import { api } from '../../api.js';
import { Button, Input, Modal } from '../ui.jsx';
import { setFloating, useFloating } from '../sprig/store.js';
import Companion from './Companion.jsx';
import TreePreview from './TreePreview.jsx';
import Wardrobe, { useWear } from './Wardrobe.jsx';
import { CoinAmount, Load, Problem, Section } from './common.jsx';
import { formatDate, useGameAction, useShop } from './useGame.js';

const REASON = {
  TASK: 'Task completed', QUIZ: 'Quiz completed', FOCUS: 'Focus session', MISSION: 'Quest completed',
  LEVEL_UP: 'Level up', ACHIEVEMENT: 'Achievement', BOSS_HALF: 'Boss halfway bonus',
};

/** Tree settings and their headings, in the order they are shown. */
export const TREE_SLOTS = [
  { key: 'species', label: 'Tree Species' },
  { key: 'background', label: 'Backgrounds' },
  { key: 'season', label: 'Seasons' },
  { key: 'decoration', label: 'Decorations' },
  { key: 'effect', label: 'Visual Effects' },
];
const AVATAR_SLOTS = new Set(['outfit', 'hair', 'accessory']);

const VIEWS = [
  { key: 'tree', label: 'Tree Settings', Icon: TreeDeciduous },
  { key: 'avatar', label: 'Avatar Settings', Icon: Shirt },
];

/** Where an item stands for this student: in use, owned, ready to buy, or locked. */
export function itemState(item, shop) {
  if (shop.equipped[item.slot] === item.id) return 'in-use';
  if (item.owned) return 'owned';
  if (shop.level < item.minLevel || item.onSale === false) return 'locked';
  return 'buy';
}

/** Arrow keys move along a row of tabs, as in any tab list. */
function onArrows(e, keys, current, choose) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const next = keys[(keys.indexOf(current) + step + keys.length) % keys.length];
  choose(next);
  e.currentTarget.querySelector(`[data-key="${next}"]`)?.focus();
}

function CompanionSettings({ overview }) {
  const { profile } = overview;
  const id = useId();
  const [name, setName] = useState(profile.companionName);
  const save = useGameAction((body) => api.patch('/game/profile', body));
  const floating = useFloating();
  const changed = name.trim() && name.trim() !== profile.companionName;
  return (
    <Section title="Companion" description="Its name and where it appears.">
      <form onSubmit={(e) => { e.preventDefault(); save.mutate({ companionName: name.trim() }); }}>
        <label htmlFor={id} className="mb-1 block text-xs font-medium text-slate-700">Name</label>
        <div className="flex gap-2">
          <Input id={id} value={name} maxLength={24} required onChange={(e) => setName(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={!changed || save.isPending}>Save</Button>
        </div>
        <label className="mt-3 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={profile.companionEnabled} disabled={save.isPending} onChange={(e) => save.mutate({ companionEnabled: e.target.checked })} />
          Show {profile.companionName} next to my tree
        </label>
        <label className="mt-1.5 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={floating} onChange={(e) => setFloating(e.target.checked)} />
          Let {profile.companionName} float and play in the corner of every page
        </label>
      </form>
      <p className="mt-3 text-xs text-slate-500">
        To chat, click {profile.companionName} in the bottom-right corner of any page. When floating is off, a small button stays there instead.
      </p>
      <Problem error={save.error} />
    </Section>
  );
}

function CoinHistory({ history }) {
  if (history.length === 0) return <p className="text-sm text-slate-500">Complete tasks and quests to earn your first coins.</p>;
  return (
    <ul className="divide-y divide-slate-100 text-sm" aria-label="Coin history">
      {history.map((h) => (
        <li key={h.id} className="flex justify-between gap-3 py-1.5 first:pt-0">
          <span className="min-w-0 truncate text-slate-700">{h.item ?? REASON[h.reason] ?? 'Reward'}</span>
          <span className="shrink-0 text-xs tabular-nums text-slate-500">
            <span className={clsx('font-semibold', h.amount > 0 ? 'text-emerald-700' : 'text-slate-900')}>{h.amount > 0 ? `+${h.amount}` : `−${-h.amount}`}</span> · {formatDate(h.createdAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Confirms a purchase. The server checks coins, level and ownership again. */
function BuyDialog({ item, shop, overview, onClose, onBought }) {
  const buy = useGameAction(async () => {
    await api.post('/game/shop/buy', { key: item.key });
    onBought();
    return api.patch('/game/equipped', { [item.slot]: item.id });
  }, { onSuccess: onClose });
  const look = { ...shop.equipped, [item.slot]: item.id };
  const missing = item.price - shop.coins;
  const locked = shop.level < item.minLevel;
  const avatar = AVATAR_SLOTS.has(item.slot);
  return (
    <Modal
      open onClose={onClose} title={`Get “${item.name}”?`}
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={buy.isPending} disabled={missing > 0 || locked} onClick={() => buy.mutate()}>Get for {item.price} coins</Button>
        </div>
      )}
    >
      {avatar ? (
        <div className="px-stage grid place-items-center rounded-xl py-3">
          <svg viewBox="-24 -46.5 48 48" width="128" height="128" role="img" aria-label={`Your companion with ${item.name}`}>
            <Companion form={overview.companion.form} accessory={look.accessory} outfit={look.outfit} hair={look.hair} />
          </svg>
          {item.description && <p className="mt-1 text-xs text-slate-600">{item.description}</p>}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl">
          <TreePreview equipped={look} className="aspect-[4/3]" label={`Your fully grown tree with ${item.name}`} />
        </div>
      )}
      <p className="mt-3 text-sm text-slate-600">
        {locked ? `Unlocks at level ${item.minLevel}. You are level ${shop.level}.` : missing > 0 ? `You need ${missing} more coins.` : `You will have ${-missing} coins left.`}
      </p>
      <Problem error={buy.error} />
    </Modal>
  );
}

/** One tree item: a small fully grown scene wearing it, its name, price and status. */
function TreeCard({ item, shop, onPick }) {
  const state = itemState(item, shop);
  const label = {
    'in-use': 'In use', owned: 'Owned', buy: `${item.price} coins`, locked: `Locked, level ${item.minLevel}`,
  }[state];
  return (
    <li>
      <button
        type="button" onClick={onPick} data-testid={`item-${item.slot}-${item.id}`} data-state={state}
        aria-pressed={state === 'in-use' || state === 'owned' ? state === 'in-use' : undefined} aria-label={`${item.name}. ${label}`}
        className={clsx(
          'group relative flex w-full flex-col overflow-hidden rounded-xl border-2 text-left transition-[border-color,transform]',
          state === 'in-use' ? 'border-indigo-500' : 'border-slate-200 hover:-translate-y-0.5 hover:border-indigo-300',
        )}
      >
        <span className={clsx('block', state === 'locked' && 'opacity-55 grayscale-[60%]')}>
          <TreePreview equipped={{ ...shop.equipped, [item.slot]: item.id }} still className="aspect-[4/3]" label={`${item.name} preview`} />
        </span>
        {state === 'in-use' && <span className="absolute right-2 top-2 grid size-6 place-items-center rounded-full bg-indigo-600 text-white shadow"><Check aria-hidden className="size-4" /></span>}
        {state === 'locked' && <span className="absolute right-2 top-2 grid size-6 place-items-center rounded-full bg-slate-800/85 text-white shadow"><Lock aria-hidden className="size-3.5" /></span>}
        <span className="flex flex-1 flex-col gap-1 bg-white px-3 py-2.5">
          <span className="text-sm font-semibold text-slate-900">{item.name}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            {state === 'in-use' && <span className="font-medium text-indigo-700">In use</span>}
            {state === 'owned' && <span className="text-slate-600">Owned · <span className="font-medium text-indigo-700">Use</span></span>}
            {(state === 'buy' || state === 'locked') && <CoinAmount value={item.price} />}
            {item.minLevel > 1 && !item.owned && (
              <span className={clsx('flex items-center gap-1', state === 'locked' ? 'font-medium text-slate-700' : 'text-slate-500')}>
                <Lock aria-hidden className="size-3" />Level {item.minLevel}
              </span>
            )}
            {state === 'buy' && shop.coins < item.price && <span className="text-slate-500">Need {item.price - shop.coins} more</span>}
          </span>
        </span>
      </button>
    </li>
  );
}

function TreeSettings({ shop, onBuy, wear }) {
  const [category, setCategory] = useState('species');
  const slots = TREE_SLOTS.map((s) => ({ ...s, items: shop.slots.find((x) => x.key === s.key)?.items ?? [] })).filter((s) => s.items.length);
  const current = slots.find((s) => s.key === category) ?? slots[0];
  const nameOf = (key) => slots.find((s) => s.key === key)?.items.find((i) => i.id === shop.equipped[key])?.name;
  const pick = (item) => {
    const state = itemState(item, shop);
    if (state === 'owned') wear.mutate(item);
    else if (state !== 'in-use') onBuy(item);
  };
  const ids = useId();
  if (!current) return null;
  return (
    <div className="grid gap-5 lg:grid-cols-12">
      <div className="min-w-0 lg:col-span-5">
        <div className="lg:sticky lg:top-4">
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <TreePreview equipped={shop.equipped} className="aspect-[4/3]" label="Preview: your fully grown tree with the chosen collection items" />
            <div className="px-4 py-3">
              <p className="text-sm font-semibold text-slate-900">Fully grown preview</p>
              <p className="mt-0.5 text-xs text-slate-500">
                {[nameOf('species'), nameOf('background'), nameOf('season'), nameOf('decoration') === 'None' ? 'No decoration' : nameOf('decoration'), nameOf('effect') === 'None' ? 'No effect' : nameOf('effect')].filter(Boolean).join(' · ')}
              </p>
              <p className="mt-1.5 text-xs text-slate-500">Shows how your choices look on a fully grown tree. My tree still shows your real growth.</p>
            </div>
          </div>
        </div>
      </div>
      <div className="min-w-0 lg:col-span-7">
        <div role="tablist" aria-label="Tree collections" className="-mx-1 mb-4 flex gap-2 overflow-x-auto px-1 pb-1" onKeyDown={(e) => onArrows(e, slots.map((s) => s.key), current.key, setCategory)}>
          {slots.map((s) => (
            <button
              key={s.key} type="button" role="tab" data-key={s.key} id={`${ids}-${s.key}`} aria-selected={current.key === s.key} aria-controls={`${ids}-panel`}
              tabIndex={current.key === s.key ? 0 : -1} onClick={() => setCategory(s.key)}
              className={clsx(
                'shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors',
                current.key === s.key ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-800',
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-${current.key}`}>
          <h3 className="mb-3 text-sm font-semibold text-slate-900">{current.label}</h3>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {current.items.map((item) => <TreeCard key={item.key} item={item} shop={shop} onPick={() => pick(item)} />)}
          </ul>
          <Problem error={wear.error} />
        </div>
      </div>
    </div>
  );
}

export default function CollectionTab({ overview }) {
  const shop = useShop();
  const wear = useWear();
  const [preview, setPreview] = useState(null);
  const [params, setParams] = useSearchParams();
  const view = params.get('set') === 'avatar' ? 'avatar' : 'tree';
  const ids = useId();
  const choose = (key) => setParams((p) => {
    const next = new URLSearchParams(p);
    next.set('set', key);
    return next;
  }, { replace: true });

  return (
    <Load query={shop}>
      {(data) => (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <div
              role="tablist" aria-label="Collection settings" className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1"
              onKeyDown={(e) => onArrows(e, VIEWS.map((v) => v.key), view, choose)}
            >
              {VIEWS.map(({ key, label, Icon }) => (
                <button
                  key={key} type="button" role="tab" data-key={key} id={`${ids}-${key}`} aria-selected={view === key} aria-controls={`${ids}-${key}-panel`}
                  tabIndex={view === key ? 0 : -1} onClick={() => choose(key)}
                  className={clsx(
                    'flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors',
                    view === key ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-indigo-200' : 'text-slate-500 hover:text-slate-800',
                  )}
                >
                  <Icon aria-hidden className="size-4" />{label}
                </button>
              ))}
            </div>
            <p className="ml-auto flex items-center gap-3 text-sm text-slate-600">
              <span>Level <span className="font-semibold text-slate-900">{data.level}</span></span>
              <CoinAmount value={data.coins} />
            </p>
          </div>

          <div role="tabpanel" id={`${ids}-${view}-panel`} aria-labelledby={`${ids}-${view}`}>
            {view === 'tree' ? (
              <TreeSettings shop={data} onBuy={setPreview} wear={wear} />
            ) : (
              <div className="grid gap-5 lg:grid-cols-12">
                <div className="min-w-0 lg:col-span-8">
                  <Wardrobe shop={data} overview={overview} onBuy={setPreview} wear={wear} />
                </div>
                <div className="min-w-0 lg:col-span-4">
                  <CompanionSettings overview={overview} />
                </div>
              </div>
            )}
          </div>

          <Section title={<CoinAmount value={data.coins} />} description="Coins come from studying only. They can’t be bought.">
            <CoinHistory history={data.history} />
          </Section>
          {preview && <BuyDialog item={preview} shop={data} overview={overview} onClose={() => setPreview(null)} onBought={shop.refetch} />}
        </div>
      )}
    </Load>
  );
}
