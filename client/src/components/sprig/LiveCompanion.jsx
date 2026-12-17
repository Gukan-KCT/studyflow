import Companion from '../tree/Companion.jsx';
import { tellSprig, useLive } from './store.js';

/** The companion inside a scene or portrait, sharing Sprig's current mood and action. Click to play. */
export default function LiveCompanion({ form, celebrating, ...props }) {
  const live = useLive();
  return (
    <g className="sg-poke" onClick={() => tellSprig('poke')}>
      <Companion
        {...props} form={live.action === 'evolve' && live.form ? live.form : form} mood={live.mood}
        action={live.action} actionId={live.actionId} celebrating={celebrating && !live.action}
      />
    </g>
  );
}
