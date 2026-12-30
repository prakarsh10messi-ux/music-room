import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { useApp } from './lib/app.ts';
import { usePath } from './lib/router.ts';
import { Room } from './screens/Room.tsx';
import { SettingsPanel } from './screens/Settings.tsx';
import { Create, Join, Landing, Page } from './screens/Start.tsx';
import { Toast } from './ui/kit.tsx';

function Main() {
  const path = usePath();
  const { toast } = useApp();
  const pin = /^\/join\/(\d{6})\/?$/.exec(path)?.[1];
  return (
    <>
      {path === '/create' ? <Create />
        : path.startsWith('/join') ? <Join pin={pin} />
        : path.startsWith('/room') ? <Room />
        : path === '/settings' ? <Page title="Settings" back="/"><SettingsPanel /></Page>
        : <Landing />}
      <Toast toast={toast} />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Main /></StrictMode>);
