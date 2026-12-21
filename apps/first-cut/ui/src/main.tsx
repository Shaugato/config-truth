// Entry point: picks the transport (fixture when the page is opened with ?fixture=1), enables the host theme, renders.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { createForgeTransport, wantsFixture } from './transport';
import { createFixtureTransport } from './transport-fixture';

async function boot(): Promise<void> {
  const transport = wantsFixture(window.location.search) ? createFixtureTransport() : createForgeTransport();
  await transport.start();
  const el = document.getElementById('root');
  if (!el) throw new Error('no #root element');
  createRoot(el).render(
    <StrictMode>
      <App transport={transport} />
    </StrictMode>,
  );
}

void boot();
