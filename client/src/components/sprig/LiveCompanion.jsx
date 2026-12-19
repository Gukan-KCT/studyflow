import { memo } from 'react';
import Companion from '../tree/Companion.jsx';
import { useLive } from './store.js';

/**
 * The companion inside a scene or portrait, sharing the corner companion's
 * current mood and action. It is only a picture: the chat opens from the
 * floating companion in the bottom-right corner and nowhere else. A caller
 * may pass `onActivate` for a small reaction (never the chat).
 */
const LiveCompanion = memo(function LiveCompanion({ form, celebrating, onActivate, ...props }) {
  const live = useLive();
  const companion = (
    <Companion
      {...props} form={live.action === 'evolve' && live.form ? live.form : form} mood={live.mood}
      action={live.action} actionId={live.actionId} celebrating={celebrating && !live.action}
    />
  );
  if (!onActivate) return companion;
  return (
    <g className="sg-poke" onClick={(e) => { e.stopPropagation(); onActivate(); }}>
      {companion}
    </g>
  );
});

export default LiveCompanion;
