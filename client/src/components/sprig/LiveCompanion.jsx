import Companion from '../tree/Companion.jsx';
import { openChat, tellSprig, useLive } from './store.js';

/**
 * The companion inside a scene or portrait, sharing Sprig's current mood and
 * action. A click opens the chat with Sprig, unless `onActivate` says otherwise.
 */
export default function LiveCompanion({ form, celebrating, onActivate, ...props }) {
  const live = useLive();
  const activate = onActivate ?? (() => { tellSprig('open'); openChat(); });
  return (
    <g className="sg-poke" onClick={activate}>
      <title>Click to chat with your companion</title>
      <Companion
        {...props} form={live.action === 'evolve' && live.form ? live.form : form} mood={live.mood}
        action={live.action} actionId={live.actionId} celebrating={celebrating && !live.action}
      />
    </g>
  );
}
