import { useId, useState } from 'react';
import clsx from 'clsx';
import { Lock, MessageCircle } from 'lucide-react';
import { api } from '../../api.js';
import { Button, Input, Modal } from '../ui.jsx';
import LiveCompanion from '../sprig/LiveCompanion.jsx';
import { openChat, setFloating, tellSprig, useFloating } from '../sprig/store.js';
import Companion from './Companion.jsx';
import TreeScene from './TreeScene.jsx';
import Wardrobe from './Wardrobe.jsx';
import { CoinAmount, Load, Problem, Section } from './common.jsx';
import { formatDate, useGameAction, useShop } from './useGame.js';

const REASON = {
  TASK: 'Task completed', QUIZ: 'Quiz completed', FOCUS: 'Focus session', MISSION: 'Quest completed',
  LEVEL_UP: 'Level up', ACHIEVEMENT: 'Achievement', BOSS_HALF: 'Boss halfway bonus',
};

function CompanionSettings({ overview }) {
  const { profile, companion, equipped } = overview;
  const id = useId();
  const [name, setName] = useState(profile.companionName);
  const save = useGameAction((body) => api.patch('/game/profile', body));
  const floating = useFloating();
  const changed = name.trim() && name.trim() !== profile.companionName;
  return (
    <Section title="Companion" description={companion.next ? `Grows into “${companion.next.name}” at level ${companion.next.level}` : 'Fully evolved'}>
      <div className="flex flex-wrap items-center gap-4">
        <svg viewBox="-24 -46.5 48 48" className="size-24 shrink-0 rounded-xl bg-indigo-50" role="img" aria-label={`${profile.companionName}, ${companion.formName}`}>
          <LiveCompanion form={companion.form} accessory={equipped.accessory} outfit={equipped.outfit} hair={equipped.hair} />
        </svg>
        <form className="min-w-[12rem] flex-1" onSubmit={(e) => { e.preventDefault(); save.mutate({ companionName: name.trim() }); }}>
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
            Keep {profile.companionName} in the corner of every page
          </label>
        </form>
      </div>
      <div className="mt-3">
        <Button size="sm" onClick={() => { tellSprig('open'); openChat(); }}>
          <MessageCircle aria-hidden className="size-4" />Chat with {profile.companionName}
        </Button>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Click {profile.companionName} in the corner to ask about your tasks, documents, progress or where to find anything. Drag it around for fun; it always floats back to its corner.
      </p>
      <Problem error={save.error} />
    </Section>
  );
}

function Item({ item, level, inUse, disabled, onPick }) {
  return (
    <button
      type="button" aria-pressed={item.owned ? inUse : undefined} disabled={disabled} onClick={onPick}
      className={clsx('flex w-full flex-col items-start gap-1 rounded-xl border px-3.5 py-3 text-left transition-colors', inUse ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 hover:border-slate-300')}
    >
      <span className="text-sm font-medium text-slate-900">{item.name}</span>
      <span className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        {inUse ? <span className="font-medium text-indigo-700">In use</span> : item.owned ? 'Use' : <CoinAmount value={item.price} />}
        {!item.owned && level < item.minLevel && <span className="flex items-center gap-1"><Lock aria-hidden className="size-3" />Level {item.minLevel}</span>}
      </span>
    </button>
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

function BuyDialog({ item, shop, overview, onClose, onBought }) {
  const buy = useGameAction(async () => {
    await api.post('/game/shop/buy', { key: item.key });
    onBought();
    return api.patch('/game/equipped', { [item.slot]: item.id });
  }, { onSuccess: onClose });
  const look = { ...shop.equipped, [item.slot]: item.id };
  const missing = item.price - shop.coins;
  const locked = shop.level < item.minLevel;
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
      {item.slot === 'outfit' || item.slot === 'hair' ? (
        <div className="px-stage grid place-items-center rounded-xl py-3">
          <svg viewBox="-24 -46.5 48 48" width="128" height="128" role="img" aria-label={`Your companion wearing ${item.name}`}>
            <Companion form={overview.companion.form} accessory={look.accessory} outfit={look.outfit} hair={look.hair} />
          </svg>
          <p className="mt-1 text-xs text-slate-600">{item.description}</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl">
          <TreeScene tree={overview.tree} equipped={look} companion={{ form: overview.companion.form, accessory: look.accessory, outfit: look.outfit, hair: look.hair }} className="aspect-[4/3]" />
        </div>
      )}
      <p className="mt-3 text-sm text-slate-600">
        {locked ? `Unlocks at level ${item.minLevel}.` : missing > 0 ? `You need ${missing} more coins.` : `You will have ${-missing} coins left.`}
      </p>
      <Problem error={buy.error} />
    </Modal>
  );
}

export default function CollectionTab({ overview }) {
  const shop = useShop();
  const [preview, setPreview] = useState(null);
  const equip = useGameAction((item) => api.patch('/game/equipped', { [item.slot]: item.id }), {
    onSuccess: (data, _item, qc) => qc.setQueryData(['game', 'shop'], data),
  });

  return (
    <Load query={shop}>
      {(data) => (
        <div className="grid gap-5 lg:grid-cols-12">
          <div className="min-w-0 space-y-5 lg:col-span-8">
            <Wardrobe shop={data} overview={overview} onBuy={setPreview} />
            <Problem error={equip.error} />
            {data.slots.filter((slot) => !slot.companion).map((slot) => (
              <Section key={slot.key} title={slot.label}>
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {slot.items.map((item) => {
                    const inUse = data.equipped[slot.key] === item.id;
                    return (
                      <li key={item.key}>
                        <Item item={item} level={data.level} inUse={inUse} disabled={equip.isPending}
                          onPick={() => { if (!item.owned) setPreview(item); else if (!inUse) equip.mutate(item); }} />
                      </li>
                    );
                  })}
                </ul>
              </Section>
            ))}
          </div>
          <div className="min-w-0 space-y-5 lg:col-span-4">
            <CompanionSettings overview={overview} />
            <Section title={<CoinAmount value={data.coins} />} description="Coins come from studying only. They can’t be bought.">
              <CoinHistory history={data.history} />
            </Section>
          </div>
          {preview && <BuyDialog item={preview} shop={data} overview={overview} onClose={() => setPreview(null)} onBought={shop.refetch} />}
        </div>
      )}
    </Load>
  );
}
