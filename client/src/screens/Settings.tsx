import { useState } from 'react';
import { app, useApp } from '../lib/app.ts';
import { screenLock } from '../lib/device.ts';
import { SpeakerSetup } from '../ui/Bluetooth.tsx';
import { Button, Field, Toggle } from '../ui/kit.tsx';

export function SettingsPanel() {
  const { prefs, audio, connection, room } = useApp();
  const [name, setName] = useState(prefs.name);
  const me = app.me;
  const saveName = () => {
    const n = name.trim();
    if (!n || n === prefs.name) return;
    app.setPrefs({ name: n });
    if (me) app.do('device:update', { participantId: me.id, name: n });
  };
  return (
    <div className="space-y-9">
      <Field label="This phone’s name" value={name} maxLength={24} placeholder="My phone" onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />

      <section>
        <h2 className="text-lg font-semibold">Sound</h2>
        <p className="mt-1 text-soft">{audio === 'running' ? 'Sound is on for this phone.' : 'Browsers keep sound off until you tap. Play a test sound to turn it on.'}</p>
        <Button className="mt-4 w-full" onClick={() => app.engine.testSound()}>Play a test sound</Button>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Speaker and timing</h2>
        <SpeakerSetup />
      </section>

      <section>
        <h2 className="mb-2 text-lg font-semibold">Connection</h2>
        <Toggle label="Keep the screen on while playing" detail={screenLock.supported ? 'Phones stop web audio when the screen locks' : 'Not available in this browser. Set your screen timeout to longer'} disabled={!screenLock.supported} on={prefs.keepAwake && screenLock.supported} onChange={(keepAwake) => app.setPrefs({ keepAwake })} />
        <Toggle label="Load the next song early" detail="Smoother changeovers. Turn off to save mobile data" on={prefs.preload} onChange={(preload) => app.setPrefs({ preload })} />
        <Toggle label="Reconnect automatically" on={prefs.autoReconnect} onChange={(autoReconnect) => app.setPrefs({ autoReconnect })} />
        <Button className="mt-3 w-full" onClick={() => app.reconnect()}>{connection === 'online' ? 'Reconnect and re-measure timing' : 'Reconnect now'}</Button>
      </section>
      {!room && <p className="text-sm text-soft">These settings are remembered on this phone only.</p>}
    </div>
  );
}
